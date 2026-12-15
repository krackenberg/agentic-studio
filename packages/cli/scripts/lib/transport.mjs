// Authenticated Git gets a private object database, refs and configuration.
// Project helper programs and their file arguments come from the run base.
import { closeSync, constants, fstatSync, openSync, statSync, existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve, sep } from "node:path";
import { scrubbedEnv } from "./env.mjs";
import { privateMatchUrl } from "./https-settings.mjs";
import { findProgram, projectPath } from "./checkout-paths.mjs";
import { treeEntry } from "./authority.mjs";
import { git, commonDir } from "./git.mjs";
import { verifyCheckoutExecutables, withRunCheckout } from "./run-checkout.mjs";

export function helperSettings(repo) {
  const rows = git(["config", "--null", "--get-regexp", "^(core\\.(sshcommand|askpass)|ssh\\.variant|credential\\.(.*\\.)?(helper|usehttppath|username))$"], { cwd: repo });
  if (!rows.ok && rows.code !== 1) throw Error("cannot read Git transport helper configuration");
  return rows.stdout.split("\0").filter(Boolean).map(row => {
    const split = row.indexOf("\n");
    if (split < 0 && row.endsWith(".usehttppath")) return [row, "true"];
    if (split < 1) throw Error("invalid Git transport helper configuration");
    return [row.slice(0, split), row.slice(split + 1)];
  });
}

const quote = word => "'" + word.replaceAll("'", "'\\''") + "'";

// Git ordinarily hands these strings to a shell. Accept literal argv here so
// all executable and file paths can be resolved before handing over credentials.
function words(command) {
  const parts = command.match(/(?:[^\s'"\\]+|'[^']*'|"[^"]*")+/g) ?? [];
  if (!parts.length || parts.join(" ") !== command.trim().replace(/\s+/g, " ") || /[\x00-\x1f$\x60;&|<>*?(){}\\]/.test(command))
    throw Error("use a transport helper executable and literal arguments");
  const args = parts.map(part => part.replace(/'([^']*)'|"([^"]*)"/g, (_, single, double) => single ?? double));
  for (const arg of args) {
    if (["-c", "-e", "--eval", "--command"].includes(arg) || /(?:ProxyCommand|LocalCommand)=/i.test(arg))
      throw Error("configure a transport helper executable instead of an inline command");
    if (arg.startsWith("-") && arg.includes("/")) throw Error("pass transport helper paths as separate arguments");
  }
  return args;
}

// Ask Git to match each distinct credential subsection against the original
// URL. A single --get-urlmatch across the whole config loses repeated helpers.
function activeSettings(repo, settings, url, endpoint) {
  const others = settings.filter(([key]) => !key.endsWith(".helper") && !key.endsWith(".usehttppath"));
  if (!/^https?:\/\//i.test(endpoint)) return others;
  const username = new URL(url).username;
  const matches = new Map([["", true]]);
  const helpers = [];
  for (const [key, value] of settings) {
    const variable = key.slice(key.lastIndexOf(".") + 1);
    if (variable !== "helper" && variable !== "usehttppath") continue;
    const scope = key.slice("credential.".length, -(variable.length + 1));
    if (!matches.has(scope)) {
      const input = '[credential ' + JSON.stringify(privateMatchUrl(scope, username)) + ']\nhelper = match\n';
      const match = git(["config", "--file", "-", "--get-urlmatch", "credential.helper", privateMatchUrl(url, username)], { cwd: repo, input });
      if (!match.ok && (match.code !== 1 || match.stderr)) throw Error("cannot match credential helper scope");
      matches.set(scope, match.ok);
    }
    if (!matches.get(scope)) continue;
    // Git applies all matching credential sections in configuration order.
    if (variable === "usehttppath") others.push([`credential.${endpoint}.useHttpPath`, value]);
    else if (value === "") helpers.length = 0;
    else helpers.push([`credential.${endpoint}.helper`, value]);
  }
  return [...others, ...helpers];
}

export function localTransport(url) {
  return /^file:\/\//i.test(url) || /^[a-z]:[\\/]/i.test(url) || !/^[^/]+:/.test(url);
}

export function sshTransport(url) {
  return /^(?:ssh|git\+ssh|ssh\+git):\/\//i.test(url) ||
    (!localTransport(url) && !url.includes("://") && !url.includes("::"));
}

function mirrorPath(repo, url) {
  const dir = /^file:\/\//i.test(url) ? fileURLToPath(url) : resolve(repo, url);
  return existsSync(join(dir, ".git")) ? join(dir, ".git") : dir;
}

const directoryId = stat => {
  if (!stat.isDirectory()) throw Error("local mirror must identify a Git directory");
  return stat.dev + ":" + stat.ino;
};
export function mirrorIdentity(repo, url) {
  return directoryId(statSync(mirrorPath(repo, url), { bigint: true }));
}

// Keep the directory open through draft creation. Each transport operation
// addresses that directory by identity even if the operator moves a symlink.
export function openMirror(repo, url) {
  const fd = openSync(mirrorPath(repo, url), constants.O_RDONLY | constants.O_DIRECTORY);
  try {
    const stat = fstatSync(fd, { bigint: true });
    const id = directoryId(stat);
    const path = process.platform === "darwin" ? "/.vol/" + stat.dev + "/" + stat.ino : "/proc/" + process.pid + "/fd/" + fd;
    if (directoryId(statSync(path, { bigint: true })) !== id) throw Error("cannot anchor local mirror");
    return { id, path, close: () => closeSync(fd) };
  } catch (err) { closeSync(fd); throw err; }
}

function validateTransportArgs(helpers, args, program, scriptBound) {
  if (!args || args.length < 2) return;
  const kind = helpers.transportRuntime(args[0], program, helpers.transportPath);
  if (kind === "launcher") throw Error("configure the transport helper directly instead of using env");
  if (kind === "interpreter" && (!scriptBound || args[1].startsWith("-")))
    throw Error("interpreter transport helpers must name a script file before their arguments");
}

function stockSshCommand(helpers, key, args, program) {
  if (key !== "core.sshcommand" || !helpers.stockSsh(args[0], program, helpers.transportPath)) return false;
  if (args.length !== 1) throw Error("use an explicit SSH adapter for custom SSH options");
  return true;
}

function transportPlan(repo, helpers, settings, url, endpoint, local, receivepack, env, commit, enroll = false) {
  const commands = [];
  for (const key of ["GIT_ASKPASS", "SSH_ASKPASS", "GIT_PROXY_COMMAND"]) {
    if (!local && env[key]) commands.push({ key, args: [env[key]], environment: true });
  }
  const ssh = !local && (env.GIT_SSH_COMMAND ?? settings.findLast(([k]) => k === "core.sshcommand")?.[1] ?? env.GIT_SSH);
  const sshEndpoint = sshTransport(endpoint);
  if (ssh || sshEndpoint) {
    const args = ssh ? words(ssh) : ["ssh"];
    commands.push({ key: "core.sshcommand", args });
  }
  for (const [key, value] of activeSettings(repo, local ? [] : settings, url, endpoint)) {
    if (key === "core.sshcommand") continue;
    if (key.startsWith("credential.") && !/^https?:\/\//i.test(endpoint)) continue;
    if (key === "core.askpass" && value) commands.push({ key, args: [value] });
    else if (key.endsWith(".helper") && value) {
      const args = words(value.replace(/^!/, ""));
      if (!value.startsWith("!") && !args[0].includes("/")) args[0] = "git-credential-" + args[0];
      commands.push({ key, args });
    } else commands.push({ key, value });
  }
  if (local && receivepack) commands.push({ key: "receivepack", args: words(receivepack) });
  const identities = [];
  const paths = commands.map(({ args }) => (args ?? []).map((word, index) => {
    const bareFile = index > 0 && !word.startsWith("-") && !word.includes("/") &&
      (existsSync(resolve(repo, word)) || treeEntry(repo, commit, word));
    const explicit = bareFile || isAbsolute(word) || word.startsWith(".") || word.includes("/");
    if (!explicit && index !== 0) return;
    const file = explicit ? resolve(repo, word) : findProgram(word, repo, helpers.transportPath);
    if (!file) throw Error("cannot resolve configured transport executable; run the task again");
    if (helpers.excluded(file)) throw Error("transport helper argument is in a worker worktree");
    const project = projectPath(repo, file);
    if (project !== undefined) {
      if (enroll) enroll();
      return { project };
    }
    // PATH lookup already returns a captured entry. Pin explicit paths through
    // the same snapshot before hashing the exact bytes that Git will use.
    const external = explicit ? helpers.pin(file) : realpathSync(file);
    if (helpers.unavailable(external)) throw Error("cannot verify transport helper file; run the task again");
    const identity = [word, index, helpers.executableDigest(external)];
    const library = index === 0 && helpers.publisherRuntime(external);
    if (library) identity.push(library);
    identities.push(identity);
    return { external };
  }));
  for (const [i, { key, args }] of commands.entries()) {
    // Project executables are resolved again inside the verified run-base checkout.
    stockSshCommand(helpers, key, args, paths[i][0]?.external);
    validateTransportArgs(helpers, args, paths[i][0]?.external, Boolean(paths[i][1]));
  }
  const digest = identities.length ? createHash("sha256").update(JSON.stringify(identities)).digest("hex") : null;
  return { commands, paths, digest };
}

export function transportHelperBinding(repo, helpers, settings, url, receivepack, onProject) {
  const endpoint = url.replace(/^(https:\/\/)[^/]*@/i, "$1");
  return transportPlan(repo, helpers, settings, url, endpoint, localTransport(url), receivepack, process.env, "HEAD", onProject).digest;
}

export async function withTransport({ repo, entry, env, helpers, timeoutMs, settings, helperBinding, publisherBinding, url, endpoint, receivepack, pin, trust, local, addConfig }, action) {
  const dir = mkdtempSync(join(tmpdir(), "factory-transport-"));
  try {
    // Local receiving hooks are independent programs. Give them a temporary
    // HOME and only the transport configuration constructed for this request.
    const base = local ? scrubbedEnv({ workerEnv: [] }, { home: dir }) : env;
    if (local) {
      base.PATH = helpers.transportPath;
      for (const key of Object.keys(env)) {
        if (/^GIT_CONFIG_(COUNT|(KEY|VALUE)_\d+)$/.test(key) ||
            ["GIT_ALLOW_PROTOCOL", "GIT_PROTOCOL_FROM_USER", "GIT_TERMINAL_PROMPT"].includes(key)) base[key] = env[key];
      }
    }
    const isolated = { ...base, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_NO_REPLACE_OBJECTS: "1", GIT_TRACE_REDACT: "1" };
    const initialized = spawnSync(helpers.trustedGit, ["init", "--bare", "--template=", dir], { cwd: dir, env: { PATH: env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" } });
    if (initialized.status !== 0) throw Error("cannot initialize the private transport repository");
    const objects = realpathSync(join(commonDir(repo), "objects"));
    if (/[\r\n]/.test(objects)) throw Error("invalid Git object directory");
    writeFileSync(join(dir, "objects/info/alternates"), objects + "\n");

    delete isolated.GIT_SSL_VERSION;
    delete isolated.GIT_SSL_CIPHER_LIST;
    if (trust?.version != null) addConfig(isolated, "http.sslVersion", trust.version);
    if (trust?.ciphers != null) addConfig(isolated, "http.sslCipherList", trust.ciphers);
    delete isolated.GIT_SSL_NO_VERIFY;
    delete isolated.GIT_SSL_CAINFO;
    delete isolated.GIT_PROXY_SSL_CAINFO;
    for (const [key, bytes] of [["http.sslCAInfo", trust?.bytes], ["http.proxySSLCAInfo", trust?.proxyBytes]]) {
      if (!bytes) continue;
      const file = join(dir, key + ".pem");
      writeFileSync(file, bytes, { flag: "wx", mode: 0o600 });
      addConfig(isolated, key, file);
    }
    if (trust?.redirects != null) addConfig(isolated, "http.followRedirects", trust.redirects);
    if (pin) {
      let value = pin.value;
      if (pin.bytes) {
        value = join(dir, "pinned-public-key");
        writeFileSync(value, pin.bytes, { flag: "wx", mode: 0o600 });
      }
      addConfig(isolated, "http.pinnedPubkey", value);
    }
    isolated.PWD = dir;
    for (const key of ["OLDPWD", "INIT_CWD", "NODE_OPTIONS", "NODE_PATH", "PYTHONPATH", "PYTHONHOME", "RUBYLIB", "RUBYOPT",
      "PERL5LIB", "PERL5OPT", "BASH_ENV", "ENV"]) delete isolated[key];
    const { commands, paths, digest } = transportPlan(repo, helpers, settings, url, endpoint, local, receivepack, isolated, entry.base);
    if (digest !== (helperBinding ?? null))
      throw Error("transport helper contents differ from the pre-worker binding; run the task again");
    delete isolated.GIT_SSH;
    delete isolated.GIT_SSH_COMMAND;
    async function execute(checkout, _env, executables) {
      if (executables) verifyCheckoutExecutables(executables, helpers, publisherBinding);
      let localReceive = receivepack;
      commands.forEach(({ key, args, value, environment }, i) => {
        if (!args) {
          addConfig(isolated, key, value);
          return;
        }
        const resolved = args.map((word, j) => {
          const source = paths[i][j];
          if (!source) return word;
          if (source.external) return source.external;
          const pin = realpathSync(join(checkout, source.project));
          const path = projectPath(checkout, pin);
          if (path === undefined || path.split(sep).some(part => part.toLowerCase() === ".git"))
            throw Error("transport helper must be a run-base project file");
          return pin;
        });
        validateTransportArgs(helpers, args, resolved[0], paths[i][1] && statSync(resolved[1]).isFile());
        if (environment) {
          isolated[key] = resolved[0];
          return;
        }
        // Git executes core.askPass as a literal filename.
        const stock = stockSshCommand(helpers, key, args, resolved[0]);
        const command = key === "core.askpass" ? resolved[0] : resolved.map(quote).join(" ") + (stock ? " -F /dev/null" : "");
        if (key === "receivepack") localReceive = command;
        else addConfig(isolated, key, key.endsWith(".helper") ? "!" + command : command);
      });
      return action(dir, isolated, localReceive);
    }
    return await (paths.some(row => row.some(source => source?.project !== undefined))
      ? withRunCheckout(repo, entry, helpers, timeoutMs, execute) : execute(dir));
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
