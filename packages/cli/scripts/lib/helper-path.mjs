// Snapshot executable aliases before credential-bearing commands start. Private
// PATH directories preserve lookup order and never point at live project code.
import {
  accessSync, chmodSync, closeSync, constants, copyFileSync, cpSync, existsSync, fstatSync, lstatSync,
  mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, readSync, readlinkSync, realpathSync, rmSync, statSync,
  symlinkSync, writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { basename, delimiter, dirname, join, resolve, sep } from "node:path";
import { authorityEnv } from "./env.mjs";
import { externalPath, findProgram, projectPath } from "./checkout-paths.mjs";

function runtimeKind(name) {
  if (name === "env") return "launcher";
  if (/^(?:(?:ba|da|z|k|tc|c|fi|a|mk)?sh|node(?:js)?|pythonw?|pypy|perl|ruby|lua|tclsh|wish|php|Rscript|pwsh)(?:[0-9]+(?:\.[0-9]+)*t?)?$/.test(name))
    return "interpreter";
}

export function fileDigest(file) {
  const hash = createHash("sha256");
  const buffer = Buffer.allocUnsafe(64 * 1024);
  const fd = openSync(file, "r");
  try {
    let count;
    while ((count = readSync(fd, buffer, 0, buffer.length)) > 0) hash.update(buffer.subarray(0, count));
    return hash.digest("hex");
  } finally { closeSync(fd); }
}

// Bind the copied tree, including names, types, and empty directories. Reject
// links in the private copy as well as in the source.
function libraryDigest(dir) {
  const hash = createHash("sha256");
  function visit(parent, relative) {
    for (const name of readdirSync(parent).sort()) {
      const file = join(parent, name);
      const path = join(relative, name);
      const stat = lstatSync(file);
      if (!stat.isFile() && !stat.isDirectory()) throw Error("cannot verify Python library entry");
      if (stat.isFile() && name.toLowerCase().endsWith(".pth")) {
        // Python site processes these files at startup. Accept only comments and
        // relative paths confined to the copied, link-free library.
        const contents = readFileSync(file, "latin1");
        if (/[^\t\r\n\x20-\x7e]/.test(contents)) throw Error("cannot verify Python startup path file: " + path);
        const lines = contents.split(/\r\n|[\r\n]/);
        for (const line of lines) {
          if (line.startsWith("#") || !line.trim()) continue;
          const target = resolve(parent, line.trimEnd());
          if (/^import[ \t]|[^\x20-\x7e]/.test(line) || line.startsWith("/") ||
              (target !== dir && !target.startsWith(dir + sep)))
            throw Error("cannot verify Python startup path file: " + path);
        }
      }
      hash.update(JSON.stringify([path, stat.isDirectory() ? "directory" : fileDigest(file)]) + "\n");
      if (stat.isDirectory()) visit(file, path);
    }
  }
  if (realpathSync(dir) !== dir || !lstatSync(dir).isDirectory()) throw Error("cannot verify Python library root");
  visit(dir, "");
  return hash.digest("hex");
}

// The dispatcher operates on a single project per process. Locate its
// boundary before even the first rev-parse, without relying on PATH Git.
let dispatcherTools;
const excludedRoots = new Set();
export function dispatcherHelpers(worktreeRoot) {
  if (!dispatcherTools || worktreeRoot !== undefined) {
    let repo = realpathSync(process.cwd());
    while (!existsSync(join(repo, ".git")) && dirname(repo) !== repo) repo = dirname(repo);
    if (dirname(repo) === repo) repo = realpathSync(process.cwd());
    const roots = workerRoots(repo, worktreeRoot);
    if (dispatcherTools) {
      // Newly registered task worktrees normally sit below the configured
      // root. Never re-enroll mutable PATH entries after a worker has run.
      for (const root of roots) if (!dispatcherTools.excluded(root))
        throw Error("worktree boundaries changed after helper inspection; retry publication");
      return dispatcherTools;
    }
    for (const root of roots) excludedRoots.add(root);
    dispatcherTools = publicationHelpers(repo, process.env.PATH, excludedRoots);
    process.once("exit", dispatcherTools.close);
  }
  return dispatcherTools;
}

// Bootstrap directly from Git's worktree registration files. Selecting a Git
// executable from PATH to discover these directories would trust PATH first.
function workerRoots(repo, configured) {
  const roots = new Set();
  function exclude(dir) {
    roots.add(dir);
    if (existsSync(dir)) roots.add(realpathSync(dir));
  }
  if (configured === undefined && existsSync(join(repo, "dispatch.config.json"))) {
    try { configured = JSON.parse(readFileSync(join(repo, "dispatch.config.json"), "utf8"))?.worktreeRoot; }
    catch (err) { if (!(err instanceof SyntaxError)) throw err; } // Normal config loading reports syntax errors.
  }
  if (typeof configured === "string" && configured) exclude(resolve(repo, configured));
  let admin = join(repo, ".git");
  if (!existsSync(admin)) return roots;
  if (statSync(admin).isFile()) {
    const match = /^gitdir: (.+)$/s.exec(readFileSync(admin, "utf8").replace(/\r?\n$/, ""));
    if (!match) throw Error("cannot verify Git worktree registration");
    admin = resolve(repo, match[1]);
  }
  const pointer = dir => readFileSync(dir, "utf8").replace(/\r?\n$/, "");
  const common = existsSync(join(admin, "commondir")) ? resolve(admin, pointer(join(admin, "commondir"))) : admin;
  if (common !== admin && common.endsWith(sep + ".git")) exclude(dirname(common));
  const registrations = join(common, "worktrees");
  if (existsSync(registrations)) for (const name of readdirSync(registrations)) {
    const dir = join(registrations, name);
    const tree = dirname(resolve(dir, pointer(join(dir, "gitdir"))));
    if (tree !== repo && (!existsSync(tree) || realpathSync(tree) !== repo)) exclude(tree);
  }
  return roots;
}

function publicationHelpers(repo, path, roots) {
  const rootPaths = [...roots];
  const inside = p => rootPaths.some(root => p === root || p.startsWith(root.endsWith(sep) ? root : root + sep));
  function excluded(file) {
    const absolute = resolve(repo, file);
    return inside(absolute) || (existsSync(absolute) && inside(realpathSync(absolute)));
  }
  const root = realpathSync(mkdtempSync(join(tmpdir(), "factory-helper-path-")));
  const close = () => rmSync(root, { recursive: true, force: true });
  try {
    const refused = join(root, "unavailable");
    writeFileSync(refused, "#!/bin/sh\nexit 126\n", { mode: 0o700 });
    const copies = new Map();
    const runtimes = new Map();
    // Relocatable CPython finds its standard library relative to its real
    // executable. Preserve that layout for a Python publisher without adding
    // a live module search path to the credential-bearing environment.
    function publisherRuntime(program) {
      const key = realpathSync(program);
      const library = runtimes.get(key);
      if (!library) return null;
      if (library.digest) {
        if (libraryDigest(library.dest) !== library.digest) throw Error("private Python library changed after enrollment");
        return library.digest;
      }
      cpSync(library.source, library.dest, { recursive: true, verbatimSymlinks: true,
        mode: constants.COPYFILE_FICLONE, filter(source) {
          const stat = lstatSync(source);
          if (realpathSync(source) !== source || (!stat.isDirectory() && !stat.isFile()))
            throw Error("cannot isolate a Python publisher library with links or special files");
          return true;
        } });
      library.digest = libraryDigest(library.dest);
      return library.digest;
    }
    // Root-owned installations retain their layout when every ancestor also
    // prevents operator writes. Mutable installations get independent bytes.
    const protectedDirs = new Map();
    function protectedPath(path, stat) {
      if (stat.uid !== 0 || (stat.mode & 0o022) || process.getuid?.() === 0) return false;
      try { accessSync(path, constants.W_OK); return false; } catch {}
      const parent = dirname(path);
      if (parent === path) return true;
      if (!protectedDirs.has(parent)) protectedDirs.set(parent, protectedPath(parent, statSync(parent)));
      return protectedDirs.get(parent);
    }
    const scriptIdentities = new Map();
    function executableDigest(file) {
      const script = scriptIdentities.get(realpathSync(file));
      if (!script) return fileDigest(file);
      if (realpathSync(script.pinned) !== script.pinned || fileDigest(file) !== script.bytes)
        throw Error("private script or interpreter changed after enrollment");
      return createHash("sha256").update(JSON.stringify([
        script.original, executableDigest(script.pinned), publisherRuntime(script.pinned),
      ])).digest("hex");
    }
    // Inspect only the kernel header. Leave immutable system interpreters in
    // place, and rewrite mutable interpreter names to private executable copies.
    function interpreter(file) {
      const fd = openSync(file, "r");
      const header = Buffer.alloc(256);
      let count;
      try { count = readSync(fd, header, 0, header.length, 0); } finally { closeSync(fd); }
      if (header[0] !== 35 || header[1] !== 33) return null;
      const end = header.subarray(0, count).indexOf(10);
      const line = end < 0 ? "" : header.subarray(2, end).toString("utf8");
      const match = /^[ \t]*(\/[^\s\0]+)([^\r\n\0]*)$/u.exec(line);
      return { program: match?.[1], args: match?.[2] ?? "", offset: end + 1 };
    }
    function resolveInterpreter(header, chain) {
      const program = header.program;
      if (!program || excluded(program) || projectPath(repo, program) !== undefined ||
          !existsSync(program) || !statSync(program).isFile()) return refused;
      try { accessSync(program, constants.X_OK); } catch { return refused; }
      if (basename(program) === "env" ? !/^[ \t]+[\w.+-]+[ \t]*$/.test(header.args) : header.args.trim()) return refused;
      return pin(program, chain);
    }
    // A protected system name may be a link to its interpreter: on Linux /bin/sh resolves to
    // /usr/bin/dash. It counts as immutable when it resolves to the pinned file and the
    // directory that holds the name is protected too, so the operator cannot repoint it.
    function systemAlias(program, pinned) {
      try {
        if (realpathSync(program) !== pinned) return false;
        const parent = dirname(program);
        return protectedPath(parent, statSync(parent));
      } catch { return false; }
    }
    const projectInterpreters = Object.create(null);
    function projectInterpreter(file, expected, mode = "rewrite") {
      const header = interpreter(file);
      if (!header) return;
      const pinned = resolveInterpreter(header, new Set());
      if (pinned === refused) throw Error("cannot verify project script interpreter; run the task again");
      const digest = [executableDigest(pinned), publisherRuntime(pinned)];
      if (expected === undefined) {
        projectInterpreters[header.program] = digest;
        return;
      }
      if (JSON.stringify(expected?.[header.program]) !== JSON.stringify(digest))
        throw Error("project script interpreter differs from its pre-worker binding; run the task again");
      if (pinned === header.program || systemAlias(header.program, pinned)) return;
      if (mode === "entry") return [pinned, ...header.args.trim().split(/\s+/).filter(Boolean), file];
      if (mode === "clean") throw Error("nested hook helper requires an immutable interpreter or /usr/bin/env with an enrolled PATH command");
      const line = "#!" + pinned + header.args + "\n";
      if (/\s/.test(pinned) || Buffer.byteLength(line) > 255) throw Error("cannot install verified project script interpreter");
      const body = readFileSync(file).subarray(header.offset);
      writeFileSync(file, Buffer.concat([Buffer.from(line), body]));
    }
    function pin(file, chain = new Set()) {
      const path = realpathSync(file);
      if (copies.has(path)) return copies.get(path);
      const stat = lstatSync(path);
      if (!stat.isFile() || excluded(path) || projectPath(repo, path) !== undefined) return refused;
      if (chain.has(path) || chain.size > 4) return refused;
      const immutable = protectedPath(path, stat);
      const systemHeader = immutable && interpreter(path);
      if (immutable && !systemHeader) { copies.set(path, path); return path; }
      if (systemHeader && resolveInterpreter(systemHeader, new Set([...chain, path])) === systemHeader.program) {
        copies.set(path, path);
        return path;
      }
      const prefix = mkdtempSync(join(root, "file-"));
      let dest = join(prefix, basename(path));
      if (/^python3\.\d+t?$/.test(basename(path))) {
        const lib = join(dirname(dirname(path)), "lib", basename(path));
        if (existsSync(join(lib, "encodings", "__init__.py"))) {
          const source = realpathSync(lib);
          if (excluded(source) || projectPath(repo, source) !== undefined) throw Error("Python publisher library is project-owned");
          mkdirSync(join(prefix, "bin"), { recursive: true });
          dest = join(prefix, "bin", basename(path));
          runtimes.set(dest, { source, dest: join(prefix, "lib", basename(path)) });
        }
      }
      const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const before = fstatSync(fd);
        if (before.dev !== stat.dev || before.ino !== stat.ino) throw Error("helper identity changed during inspection");
        // On APFS, clone large tools without writing to the installation.
        // Compare the clone to the open descriptor, even if the name moved.
        let cloned = false;
        if (process.platform === "darwin" && before.size >= 1024 * 1024) {
          cloned = spawnSync("/bin/cp", ["-c", path, dest], { env: {}, stdio: "ignore" }).status === 0;
          if (cloned && (!lstatSync(dest).isFile() || spawnSync("/usr/bin/cmp", ["-s", dest, "/dev/fd/3"],
            { env: {}, stdio: ["ignore", "ignore", "ignore", fd] }).status !== 0))
            throw Error("helper contents changed during inspection");
        }
        if (!cloned) copyFileSync("/dev/fd/" + fd, dest, constants.COPYFILE_FICLONE);
        const after = fstatSync(fd);
        if (after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs) throw Error("helper changed during inspection");
        let mode = 0o400;
        try { accessSync(path, constants.X_OK); mode = 0o500; } catch {}
        const header = mode === 0o500 && interpreter(dest);
        if (header) {
          const pinned = resolveInterpreter(header, new Set([...chain, path]));
          if (pinned === refused) { copies.set(path, refused); return refused; }
          if (pinned !== header.program) {
            const line = "#!" + pinned + header.args + "\n";
            if (/\s/.test(pinned) || Buffer.byteLength(line) > 255) { copies.set(path, refused); return refused; }
            const original = fileDigest(dest);
            const body = readFileSync(dest).subarray(header.offset);
            chmodSync(dest, 0o600);
            writeFileSync(dest, Buffer.concat([Buffer.from(line), body]));
            scriptIdentities.set(dest, { original, pinned, bytes: fileDigest(dest) });
          }
        }
        chmodSync(dest, mode);
      } finally { closeSync(fd); }
      copies.set(path, dest);
      return dest;
    }
    const dirs = new Map();
    let hasProjectLinks = false;
    for (const dir of new Set(externalPath(repo, path, excluded).split(delimiter).filter(Boolean))) {
      let entries;
      try { entries = readdirSync(dir, { withFileTypes: true }); }
      catch (err) { if (["EACCES", "EPERM", "ENOTDIR"].includes(err.code)) continue; throw err; }
      const view = mkdtempSync(join(root, "bin-"));
      const local = [];
      for (const entry of entries) {
        const file = join(dir, entry.name);
        let target = file;
        if (entry.isSymbolicLink()) {
          let direct;
          try {
            const destination = resolve(dirname(file), readlinkSync(file));
            if (excluded(destination)) continue;
            direct = projectPath(repo, destination);
            target = realpathSync(file);
          }
          catch (err) {
            if (!["ENOENT", "ENOTDIR", "ELOOP", "EACCES", "EPERM"].includes(err.code)) throw err;
            target = refused;
          }
          const rel = direct ?? projectPath(repo, target);
          if (rel !== undefined) {
            local.push({ name: entry.name, rel });
            hasProjectLinks = true;
            target = refused;
          }
        }
        // A refused git alias must not hide a later verified installation.
        if (entry.name === "git" && target === refused) continue;
        if (target !== refused) {
          if (!entry.isSymbolicLink() && !entry.isFile()) continue;
          if (!statSync(target).isFile()) continue;
          try { accessSync(target, constants.X_OK | constants.R_OK); } catch { continue; }
          try { target = pin(target); }
          catch (err) { if (err.code === "EACCES" || err.code === "EPERM") target = refused; else throw err; }
        }
        symlinkSync(target, join(view, entry.name));
      }
      dirs.set(dir, { dir: view, local });
    }
    const transportPath = [...dirs.values()].map(item => item.dir).join(delimiter);
    // Aliases in a verified PATH can share a target or a copy of its bytes.
    // Index only the snapshot directories selected for this publication.
    const runtimeIndexes = new Map();
    function transportRuntime(command, file, searchPath) {
      const declared = runtimeKind(basename(command));
      const resolved = file && runtimeKind(basename(realpathSync(file)));
      if (declared === "launcher" || resolved === "launcher") return "launcher";
      if (!file) return declared;
      if (!runtimeIndexes.has(searchPath)) {
        const kinds = new Map();
        for (const dir of searchPath.split(delimiter).filter(Boolean)) {
          for (const name of readdirSync(dir)) {
            const kind = runtimeKind(name);
            if (!kind) continue;
            const target = realpathSync(join(dir, name));
            if (target === refused) continue;
            const digest = executableDigest(target);
            if (kinds.get(digest) !== "launcher") kinds.set(digest, kind);
          }
        }
        runtimeIndexes.set(searchPath, kinds);
      }
      return runtimeIndexes.get(searchPath).get(executableDigest(file)) ?? resolved ?? declared;
    }
    const sshIdentities = new Map();
    function stockSsh(command, file, searchPath) {
      if (basename(command) === "ssh") return true;
      if (!file) return false; // Project helpers are classified in the run-base checkout.
      if (basename(realpathSync(file)) === "ssh") return true;
      if (!sshIdentities.has(searchPath)) {
        const digests = new Set();
        for (const dir of searchPath.split(delimiter).filter(Boolean)) {
          const entry = join(dir, "ssh");
          if (existsSync(entry) && realpathSync(entry) !== refused) digests.add(executableDigest(entry));
        }
        // A minimal PATH can omit the platform client, even when an explicit
        // transport executable is a renamed copy of that client.
        const system = "/usr/bin/ssh";
        if (existsSync(system) && protectedPath(realpathSync(system), statSync(system)))
          digests.add(executableDigest(system));
        sshIdentities.set(searchPath, digests);
      }
      return sshIdentities.get(searchPath).has(executableDigest(file));
    }
    const program = findProgram("git", repo, transportPath);
    if (!program || excluded(program) || projectPath(repo, program) !== undefined) throw Error("cannot resolve Git outside the project");
    const trustedGit = realpathSync(program);
    // Capture each PATH slot once. External aliases refer to the private
    // snapshots above. Project slots are resolved only inside the run base.
    const slots = [];
    for (const original of (path ?? "").split(delimiter)) {
      if (excluded(original)) continue;
      const rel = projectPath(repo, original);
      if (rel !== undefined) { slots.push({ project: rel }); continue; }
      if (!existsSync(original)) continue;
      const dir = realpathSync(original);
      if (dirs.has(dir)) slots.push({ dir });
    }

    function pathFor(checkout, includeProject, selected = slots) {
      const external = selected.filter(slot => slot.dir).map(slot => dirs.get(slot.dir).dir).join(delimiter);
      if (!includeProject) return external;
      const gitOnly = mkdtempSync(join(root, "git-"));
      const git = findProgram("git", repo, external);
      if (!git) throw Error("cannot resolve Git in publisher PATH");
      symlinkSync(realpathSync(git), join(gitOnly, "git"));
      const result = [gitOnly];
      for (const slot of selected) {
        if (slot.project !== undefined) { result.push(join(checkout, slot.project)); continue; }
        const item = dirs.get(slot.dir);
        if (item.local.length) {
          const aliases = mkdtempSync(join(root, "aliases-"));
          for (const link of item.local) {
            const pinned = join(checkout, link.rel);
            const resolved = realpathSync(pinned);
            const rel = projectPath(checkout, resolved);
            if (rel === undefined || rel.split(sep).some(part => part.toLowerCase() === ".git"))
              throw Error("publisher helper is outside the run-base project files");
            symlinkSync(resolved, join(aliases, link.name));
          }
          result.push(aliases);
        }
        result.push(item.dir);
      }
      return result.join(delimiter);
    }

    const gitTransports = new Map();
    function gitTransport(git, path) {
      if (gitTransports.has(git)) {
        const snapshot = gitTransports.get(git);
        for (const [name, expected] of Object.entries(snapshot.identity.files)) {
          const file = join(snapshot.dir, name);
          if (JSON.stringify([executableDigest(file), publisherRuntime(file)]) !== JSON.stringify(expected))
            throw Error("private Git transport helper changed after enrollment");
        }
        return snapshot;
      }
      const env = authorityEnv();
      env.PATH = path;
      delete env.GIT_EXEC_PATH;
      const result = spawnSync(git, ["--exec-path"], { env, cwd: root, encoding: "utf8", timeout: 30000 });
      const source = result.stdout?.trim();
      if (result.status !== 0 || !source?.startsWith("/") || excluded(source) || projectPath(repo, source) !== undefined)
        throw Error("cannot resolve trusted Git transport helpers");
      const dir = mkdtempSync(join(root, "git-exec-"));
      const files = {};
      for (const name of ["git-remote-http", "git-remote-https"]) {
        const original = join(source, name);
        if (!existsSync(original)) continue;
        accessSync(original, constants.X_OK);
        const executable = pin(original);
        if (executable === refused) throw Error("cannot verify Git transport helper " + name);
        symlinkSync(executable, join(dir, name));
        files[name] = [executableDigest(executable), publisherRuntime(executable)];
      }
      const transport = { dir, identity: { source, files } };
      gitTransports.set(git, transport);
      return transport;
    }

    function publisherTools(expected) {
      // Extra retry directories may serve local dispatcher diagnostics. They
      // never enter the publisher environment. Retained slots must still be
      // present in the enrolled order.
      const keys = expected && new Set(expected.slots.map(slot => JSON.stringify(slot)));
      const selected = keys ? slots.filter(slot => keys.has(JSON.stringify(slot))) : slots;
      const hash = createHash("sha256");
      const digests = new Map();
      for (const slot of selected) {
        hash.update(JSON.stringify(slot) + "\n");
        if (slot.project !== undefined) continue;
        const item = dirs.get(slot.dir);
        const aliases = new Map(item.local.map(link => [link.name, link.rel]));
        for (const name of readdirSync(item.dir).sort()) {
          const target = realpathSync(join(item.dir, name));
          if (!digests.has(target)) digests.set(target, [executableDigest(target), publisherRuntime(target)]);
          hash.update(JSON.stringify([name, digests.get(target), aliases.get(name) ?? null]) + "\n");
        }
      }
      const manifest = { slots: selected, digest: hash.digest("hex") };
      if (expected && expected.digest !== manifest.digest)
        throw Error("publisher PATH or Python library differs from the pre-worker binding; run the task again");
      const verifiedPath = pathFor(repo, false, selected);
      const git = findProgram("git", repo, verifiedPath);
      if (!git) throw Error("cannot resolve Git in enrolled PATH");
      const executable = realpathSync(git);
      return { manifest, transportPath: verifiedPath, trustedGit: executable, gitTransport: gitTransport(executable, verifiedPath),
        originalPath: selected.map(slot => slot.dir ?? join(repo, slot.project)).join(delimiter),
        hasProjectLinks: selected.some(slot => slot.dir && dirs.get(slot.dir).local.length),
        publisherPath: (checkout, includeProject) => pathFor(checkout, includeProject, selected) };
    }
    return { close, trustedGit, excluded, unavailable: file => realpathSync(file) === refused, pin, projectInterpreter, projectInterpreters, executableDigest, publisherRuntime, publisherTools, transportRuntime, stockSsh, transportPath, hasProjectLinks, publisherPath: pathFor };
  } catch (err) { close(); throw err; }
}
