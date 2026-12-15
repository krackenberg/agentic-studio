// The run ledger: .harness/runs.jsonl, one JSON line per task run. A write failure never changes an outcome (REQ-BG-009).
import { appendFileSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { clean } from "./text.mjs";

export const ledgerPath = (repo) => join(repo, ".harness", "runs.jsonl");

const sanitize = (v, secrets) => {
  if (typeof v === "string") return clean(v, secrets);
  if (Array.isArray(v)) return v.map((x) => sanitize(x, secrets));
  return v;
};

// All operations are synchronous. Anchor relative opens and renames to the
// checked directory so replacing its pathname cannot redirect a ledger write.
let ledgerDirectory;
function inLedgerDirectory(repo, fn) {
  const dir = dirname(ledgerPath(repo));
  const expected = lstatSync(dir, { bigint: true });
  if (!expected.isDirectory()) throw Error("unsafe ledger directory");
  const cwd = process.cwd();
  process.chdir(dir);
  try {
    const current = statSync(".", { bigint: true });
    const identity = current.dev + ":" + current.ino;
    if (current.dev !== expected.dev || current.ino !== expected.ino || (ledgerDirectory && ledgerDirectory !== identity))
      throw Error("ledger directory changed");
    ledgerDirectory = identity;
    return fn();
  } finally { process.chdir(cwd); }
}

function withLedger(flags, fn) {
  const fd = openSync("runs.jsonl", flags | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
  try {
    const stat = fstatSync(fd);
    if (stat.isDirectory()) throw Object.assign(Error("ledger is a directory"), { code: "EISDIR" });
    if (!stat.isFile() || stat.nlink !== 1) throw Error("unsafe ledger file");
    return fn(fd);
  } finally { closeSync(fd); }
}

const known = [];
function rawLines(repo) {
  try {
    return inLedgerDirectory(repo, () => withLedger(constants.O_RDONLY,
      fd => readFileSync(fd, "utf8").split("\n").filter(line => line.trim())));
  } catch (e) {
    if (e.code === "ENOENT" || e.code === "EISDIR") return [];
    throw e;
  }
}
export function trustExisting(repo) {
  for (const line of rawLines(repo)) known.push(line);
}

export function removeForged(repo) {
  const lines = rawLines(repo);
  if (lines.length === known.length && lines.every((line, index) => line === known[index])) return 0;
  inLedgerDirectory(repo, () => {
    const temporary = ".runs-" + randomUUID();
    writeFileSync(temporary, known.length ? known.join("\n") + "\n" : "", { flag: "wx", mode: 0o600 });
    try { renameSync(temporary, "runs.jsonl"); }
    finally { rmSync(temporary, { force: true }); }
  });
  return 1;
}

export function append(repo, entry, secrets) {
  const line = {};
  for (const [k, v] of Object.entries({ ts: new Date().toISOString(), ...entry })) {
    if (v !== undefined) line[k] = sanitize(v, secrets);
  }
  try {
    mkdirSync(dirname(ledgerPath(repo)), { recursive: true });
    const record = JSON.stringify(line);
    inLedgerDirectory(repo, () => withLedger(constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND,
      fd => appendFileSync(fd, record + "\n")));
    known.push(record);
  } catch (e) {
    process.stderr.write(`dispatch: warning: could not write the ledger (${e.code ?? e.message})\n`);
  }
}

export function readAll(repo) {
  const out = [];
  for (const l of rawLines(repo)) {
    if (!l.trim()) continue;
    try {
      const v = JSON.parse(l);
      if (v && typeof v === "object" && typeof v.task === "string" && typeof v.outcome === "string") out.push(v);
    } catch {
      // A corrupted line is skipped.
    }
  }
  return out;
}

/** Latest entry per task: the last line wins. The ts field is data a worker could set, so it never decides. */
export function latest(entries) {
  const by = new Map();
  for (const e of entries) by.set(e.task, e);
  return by;
}
