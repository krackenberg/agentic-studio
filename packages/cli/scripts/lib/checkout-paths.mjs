// Translate paths owned by the live project to their counterparts in a private
// checkout. External tools stay in their operator-installed locations.
import { accessSync, constants, realpathSync } from "node:fs";
import { delimiter, isAbsolute, relative, resolve, sep } from "node:path";

function within(parent, path) {
  const rel = relative(parent, path);
  return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep);
}

export function projectPath(repo, path) {
  const absolute = resolve(repo, path);
  if (within(repo, absolute)) return relative(repo, absolute);
  let source;
  try { source = realpathSync(absolute); }
  catch (e) { if (e.code === "ENOENT" || e.code === "ENOTDIR") return undefined; throw e; }
  const root = realpathSync(repo);
  return within(root, source) ? relative(root, source) : undefined;
}

export function mapPath(repo, checkout, path) {
  const rel = projectPath(repo, path);
  return rel === undefined ? resolve(repo, path) : resolve(checkout, rel);
}

export function searchPath(repo, checkout, path) {
  const dirs = (path ?? "").split(delimiter);
  if (checkout === undefined) return dirs.filter(dir => projectPath(repo, dir) === undefined).map(dir => resolve(repo, dir)).join(delimiter);
  return dirs.map(dir => mapPath(repo, checkout, dir)).join(delimiter);
}

// Snapshot only existing, absolute, operator-owned directories. Canonical paths
// keep a later symlink retarget from changing the helper search directory.
export function externalPath(repo, path, excluded) {
  const dirs = [];
  for (const dir of (path ?? "").split(delimiter)) {
    if (!isAbsolute(dir) || excluded(dir) || projectPath(repo, dir) !== undefined) continue;
    try { dirs.push(realpathSync(dir)); }
    catch (e) { if (e.code !== "ENOENT" && e.code !== "ENOTDIR") throw e; }
  }
  return dirs.join(delimiter);
}

export function findProgram(command, cwd, path) {
  if (!path && !command.includes(sep)) return undefined;
  const candidates = command.includes(sep) ? [resolve(cwd, command)] :
    (path ?? "").split(delimiter).map(dir => resolve(cwd, dir, command));
  for (const file of candidates) {
    try { accessSync(file, constants.X_OK); return file; }
    catch { continue; }
  }
  return undefined;
}
