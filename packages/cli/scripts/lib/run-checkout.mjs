// Prepare repository-owned publication code from the immutable run base.
import { lstatSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import { git } from "./git.mjs";
import { scrubbedEnv } from "./env.mjs";
import { run } from "./proc.mjs";

function stagedFiles(checkout, inspect) {
  const index = inspect(["ls-files", "--stage", "-z"], { cwd: checkout, encoding: "buffer" });
  if (!index.ok) throw Error("cannot verify isolated pre-push checkout");
  return new TextDecoder("utf-8", { fatal: true }).decode(index.stdout).split("\0").filter(Boolean).map(line => {
    const tab = line.indexOf("\t");
    const [mode, oid] = line.slice(0, tab).split(" ");
    return { mode, oid, path: line.slice(tab + 1) };
  });
}

// Read only the pin from the operator's local submodule object cache. The
// isolated Git processes never consult a submodule URL or its live Git config.
async function prepareFiles(checkout, gitDir, prepare, temp, links, executables, inspect) {
  const files = stagedFiles(checkout, inspect);
  const modules = files.filter(file => file.mode === "160000");
  for (const file of files) if (file.mode === "120000") links.push(join(checkout, file.path));
  for (const file of files) if (file.mode === "100755") executables.push(join(checkout, file.path));
  if (!modules.length) return;
  const config = inspect(["config", "--no-includes", "--null", "--blob", "HEAD:.gitmodules",
    "--get-regexp", "^submodule\\..*\\.path$"], { cwd: checkout, encoding: "buffer" });
  if (!config.ok) throw Error("cannot read pinned submodule paths from .gitmodules");
  const names = new Map();
  for (const row of new TextDecoder("utf-8", { fatal: true }).decode(config.stdout).split("\0").filter(Boolean)) {
    const newline = row.indexOf("\n");
    const path = row.slice(newline + 1);
    if (names.has(path)) throw Error("ambiguous pinned submodule path");
    names.set(path, row.slice("submodule.".length, newline - ".path".length));
  }
  for (const { path, oid } of modules) {
    const name = names.get(path);
    if (!name || isAbsolute(name) || /[\\\r\n]/.test(name) ||
        name.split("/").some(part => !part || part === "." || part === ".." || part.toLowerCase() === ".git"))
      throw Error("invalid local cache name for pinned submodule " + path);
    const cache = join(gitDir, "modules", name);
    const objects = join(cache, "objects");
    if (!lstatSync(objects, { throwIfNoEntry: false })?.isDirectory() || realpathSync(objects) !== objects || /[\r\n]/.test(objects))
      throw Error("missing local object cache for pinned submodule " + path + "; initialize submodules before publication");
    const target = join(checkout, path);
    const view = mkdtempSync(join(temp, "module-objects-"));
    try {
      await prepare(["init", "--quiet", "--bare", "--template=", view]);
      writeFileSync(join(view, "objects/info/alternates"), objects + "\n");
      writeFileSync(join(view, "refs/heads/pinned"), oid + "\n");
      await prepare(["init", "--quiet", "--template=", target]);
      await prepare(["-C", target, "fetch", "--quiet", "--depth=1", "--no-tags", "--no-recurse-submodules", view, "refs/heads/pinned"]);
      await prepare(["-C", target, "checkout", "--quiet", "--detach", oid]);
    } finally { rmSync(view, { recursive: true, force: true }); }
    await prepareFiles(target, cache, prepare, temp, links, executables, inspect);
  }
}

export function verifyCheckoutExecutables(files, helpers, binding) {
  if (binding.checkoutError) throw Error(binding.checkoutError + "; run the task again");
  if (!binding.checkoutEnrolled) throw Error("missing pre-worker project executable inventory; run the task again");
  for (const file of files) helpers.projectInterpreter(file, binding.interpreters ?? null);
}

export async function withRunCheckout(repo, entry, helpers, timeoutMs, action) {
  const dir = mkdtempSync(join(tmpdir(), "factory-run-base-"));
  try {
    const checkout = join(dir, "checkout");
    const env = scrubbedEnv({ workerEnv: [] }, { home: dir, extra: {
      GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_NO_REPLACE_OBJECTS: "1",
      DISPATCH_BASE: entry.base, DISPATCH_TIP: entry.tip,
    } });
    const prepareEnv = { ...env, PATH: helpers.transportPath, GIT_ALLOW_PROTOCOL: "file" };
    const inspect = (args, options) => git(args, { ...options, executable: helpers.trustedGit, env: prepareEnv });
    async function prepare(args) {
      const r = await run([helpers.trustedGit, "-c", "core.hooksPath=/dev/null", ...args],
        { cwd: dir, env: prepareEnv, timeoutMs });
      if (r.timedOut || r.error || r.code !== 0) throw Error("cannot prepare isolated run-base checkout");
    }
    await prepare(["clone", "--quiet", "--no-local", "--no-checkout", "--template=", "--", repo, checkout]);
    await prepare(["-C", checkout, "checkout", "--quiet", "--detach", entry.base]);
    if (entry.task) await prepare(["-C", checkout, "update-ref", "refs/heads/agent/" + entry.task, entry.tip]);
    await prepare(["-C", checkout, "remote", "remove", "origin"]);

    // A committed symlink must not reach into the live checkout or private Git state.
    const links = [];
    const executables = [];
    const common = inspect(["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd: repo });
    if (!common.ok) throw Error("cannot locate run-base Git directory");
    await prepareFiles(checkout, realpathSync(common.stdout.slice(0, -1)), prepare, dir, links, executables, inspect);
    const root = realpathSync(checkout);
    for (const link of links) {
      const relTarget = relative(root, realpathSync(link));
      if (isAbsolute(relTarget) || relTarget === ".." || relTarget.startsWith(".." + sep) ||
          relTarget.split(sep).some(part => part.toLowerCase() === ".git")) throw Error("pre-push checkout contains an external symlink");
    }
    return await action(checkout, { ...env, PATH: helpers.publisherPath(checkout, true) }, executables);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
