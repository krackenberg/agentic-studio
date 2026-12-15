// Run the installed pre-push check before the credential-bearing transport.
// The hook executable must be identical to a regular executable in the trusted
// main checkout's HEAD and the run base. A candidate worktree is never a source.
import { lstatSync, readFileSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { git } from "./git.mjs";
import { authorityEnv } from "./env.mjs";
import { run } from "./proc.mjs";
import { withRunCheckout } from "./run-checkout.mjs";
import { treeEntry } from "./authority.mjs";

import { dispatcherHelpers } from "./helper-path.mjs";

function hookGit(repo, helpers) {
  const env = authorityEnv();
  env.PATH = helpers.transportPath;
  delete env.GIT_EXEC_PATH;
  return { cwd: repo, executable: helpers.trustedGit, env };
}

export async function hookEnrollment(repo, commit) {
  const helpers = dispatcherHelpers();
  const hook = await inspectEnrollment(repo, commit, hookGit(repo, helpers));
  if (hook.oid && lstatSync(hook.installed, { throwIfNoEntry: false })?.isFile()) {
    const entry = { base: commit, tip: commit };
    try {
      await withRunCheckout(repo, entry, helpers, 30_000, async (_checkout, _env, executables) => {
        for (const file of executables) helpers.projectInterpreter(file);
      });
      hook.interpreters = { ...helpers.projectInterpreters };
    } catch (err) {
      hook.enrollmentError = err.message;
    }
  }
  return hook;
}

async function inspectEnrollment(repo, commit, options) {
  // Use the installation's effective hooksPath. The read-only git() helper
  // overrides this setting for its own operations.
  const location = await run([options.executable, "rev-parse", "--path-format=absolute", "--git-path", "hooks/pre-push"],
    { cwd: repo, env: { ...authorityEnv({ operatorConfig: true }), PATH: options.env.PATH }, timeoutMs: 30_000 });
  if (location.code !== 0 || !location.stdout.endsWith("\n")) throw Error("cannot locate installed pre-push hook");
  const installed = location.stdout.slice(0, -1);
  const rel = relative(repo, installed);
  const trackedInstall = !isAbsolute(rel) && !rel.startsWith(".." + sep) && !rel.startsWith(".git" + sep);
  const path = trackedInstall ? rel : ".githooks/pre-push";
  const base = treeEntry(repo, commit, path, options);
  return { installed, path, oid: base?.oid ?? null, mode: base?.mode ?? null };
}

export async function runPrePush({ repo, entry, remote, url, timeoutMs, helpers, hasPolicy, enrolled, needsPush }) {
  const options = hookGit(repo, helpers);
  if (!hasPolicy && enrolled === undefined) {
    // Old runs did not pin the hooks directory. Checking only today's path
    // cannot rule out a committed hook under the previous configuration.
    for (const commit of [entry.base, "HEAD"]) {
      const tree = git(["--no-replace-objects", "ls-tree", "-rz", "--name-only", commit], { ...options, encoding: "buffer" });
      if (!tree.ok || tree.stdout.toString("latin1").split("\0").some(path => /(?:^|\/)pre-push$/i.test(path)))
        throw Error("cannot confirm the pre-upgrade run was hook-free; run the task again");
    }
    return;
  }
  const current = await inspectEnrollment(repo, entry.base, options);
  if (!enrolled || Object.keys(current).some(key => current[key] !== enrolled[key]))
    throw Error("pre-push hook enrollment changed or is missing; run the task again");
  const { installed, path, oid, mode } = current;
  const head = treeEntry(repo, "HEAD", path, options);
  if (!hasPolicy && !head && !oid) return;
  const stat = lstatSync(installed, { throwIfNoEntry: false });
  if (!stat || !(stat.mode & 0o111)) {
    if (head || oid) throw Error("installed pre-push hook is missing or disabled");
    return;
  }
  if (!stat.isFile() || !head || head.mode !== "100755" || head.oid !== oid || mode !== "100755")
    throw Error("installed pre-push hook does not match a trusted committed executable");
  const blob = git(["--no-replace-objects", "cat-file", "blob", head.oid], { ...options, encoding: "buffer" });
  if (!blob.ok || !blob.stdout.equals(readFileSync(installed))) throw Error("installed pre-push hook differs from its committed contents");

  if (!needsPush) return;
  if (enrolled.enrollmentError) throw Error("pre-push interpreter enrollment failed: " + enrolled.enrollmentError + "; run the task again");
  await withRunCheckout(repo, entry, helpers, timeoutMs, async (checkout, env, executables) => {
    const hook = join(checkout, path);
    if (!lstatSync(hook).isFile() || !blob.stdout.equals(readFileSync(hook))) throw Error("isolated pre-push hook differs from its committed contents");
    for (const file of executables) if (file !== hook) helpers.projectInterpreter(file, enrolled.interpreters ?? null, "clean");
    const command = helpers.projectInterpreter(hook, enrolled.interpreters ?? null, "entry") ?? [hook];
    const ref = "refs/heads/agent/" + entry.task;
    const result = await run([...command, remote, url], { cwd: checkout, env,
      input: `${ref} ${entry.tip} ${ref} ${"0".repeat(entry.tip.length)}\n`, timeoutMs });
    if (result.timedOut || result.error || result.code !== 0) throw Error("pre-push hook " + (result.timedOut ? "timed out" : "rejected publication"));
  });
}
