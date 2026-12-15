import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { A, B, C, commit, entry, fixture, git, hash, managed, manifestPath, offer, read, template, unauthorized, untouched, type Fixture } from "./install-helpers";
import { put } from "./harness-helpers";

const branch = "factory/upgrade-v" + B;
const args = ["upgrade", "--pr"];
const custom = "Committed project requirements\n";
function setup(edited = false) {
  const f = fixture();
  f.init(5);
  if (edited) put(f.dir, managed, custom);
  const base = commit(f.dir, "installed release A");
  const remote = f.attachOrigin();
  offer(A, B);
  return { f, base, remote };
}
interface PR { isDraft: boolean; baseRefName: string; headRefName: string }
function prs(f: Fixture): PR[] { return JSON.parse(readFileSync(f.prs, "utf8")); }
function published(f: Fixture, remote: string, base: string, head: string) {
  expect(git(remote, "rev-parse", branch)).toBe(head);
  expect(git(remote, "rev-parse", "main")).toBe(base);
  expect(git(f.dir, "rev-parse", "main")).toBe(base);
  expect(prs(f)).toEqual([expect.objectContaining({ isDraft: true, baseRefName: "main", headRefName: branch })]);
}

describe("factory upgrade --pr with a bare origin and recording gh", { timeout: 180_000 }, () => {
  it("@req REQ-INSTALL-006 keeps a pending attempt local, then publishes the exact resolution commit once", () => {
    const { f, base, remote } = setup(true);
    const refs = git(remote, "show-ref");
    const candidate = managed + ".factory-new";
    entry(f.command(args, 1, "incomplete"), managed, "pending");
    expect(git(f.dir, "branch", "--show-current")).toBe(branch);
    expect(git(f.dir, "rev-parse", "HEAD")).toBe(base);
    expect(git(f.dir, "rev-parse", "main")).toBe(base);
    expect(read(f.dir, managed)).toBe(custom);
    expect(read(f.dir, candidate)).toBe(template(B, managed));
    expect(read(f.dir, untouched)).toBe(template(B, untouched));
    expect(f.manifest().files[managed]).toMatchObject({ baseline: { version: A }, pending: { version: B, hash: hash(template(B, managed)) } });
    const snapshot = () => [git(f.dir, "status", "--porcelain"), git(f.dir, "diff", "HEAD"), git(f.dir, "show-ref"),
      read(f.dir, candidate), read(f.dir, manifestPath), git(remote, "show-ref"), prs(f)];
    const pending = snapshot();
    expect(git(remote, "show-ref")).toBe(refs);
    expect(prs(f)).toHaveLength(0);
    entry(f.command(args, 1, "error"), "worktree", "error");
    expect(snapshot()).toEqual(pending);

    offer(A, B, C);
    put(f.dir, managed, read(f.dir, candidate));
    f.command(["upgrade"]);
    expect(f.manifest().factoryVersion).toBe(B);
    expect(f.manifest().files[managed]?.baseline).toEqual({ version: B, hash: hash(template(B, managed)) });
    expect(Object.values(f.manifest().files).some(file => file.pending)).toBe(false);
    expect(existsSync(join(f.dir, candidate))).toBe(false);
    const resolution = commit(f.dir, "accept B candidate");
    unauthorized(); // Publishing a recorded resolution does not require registry access.
    for (let i = 0; i < 2; i++) {
      f.command(args);
      published(f, remote, base, resolution);
      expect(git(f.dir, "rev-parse", "HEAD")).toBe(resolution);
    }
  });

  it("@req REQ-INSTALL-006 refuses to publish a committed but unresolved candidate", () => {
    const { f, remote } = setup(true);
    const refs = git(remote, "show-ref");
    f.command(args, 1, "incomplete");
    commit(f.dir, "unresolved candidate");
    f.command(args, 1, "incomplete");
    expect(git(remote, "show-ref")).toBe(refs);
    expect(prs(f)).toHaveLength(0);
  });

  for (const failure of ["none", "push", "draft"]) {
    it(`@req REQ-INSTALL-006 publishes a clean upgrade exactly once with ${failure} failure`, () => {
      const { f, remote, base } = setup();
      const reject = failure === "push" ? put(remote, "hooks/pre-receive", "#!/bin/sh\nexit 1\n", 0o755) : f.prs + ".fail";
      if (failure === "draft") put(f.tools, "prs.json.fail", "");
      let head: string | undefined;
      if (failure !== "none") {
        f.command(args, 1, "error");
        head = git(f.dir, "rev-parse", branch);
        expect(head).not.toBe(base);
        expect(prs(f)).toEqual([]);
        expect(git(remote, "rev-parse", "main")).toBe(base);
        unlinkSync(reject);
      }
      f.command(args);
      published(f, remote, base, head ?? git(f.dir, "rev-parse", branch));
    });
  }

  it("@req REQ-INSTALL-006 preserves a conflicting remote head on publication retry", () => {
    const { f, remote, base } = setup();
    put(f.tools, "prs.json.fail", "");
    f.command(args, 1, "error");
    const resolution = git(f.dir, "rev-parse", branch);
    git(remote, "update-ref", "refs/heads/" + branch, base, resolution);
    unlinkSync(f.prs + ".fail");
    entry(f.command(args, 1, "incomplete"), branch, "conflict");
    expect(git(remote, "rev-parse", branch)).toBe(base);
    expect(git(f.dir, "rev-parse", branch)).toBe(resolution);
    expect(prs(f)).toEqual([]);
  });

  for (const failure of ["dirty", "no origin", "unrelated branch", "non-draft PR"]) {
    it(`@req REQ-INSTALL-006 preserves refs and files on preflight failure: ${failure}`, () => {
      const { f, remote, base } = setup();
      if (failure === "dirty") put(f.dir, "project-notes", "work in progress");
      if (failure === "no origin") git(f.dir, "remote", "remove", "origin");
      if (failure === "unrelated branch") git(f.dir, "branch", branch);
      if (failure === "non-draft PR") put(f.tools, "prs.json", JSON.stringify([{ number: 1, baseRefName: "main", headRefName: branch, isDraft: false, state: "OPEN" }]));
      const before = [git(f.dir,"show-ref"), git(remote,"show-ref"), git(f.dir,"status","--porcelain"), prs(f)];
      const operational = failure === "dirty" || failure === "no origin";
      const result = f.command(args, 1, operational ? "error" : "incomplete");
      if (operational) entry(result, failure === "dirty" ? "worktree" : "origin", "error");
      expect(git(f.dir,"rev-parse","HEAD")).toBe(base);
      expect([git(f.dir,"show-ref"), git(remote,"show-ref"), git(f.dir,"status","--porcelain"), prs(f)]).toEqual(before);
    });
  }
});
