// Write-ahead record for plain upgrade. A retry uses the recorded bytes, including package files.
import { createHash, randomUUID } from "node:crypto";
import { executablePaths } from "./scaffold.mjs";
import { chmodSync, closeSync, fsyncSync, linkSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const stage = ".factory/upgrade.tmp";
export const journalPath = join(stage, "recovery.json");
export const stat = path => lstatSync(path, { throwIfNoEntry: false });
export const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const digest = bytes => bytes === null ? null : hash(bytes);

export function safeParent(path) {
  const parent = dirname(path);
  if (parent === ".") return true;
  return safeParent(parent) && (!stat(parent) || stat(parent).isDirectory());
}

export function read(path) {
  if (!safeParent(path) || (stat(path) && !stat(path).isFile())) throw new Error(`Expected a regular project file at ${path}.`);
  return stat(path) ? readFileSync(path) : null;
}

function syncDirectory(path) {
  if (process.platform === "win32") return;
  const fd = openSync(path, "r");
  try { fsyncSync(fd); } finally { closeSync(fd); }
}

// An owner slot is published already populated. Contending retries can claim only the
// next slot after a dead process, without unlinking another retry's live lock.
export function claimStage(directoryPath = stage) {
  const scratch = mkdtempSync(join(dirname(directoryPath), ".upgrade-owner-"));
  const owner = join(scratch, "owner-0");
  writeFileSync(owner, String(process.pid));
  try {
    if (!stat(directoryPath)) {
      try {
        renameSync(scratch, directoryPath);
        return;
      } catch (error) {
        if (!["EEXIST", "ENOTEMPTY"].includes(error.code)) throw error;
      }
    }
    if (!stat(directoryPath)?.isDirectory() || !stat(join(directoryPath, "owner-0"))?.isFile()) {
      throw new Error(`Unrecognized staging directory at ${directoryPath}.`);
    }
    const directory = stat(directoryPath);
    for (let n = 0; ; n++) {
      const slot = join(directoryPath, "owner-" + n);
      try {
        linkSync(owner, slot);
        const current = stat(directoryPath);
        if (current?.ino !== directory.ino || current.dev !== directory.dev) throw new Error("Upgrade owner changed. Retry.");
        return;
      } catch (error) { if (error.code !== "EEXIST") throw error; }
      if (!stat(slot)?.isFile()) throw new Error("Invalid upgrade owner record.");
      const pid = Number(readFileSync(slot));
      if (!Number.isSafeInteger(pid) || pid < 1) throw new Error("Invalid upgrade owner record.");
      try { process.kill(pid, 0); } catch (error) { if (error.code === "ESRCH") continue; throw error; }
      throw new Error("Another factory upgrade is running.");
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

export function finishStage(directoryPath = stage) {
  const done = directoryPath + "-" + randomUUID();
  renameSync(directoryPath, done);
  syncDirectory(dirname(directoryPath));
  rmSync(done, { recursive: true, force: true });
}

// File-level replacement keeps the installed CLI directory present across a process exit.
export function packageWrites(staged, installed) {
  const files = dir => readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(file => !file.isDirectory()).map(file => join(file.parentPath, file.name).slice(dir.length + 1));
  const writes = [];
  for (const name of new Set([...files(staged), ...files(installed)])) {
    const path = join(installed, name);
    const proposed = join(staged, name);
    const old = read(path);
    const bytes = read(proposed);
    if (digest(old) !== digest(bytes)) writes.push({ path, old, bytes, mode: stat(proposed)?.mode & 0o777 });
  }
  // Install new modules before their importers change; remove obsolete modules last.
  const order = write => write.old === null ? 0 : write.bytes === null ? 2 : 1;
  return writes.sort((a, b) => order(a) - order(b));
}

export function recordUpgrade(target, level, entries, writes, original) {
  const record = { schemaVersion: 1, id: randomUUID(), target, level, manifestHash: hash(original), entries,
    writes: writes.map(({ path, old, bytes, mode }) => ({
      path, old: digest(old), intended: digest(bytes), content: bytes?.toString("base64") ?? null,
      mode: mode ?? (stat(path) ? stat(path).mode & 0o777 : executablePaths.has(path) ? 0o755 : 0o644),
    })) };
  const tmp = join(stage, "journal-" + record.id);
  writeFileSync(tmp, JSON.stringify(record), { flag: "wx", mode: 0o600, flush: true });
  renameSync(tmp, journalPath);
  syncDirectory(stage);
  syncDirectory(dirname(stage));
}

function validate(record, allowed, manifest) {
  const fingerprint = value => value === null || /^[a-f0-9]{64}$/.test(value);
  if (record?.schemaVersion !== 1 || !/^[a-f0-9-]{36}$/.test(record.id) ||
      !Array.isArray(record.writes) || !Array.isArray(record.entries) || !/^[a-f0-9]{64}$/.test(record.manifestHash)) {
    throw new Error("Invalid upgrade recovery record.");
  }
  const seen = new Set();
  for (const [i, write] of record.writes.entries()) {
    if (!allowed(write.path) || seen.has(write.path) || !fingerprint(write.old) || !fingerprint(write.intended) ||
        (write.path === manifest && (i !== record.writes.length - 1 || write.old !== record.manifestHash || write.content === null)) ||
        (write.content !== null && typeof write.content !== "string") ||
        digest(write.content === null ? null : Buffer.from(write.content, "base64")) !== write.intended ||
        !Number.isInteger(write.mode) || write.mode < 0 || write.mode > 0o777) throw new Error("Invalid upgrade recovery write.");
    seen.add(write.path);
  }
}

export function replay(record, allowed, manifest) {
  validate(record, allowed, manifest);
  const manifestWrite = record.writes.find(w => w.path === manifest);
  const manifestHash = digest(read(manifest));
  const conflict = path => ({ path, action: "conflict", reason: `Preserved an intervening edit while resuming ${record.target}. Restore the previous or intended contents to resume.` });
  if (manifestHash !== record.manifestHash && manifestHash !== manifestWrite?.intended) return conflict(manifest);

  // Check the entire plan before applying any remaining writes, then check each destination again at replacement.
  function state(write) {
    if (!safeParent(write.path) || (stat(write.path) && !stat(write.path).isFile())) return "conflict";
    const live = digest(read(write.path));
    if (live === write.intended) return "done";
    return live === write.old ? "pending" : "conflict";
  }
  for (const write of record.writes) if (state(write) === "conflict") return conflict(write.path);
  for (const [i, write] of record.writes.entries()) {
    const current = state(write);
    if (current === "conflict") return conflict(write.path);
    const dir = dirname(write.path);
    const tmp = join(dir, `.factory-upgrade-${record.id}-${i}.tmp`);
    if (current === "done") {
      if (stat(tmp)) unlinkSync(tmp);
      continue;
    }
    if (write.content === null) {
      unlinkSync(write.path);
    } else {
      mkdirSync(dir, { recursive: true });
      // A killed writer may have left its private temporary file before rename.
      if (stat(tmp)) unlinkSync(tmp);
      try {
        writeFileSync(tmp, Buffer.from(write.content, "base64"), { flag: "wx", mode: 0o600, flush: true });
        chmodSync(tmp, write.mode);
        const latest = state(write);
        if (latest === "done") continue;
        if (latest === "conflict") return conflict(write.path);
        renameSync(tmp, write.path);
      } finally { if (stat(tmp)) unlinkSync(tmp); }
    }
    syncDirectory(dir);
  }
  return null;
}
