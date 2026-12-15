import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, expect } from "vitest";
import { ROOT, put, scratch } from "./harness-helpers";

export const name = "@krackenberg/agentic-factory";
export const managed = "templates/REQUIREMENTS.md";
export const untouched = "templates/TASK.md";
export const manifestPath = ".factory/manifest.json";
export const assets = join(ROOT, "tests/scripts/install-fixtures");
export const read = (dir: string, path: string) => readFileSync(join(dir, path), "utf8");
export const hash = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");
export const A = "1.0.0", B = "1.1.0", C = "1.2.0";
export const retiredSharedRelease = "1.3.0";
const storage = realpathSync(scratch());
let registry: ChildProcess;
let origin: string;
const versions = new Map<string, { pkg: { name: string; version: string }; key: string; integrity: string }>();

function run(dir: string, command: string, args: string[], env: NodeJS.ProcessEnv) {
  const r = spawnSync(command, args, { cwd: dir, env, encoding: "utf8", timeout: 150_000, maxBuffer: 8 * 1024 * 1024 });
  if (r.error) throw r.error;
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}
// Scratch HOME isolates project credentials. Share only explicit SDK locations and tool caches.
const toolEnv = Object.fromEntries(["TMPDIR", "JAVA_HOME", "GRADLE_USER_HOME", "DOTNET_ROOT", "NUGET_PACKAGES",
  "GOCACHE", "GOMODCACHE", "GOLANGCI_LINT_CACHE"].flatMap(key => process.env[key] ? [[key, process.env[key]]] : []));
const baseEnv = { ...toolEnv, PATH: process.env.PATH, HOME: storage, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
  GIT_ALLOW_PROTOCOL: "file", GIT_TERMINAL_PROMPT: "0", npm_config_userconfig: join(storage, "empty.npmrc"), npm_config_globalconfig: "/dev/null",
  npm_config_cache: join(storage, "pack-cache"), npm_config_audit: "false", npm_config_fund: "false", npm_config_update_notifier: "false" };
export function checked(r: ReturnType<typeof run>) {
  expect(r.code, r.stderr + r.stdout).toBe(0);
  return r.stdout.trim();
}
export function git(dir: string, ...args: string[]) { return checked(run(dir, "git", args, baseEnv)); }
export function commit(dir: string, message: string) {
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", message);
  return git(dir, "rev-parse", "HEAD");
}
export function template(version: string, path: string) { return read(join(storage, version, "package"), path); }
export function offer(...available: string[]) {
  put(storage, "state.json", JSON.stringify({ releases: available.map(v => versions.get(v)) }));
}
export function unauthorized() { put(storage, "state.json", '{"deny":true}'); }

beforeAll(async () => {
  const archive = checked(run(ROOT, "npm", ["pack", "--silent", "--ignore-scripts", "--pack-destination", storage], baseEnv));
  for (const version of [A, B, C, retiredSharedRelease, "2.0.0-rc.1"]) {
    const release = join(storage, version);
    mkdirSync(release);
    checked(run(release, "tar", ["-xzf", join(storage, archive)], baseEnv));
    const dir = join(release, "package");
    const pkg = JSON.parse(read(dir, "package.json")) as { name: string; version: string };
    pkg.version = version;
    put(dir, "package.json", JSON.stringify(pkg));
    for (const path of [managed, untouched]) put(dir, path, read(dir, path) + '\n<!-- release ' + version + ' -->\n');
    if (version === B) {
      // Exercise language-specific candidates using valid source comments in release B.
      renameSync(join(dir, "scripts/scaffold.mjs"), join(dir, "scripts/base-scaffold.mjs"));
      put(dir, "scripts/scaffold.mjs", `export * from "./base-scaffold.mjs";
import { scaffold as base } from "./base-scaffold.mjs";
export function scaffold(...args) {
  const files = base(...args);
  for (const [path, bytes] of files) {
    if (path.endsWith(".py")) files.set(path, bytes + "\\n# Release B\\n");
    if ([".go", ".kt", ".java", ".cs"].some(ext => path.endsWith(ext))) files.set(path, bytes + "\\n// Release B\\n");
  }
  if (JSON.parse(files.get("factory.config.json")).preset === "python") {
    // A managed file whose template stays identical across promotion levels.
    files.set("src/runtime.py", "runtime = 'python'\\n");
  }
  return files;
}
`);
    }
    if (version === retiredSharedRelease) {
      renameSync(join(dir, "scripts/scaffold.mjs"), join(dir, "scripts/previous-scaffold.mjs"));
      put(dir, "scripts/scaffold.mjs", `export * from "./previous-scaffold.mjs";
import { scaffold as previous } from "./previous-scaffold.mjs";
export function scaffold(...args) {
  const files = previous(...args);
  files.delete("AGENTS.md");
  files.delete(".claude/settings.json");
  files.set("docs/release.md", "New release document\\n");
  return files;
}
`);
    }
    const key = version + ".tgz";
    checked(run(release, "tar", ["-czf", join(storage, key), "package"], baseEnv));
    const integrity = "sha512-" + createHash("sha512").update(readFileSync(join(storage, key))).digest("base64");
    versions.set(version, { pkg, key, integrity });
  }
  offer(A);
  registry = spawn(process.execPath, [join(assets, "registry.mjs"), storage, ROOT], { env: baseEnv, stdio: ["ignore", "pipe", "pipe"] });
  origin = await new Promise<string>((resolve, reject) => {
    let errors = "";
    registry.stderr?.on("data", part => { errors += part; });
    registry.once("error", reject);
    registry.once("exit", code => reject(new Error("Local registry exited " + code + ": " + errors)));
    registry.stdout?.once("data", part => resolve(String(part).trim()));
  });
}, 90_000);
afterAll(() => { registry?.kill(); });

interface Entry { path: string; action: string; reason: string }
interface Report { level: number | null; status: string; entries: Entry[] }
interface Stamp { version: string; hash: string }
interface Manifest { schemaVersion: number; factoryVersion: string; level: number; preset: string;
  files: Record<string, { baseline: Stamp; pending?: Stamp; owned?: Record<string, string> }> }

// Release the installed toolchain after each case rather than retaining dozens of npm projects.
const caseDirs: string[] = [];
export function caseDir() {
  const dir = realpathSync(scratch());
  caseDirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of caseDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
}, 60_000);

export function fixture(inGit = true, release = A) {
  offer(release);
  const dir = caseDir();
  const tools = caseDir();
  const prs = put(tools, "prs.json", "[]");
  copyFileSync(join(assets, "gh.cjs"), join(tools, "gh"));
  chmodSync(join(tools, "gh"), 0o755);
  const env = { ...baseEnv, HOME: tools, PATH: tools + ":" + baseEnv.PATH, FACTORY_FIXTURE_PRS: prs,
    npm_config_userconfig: put(tools, "npmrc", "@krackenberg:registry=" + origin + "/\n"),
    npm_config_cache: join(tools, "cache"), npm_config_registry: origin, npm_config_fetch_retries: "0" };
  if (inGit) {
    git(dir, "init", "-q", "-b", "main");
    git(dir, "config", "user.name", "Acceptance");
    git(dir, "config", "user.email", "acceptance@example.invalid");
  }
  const cli = (args: string[], extra: Record<string, string> = {}) => {
    const bin = args[0] === "init" ? join(storage, release, "package/bin/factory.mjs") : join(dir, "node_modules", name, "bin/factory.mjs");
    return run(dir, process.execPath, [bin, ...args], { ...env, ...extra });
  };
  const command = (args: string[], code = 0, status = "ok") => {
    const r = cli(args);
    expect(r.code, r.stderr + r.stdout).toBe(code);
    expect(r.stdout.trim(), r.stderr).toMatch(/^\{/);
    const result = JSON.parse(r.stdout) as Report;
    expect(result).toMatchObject({ status, entries: expect.any(Array) });
    for (const entry of result.entries) expect(entry).toMatchObject({ path: expect.any(String), action: expect.any(String), reason: expect.any(String) });
    return result;
  };
  const manifest = (): Manifest => JSON.parse(read(dir, manifestPath));
  return { dir, tools, prs, env, cli, command, manifest,
    initScript: (...args: string[]) => run(dir, process.execPath, [join(storage, release, "package/scripts/init.mjs"), ...args], env),
    init: (level: number) => command(["init", "--level", String(level)]),
    local: (cmd: string, args: string[]) => run(dir, cmd, args, env),
    attachOrigin() {
      const remote = caseDir();
      git(remote, "init", "--bare", "-q", "-b", "main");
      git(dir, "remote", "add", "origin", remote);
      git(dir, "push", "-qu", "origin", "main");
      git(dir, "remote", "set-head", "origin", "main");
      return remote;
    } };
}
export type Fixture = ReturnType<typeof fixture>;
export function entry(r: Report, path: string, action: string) {
  expect(r.entries).toContainEqual(expect.objectContaining({ path, action }));
}
