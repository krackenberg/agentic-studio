// Publisher paths and relative imports must resolve in the same verified tree
// for the API comparison and the subsequent credential-bearing draft command.
import { mkdtempSync, realpathSync, rmSync, statSync } from "node:fs";
import { basename, delimiter, dirname, isAbsolute, join, sep } from "node:path";
import { tmpdir } from "node:os";
import { findProgram, mapPath, projectPath } from "./checkout-paths.mjs";
import { authorityGit } from "./authority.mjs";
import { gitEnv } from "./env.mjs";
import { verifyCheckoutExecutables, withRunCheckout } from "./run-checkout.mjs";

function installedPublisher(repo, command, helpers) {
  const first = findProgram(command, repo, helpers.originalPath);
  if (command.includes(sep) && helpers.excluded(command)) throw Error("publisher executable is in a worker worktree");
  if (first && !helpers.excluded(first) && projectPath(repo, first) !== undefined) return first;
  return findProgram(command, repo, helpers.transportPath);
}

// External files must have a verifiable boundary in argv. A directory can supply
// executable modules, so it belongs in the run base or inside the adapter.
function externalArguments(repo, argv, helpers) {
  const files = new Map();
  if (/^(?:node|python[0-9.]*|ruby|perl|bash|sh)$/.test(basename(argv[0])) && argv[1]?.startsWith("-"))
    throw Error("interpreter publishers must name a script file before its arguments");
  for (const [index, arg] of argv.entries()) {
    if (!index) continue;
    const start = arg.startsWith("-") ? arg.indexOf("=") + 1 : 0;
    const path = arg.slice(start);
    if (/^-[^-].+/.test(arg) || /^(?:@|file:)/i.test(path) || (!isAbsolute(path) && path.split(sep).includes("..") && !path.startsWith("../")))
      throw Error("use a separate publisher argument for a file or directory");
    if (!isAbsolute(path) && !path.startsWith("../")) continue;
    if (helpers.excluded(path)) throw Error("publisher argument is in a worker worktree");
    if (projectPath(repo, path) !== undefined) continue;
    const resolved = mapPath(repo, repo, path);
    const stat = statSync(resolved, { throwIfNoEntry: false });
    if (!stat?.isFile()) throw Error("external publisher path must identify a regular file; keep directories in the run base");
    const pinned = helpers.pin(resolved);
    if (helpers.unavailable(pinned)) throw Error("cannot verify external publisher argument");
    files.set(index, { argument: arg.slice(0, start) + pinned, digest: helpers.executableDigest(pinned) });
  }
  return files;
}

function identity(program, files, helpers) {
  return [program && helpers.executableDigest(program), ...Array.from(files, ([index, file]) => [index, file.digest])];
}

function needsProjectTools(repo, base, argv, helpers, installed) {
  // A command can name a relative script, a PATH-installed project executable,
  // or a config file in --option=value. Consult the run base even if a tracked
  // path was removed from the live checkout after review.
  function tracked(path) {
    const rel = projectPath(repo, path);
    if (rel === undefined) return false;
    if (!rel) return true;
    let prefix = "";
    for (const part of rel.split(sep)) {
      prefix = prefix ? join(prefix, part) : part;
      const item = authorityGit(repo, ["--literal-pathspecs", "ls-tree", "-z", base, "--", prefix], prefix);
      if (!item) return false;
      if (!item.startsWith("040000 ") || prefix === rel) return true;
    }
    return false;
  }
  function hasProjectArgument(arg) {
    const value = arg.startsWith("-") && arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : arg;
    if (isAbsolute(value) || value.startsWith(".." + sep)) return projectPath(repo, value) !== undefined;
    return !value.startsWith("-") && (value.startsWith(".") || tracked(value));
  }
  function needsCheckout() {
    if (!installed || projectPath(repo, installed) !== undefined || argv.slice(1).some(hasProjectArgument)) return true;
    if (!argv[0].includes(sep)) {
      for (const dir of (helpers.originalPath ?? "").split(delimiter)) {
        if (findProgram(argv[0], repo, dir) === installed) break;
        if (tracked(join(dir, argv[0]))) return true;
      }
    }
    return false;
  }
  return helpers.hasProjectLinks || needsCheckout();
}

export function enrollPublisher(repo, argv, helpers) {
  const tools = helpers.publisherTools();
  helpers = { ...helpers, ...tools };
  const installed = installedPublisher(repo, argv[0], helpers);
  if (!installed) return { files: "unavailable", library: null, gitTransport: tools.gitTransport.identity, path: tools.manifest };
  const external = projectPath(repo, installed) === undefined;
  if (!external) helpers.projectInterpreter(installed);
  const program = external && (argv[0].includes(sep) ? helpers.pin(installed) : installed);
  return { projectTools: needsProjectTools(repo, "HEAD", argv, helpers, installed), interpreters: helpers.projectInterpreters, files: identity(program || null, externalArguments(repo, argv, helpers), helpers),
    library: program ? helpers.publisherRuntime(program) : null, gitTransport: tools.gitTransport.identity, path: tools.manifest };
}

export function verifiedPublisherTools(repo, argv, helpers, binding) {
  if (!binding?.path) throw Error("missing pre-worker publisher PATH binding; run the task again");
  const selected = { ...helpers, ...helpers.publisherTools(binding.path) };
  if (JSON.stringify(binding.gitTransport) !== JSON.stringify(selected.gitTransport.identity))
    throw Error("Git transport helpers differ from enrollment; run the task again");
  if (binding.library) {
    const program = installedPublisher(repo, argv[0], selected);
    if (!program || projectPath(repo, program) !== undefined ||
        selected.publisherRuntime(argv[0].includes(sep) ? selected.pin(program) : program) !== binding.library)
      throw Error("publisher Python library differs from the pre-worker binding; run the task again");
  }
  return selected;
}

export async function withPublisher(repo, entry, argv, helpers, binding, protocolSettings, timeoutMs, action) {
  const env = gitEnv({ credentials: true });
  env.PATH = helpers.originalPath;
  const installed = installedPublisher(repo, argv[0], helpers);
  const files = externalArguments(repo, argv, helpers);
  for (const arg of argv.slice(1)) {
    const value = arg.startsWith("-") && arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : arg;
    if (helpers.excluded(value)) throw Error("publisher argument is in a worker worktree");
  }
  const root = realpathSync(repo);

  const projectTools = needsProjectTools(repo, entry.base, argv, helpers, installed);
  const externalProgram = installed && argv[0].includes(sep) && projectPath(repo, installed) === undefined
    ? helpers.pin(installed) : projectTools ? undefined : installed;

  async function invoke(checkout, _env, executables) {
    env.PATH = helpers.publisherPath(checkout, projectTools);
    // A Git command run by a publisher inherits credentials. Suppress global
    // and repository hooks even when the publisher invokes Git itself.
    for (const key of Object.keys(env)) {
      if (key === "GIT_ALLOW_PROTOCOL" || key === "GIT_PROTOCOL_FROM_USER") continue;
      if (key.startsWith("GIT_") || key === "SSH_ASKPASS" || key === "SSH_ASKPASS_REQUIRE") delete env[key];
    }
    env.GIT_TERMINAL_PROMPT = "0";
    env.GIT_TRACE_REDACT = "1";
    env.GIT_EXEC_PATH = helpers.gitTransport.dir;
    env.GIT_CONFIG_NOSYSTEM = "1";
    env.GIT_CONFIG_GLOBAL = "/dev/null";
    env.GIT_CEILING_DIRECTORIES = dirname(checkout);
    const settings = [...protocolSettings, ["core.hooksPath", "/dev/null"]];
    env.GIT_CONFIG_COUNT = String(settings.length);
    for (const [i, [key, value]] of settings.entries()) {
      env["GIT_CONFIG_KEY_" + i] = key;
      env["GIT_CONFIG_VALUE_" + i] = value;
    }
    env.PWD = checkout;
    // Runtime preload and module search overrides can bypass the isolated
    // working directory before the publisher entry point starts.
    for (const key of ["OLDPWD", "INIT_CWD", "NODE_OPTIONS", "NODE_PATH", "PYTHONPATH", "PYTHONHOME",
      "RUBYLIB", "RUBYOPT", "PERL5LIB", "PERL5OPT", "BASH_ENV", "ENV"]) delete env[key];

    const publisher = argv.map((arg, index) => {
      if (files.has(index)) return files.get(index).argument;
      if (isAbsolute(arg) || arg.startsWith("../")) return mapPath(repo, checkout, arg);
      const equals = arg.indexOf("=");
      if (arg.startsWith("-") && equals > 0 && (isAbsolute(arg.slice(equals + 1)) || arg.slice(equals + 1).startsWith("../")))
        return arg.slice(0, equals + 1) + mapPath(repo, checkout, arg.slice(equals + 1));
      if (arg.includes(root + sep) || arg.includes(repo + sep))
        throw Error("use a separate publisher argument for a repository path");
      return arg;
    });
    const program = externalProgram ?? findProgram(publisher[0], checkout, env.PATH);
    if (!program || helpers.unavailable(program)) throw Error("cannot locate the registered publisher at its run base");
    publisher[0] = mapPath(repo, checkout, program);
    const local = projectTools && projectPath(checkout, publisher[0]) !== undefined;
    const actual = identity(local ? null : publisher[0], files, helpers);
    if (JSON.stringify(binding.files) !== JSON.stringify(actual))
      throw Error("publisher contents differ from the pre-worker binding; run the task again");
    if (helpers.publisherRuntime(publisher[0]) !== binding.library)
      throw Error("publisher Python library differs from the pre-worker binding; run the task again");
    if (projectTools) verifyCheckoutExecutables(executables, helpers, binding);
    return action(checkout, publisher, env);
  }

  if (!projectTools) {
    const dir = mkdtempSync(join(tmpdir(), "factory-publisher-"));
    try { return await invoke(dir); }
    finally { rmSync(dir, { recursive: true, force: true }); }
  }
  return withRunCheckout(repo, entry, helpers, timeoutMs, invoke);
}
