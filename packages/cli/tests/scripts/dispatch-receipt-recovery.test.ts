import { existsSync, linkSync, lstatSync, readFileSync, renameSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { waitExit } from "./dispatch-helpers";
import { put } from "./harness-helpers";
import { project, task } from "./standing-orders-helpers";

it.each(["setup", "worker"])("@req REQ-BG-011 @req REQ-BG-012 restores prior evidence before releasing an interrupted %s", async stage => {
  const f = project("{}");
  const info = join(f.repo, ".git/info/factory-reviewed");
  const receipt = join(info, task + ".json.base");
  const marker = join(f.root, "changed");
  f.task("later");
  expect(f.run(["run", task]).code).toBe(0);
  const original = readFileSync(receipt, "utf8");
  if (stage === "setup") {
    f.setConfig({ setup: ["node", "-e", "const fs=require('node:fs');fs.writeFileSync(process.argv[1],'changed');fs.writeFileSync(process.argv[2],'ready');setTimeout(()=>{},30000)", receipt, marker] });
  } else {
    f.plan("later", [{ writeAbs: { [receipt]: "changed", [marker]: "ready" }, sleepMs: 30_000 }]);
  }
  const child = f.start(["run", "later", "--publish"]);
  const exited = waitExit(child);
  try {
    await expect.poll(() => existsSync(marker), { timeout: 60_000 }).toBe(true);
  } finally {
    child.kill("SIGTERM");
    await exited;
  }
  expect(child.exitCode).toBe(130);
  expect(readFileSync(receipt, "utf8")).toBe(original);
  expect(f.outcome("later")).toBe("failed");
  expect(f.ghCalls()).toHaveLength(0);
  expect(existsSync(join(f.repo, ".harness/dispatch.lock"))).toBe(false);
}, 90_000);

it("@req REQ-BG-012 restores a replaced receipt and removes a new link without writing through either", () => {
  const f = project("{}");
  f.task("later");
  expect(f.run(["run", task]).code).toBe(0);
  const info = join(f.repo, ".git/info/factory-reviewed");
  const receipt = join(info, task + ".json.base");
  const original = readFileSync(receipt, "utf8");
  const sentinel = put(f.root, "sentinel", "untouched");
  const extra = join(info, "extra-link");
  f.plan("later", [{ remove: [receipt], symlink: { [receipt]: sentinel, [extra]: sentinel } }]);
  const r = f.run(["run", "later"]);
  expect(r.code).not.toBe(0);
  expect(r.out).toContain("shared git state changed");
  expect(lstatSync(receipt).isFile()).toBe(true);
  expect(readFileSync(receipt, "utf8")).toBe(original);
  expect(readFileSync(sentinel, "utf8")).toBe("untouched");
  expect(lstatSync(extra, { throwIfNoEntry: false })).toBeUndefined();
}, 90_000);

it.each(["receipt", "registration", "directory", "info"])("@req REQ-BG-007 refuses delayed publication through a linked %s", which => {
  const f = project("{}");
  expect(f.run(["run", task]).code).toBe(0);
  const info = join(f.repo, ".git/info");
  const directory = join(info, "factory-reviewed");
  const leaf = which === "registration" ? ".generation" : ".base";
  const path = which === "info" ? info : which === "directory" ? directory : join(directory, task + ".json" + leaf);
  const relocated = join(f.root, "relocated");
  renameSync(path, relocated);
  symlinkSync(relocated, path);
  const r = f.run(["publish", task]);
  expect(r.code, r.out).not.toBe(0);
  expect(f.ghCalls()).toHaveLength(0);
  expect(existsSync(join(f.origin, "refs/heads/agent", task))).toBe(false);
}, 90_000);

it("@req REQ-BG-012 restores the evidence directory itself when its path becomes a directory link", () => {
  const f = project("{}");
  f.task("later");
  expect(f.run(["run", task]).code).toBe(0);
  const directory = join(f.repo, ".git/info/factory-reviewed");
  const basename = task + ".json.base";
  const original = readFileSync(join(directory, basename), "utf8");
  const other = join(f.root, "other");
  const sentinel = put(other, basename, "untouched");
  const relocate = "const fs=require('node:fs');const [from,to,other]=process.argv.slice(1);fs.renameSync(from,to);fs.symlinkSync(other,from)";
  f.setConfig({ setup: ["node", "-e", relocate, directory, join(f.root, "saved"), other] });
  const r = f.run(["run", "later"]);
  expect(r.code).not.toBe(0);
  expect(r.out).toContain("shared git state changed");
  expect(lstatSync(directory).isDirectory()).toBe(true);
  expect(readFileSync(join(directory, basename), "utf8")).toBe(original);
  expect(readFileSync(sentinel, "utf8")).toBe("untouched");
}, 90_000);

it("@req REQ-BG-012 @req REQ-BG-007 refuses oversized evidence before a worker or delayed publication", () => {
  const f = project("{}");
  f.task("later");
  expect(f.run(["run", task]).code).toBe(0);
  const path = ".git/info/factory-reviewed/change.json.base";
  const receipt = readFileSync(join(f.repo, path), "utf8");
  put(f.repo, path, receipt + " ".repeat(4 * 1024 * 1024));
  expect(f.run(["run", "later"]).out).toContain("cannot snapshot oversized protected Git file");
  expect(f.attempts("later")).toBe(0);
  expect(f.run(["publish", task]).out).toContain("publication evidence exceeds the recovery size limit");
  expect(f.ghCalls()).toHaveLength(0);
  expect(existsSync(join(f.origin, "refs/heads/agent", task))).toBe(false);
}, 90_000);

it("@req REQ-BG-012 never enrolls a hard-linked receipt as a recovery baseline", () => {
  const f = project("{}");
  f.task("later");
  expect(f.run(["run", task]).code).toBe(0);
  const receipt = join(f.repo, ".git/info/factory-reviewed/change.json.base");
  linkSync(receipt, join(f.root, "second-name"));
  const r = f.run(["run", "later"]);
  expect(r.code).not.toBe(0);
  expect(r.out).toContain("cannot snapshot unsafe publication evidence");
  expect(f.attempts("later")).toBe(0);
  expect(lstatSync(receipt).nlink).toBe(2);
}, 90_000);

it("@req REQ-BG-012 @req REQ-BG-007 holds delayed publication after incomplete recovery", () => {
  const f = project("{}");
  f.task("later");
  expect(f.run(["run", task]).code).toBe(0);
  f.plan("later", [{ git: [["branch", "fixture-ref", "HEAD"]] }]);
  const r = f.run(["run", "later"]);
  expect(r.code).not.toBe(0);
  expect(r.out).toContain("incomplete shared Git state recovery: refs");
  expect(f.run(["publish", task]).out).toContain("shared Git state recovery is incomplete");
  expect(f.ghCalls()).toHaveLength(0);
}, 90_000);

it("@req REQ-BG-012 refuses oversized shared Git hooks before starting a worker", () => {
  const f = project("{}");
  put(f.repo, ".git/hooks/fixture", " ".repeat(4 * 1024 * 1024 + 1));
  const r = f.run(["run", task, "--publish"]);
  expect(r.out).toContain("cannot snapshot oversized protected Git file: hooks/fixture");
  expect(r.code).not.toBe(0);
  expect(f.attempts(task)).toBe(0);
  expect(f.ghCalls()).toHaveLength(0);
}, 90_000);
