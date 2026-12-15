// The dispatcher lock: .harness/dispatch.lock holds a pid (REQ-BG-011). It is created by hard-linking a fully written
// temp file into place, so a reader never sees a half-written lock and two starts cannot both succeed.
import { linkSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const lockPath = (repo) => join(repo, ".harness", "dispatch.lock");

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
};

const holder = (path) => {
  try {
    return { pid: Number.parseInt(readFileSync(path, "utf8"), 10), age: Date.now() - statSync(path).mtimeMs };
  } catch {
    return null;
  }
};

export function acquire(repo) {
  const path = lockPath(repo);
  mkdirSync(dirname(path), { recursive: true });
  if (!lstatSync(dirname(path)).isDirectory()) throw Error("unsafe ledger directory");
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${process.pid}\n`, { flag: "wx", mode: 0o600 });
  try {
    for (let i = 0; i < 5; i++) {
      try {
        linkSync(tmp, path);
        return;
      } catch (e) {
        if (e.code !== "EEXIST") throw e;
      }
      const h = holder(path);
      if (!h) continue; // gone in between: try again
      if (Number.isInteger(h.pid) && h.pid > 0 && alive(h.pid)) throw new Error(`another dispatch (pid ${h.pid}) holds the lock ${path}; wait for it or stop it`);
      if (!Number.isInteger(h.pid) && h.age < 2000) throw new Error(`another dispatch holds the lock ${path} (it is being written); try again`);
      // Stale: move it aside under a unique name, then check we did not move a lock someone just took.
      const aside = `${path}.stale.${process.pid}.${i}`;
      try {
        renameSync(path, aside);
      } catch {
        continue;
      }
      const moved = holder(aside);
      const takenByLive = moved && moved.pid !== h.pid && Number.isInteger(moved.pid) && alive(moved.pid);
      if (takenByLive) {
        try {
          linkSync(aside, path); // put the live dispatcher's lock back
        } catch {
          // Someone else created one meanwhile: that one stands.
        }
      }
      rmSync(aside, { force: true });
      if (takenByLive) throw new Error(`another dispatch (pid ${moved.pid}) holds the lock ${path}; wait for it or stop it`);
    }
    throw new Error(`could not take the lock ${path}`);
  } finally {
    rmSync(tmp, { force: true });
  }
}

export function release(repo) {
  const path = lockPath(repo);
  try {
    if (lstatSync(dirname(path)).isDirectory() && lstatSync(path).isFile() && Number.parseInt(readFileSync(path, "utf8"), 10) === process.pid) rmSync(path, { force: true });
  } catch {
    // Already gone.
  }
}
