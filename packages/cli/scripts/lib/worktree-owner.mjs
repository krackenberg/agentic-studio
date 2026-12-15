// Cleanup authority is created only after Git has created a new task worktree.
import { lstatSync, mkdirSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";
import { git } from "./git.mjs";

export function registrations(repo) {
  const result = git(["worktree", "list", "--porcelain", "-z"], { cwd: repo });
  if (!result.ok) throw Error("cannot verify registered worktrees");
  return result.stdout.split("\0\0").filter(Boolean).map(record => {
    const fields = record.split("\0");
    return { path: fields[0].slice("worktree ".length), branch: fields.find(f => f.startsWith("branch "))?.slice(7) };
  });
}

function identity(path) {
  const stat = lstatSync(path, { bigint: true });
  if (!stat.isDirectory() || realpathSync(path) !== path) throw Error("unsafe task directory: " + path);
  return [path, String(stat.dev), String(stat.ino), String(stat.birthtimeNs)];
}

function inventory(root, id) {
  const homes = join(root, ".homes");
  return [root, join(root, id), homes, join(homes, id), join(homes, id + ".tools")].map(identity);
}

export function claimTask(repo, root, id) {
  const worktree = join(root, id);
  if (!registrations(repo).some(r => r.path === worktree && r.branch === "refs/heads/agent/" + id))
    throw Error("cannot establish ownership of task worktree");
  const homes = join(root, ".homes");
  mkdirSync(homes, { recursive: true });
  identity(homes);
  mkdirSync(join(homes, id), { mode: 0o700 });
  mkdirSync(join(homes, id + ".tools"), { mode: 0o700 });
  return inventory(root, id);
}

export function verifyTaskOwner(root, id, owner) {
  if (JSON.stringify(inventory(root, id)) !== JSON.stringify(owner)) throw Error("task directory ownership changed: " + id);
}

export function removeTaskHomes(root, id, owner) {
  const homes = join(root, ".homes");
  for (const [index, name] of [id, id + ".tools"].entries()) {
    const path = join(homes, name);
    for (const [directory, expected] of [[root, owner[0]], [homes, owner[2]], [path, owner[index + 3]]]) {
      if (JSON.stringify(identity(directory)) !== JSON.stringify(expected)) throw Error("scratch home ownership changed: " + directory);
    }
    rmSync(path, { recursive: true });
  }
}

export function clearToolsHome(root, id, owner) {
  verifyTaskOwner(root, id, owner);
  const home = join(root, ".homes", id + ".tools");
  for (const child of readdirSync(home)) rmSync(join(home, child), { recursive: true, force: true });
}
