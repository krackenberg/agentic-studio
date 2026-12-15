import { cpSync, existsSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { A, B, C, assets, caseDir, checked, commit, entry, fixture, git, hash, managed, manifestPath, name, offer, read, retiredSharedRelease, template, unauthorized, untouched } from "./install-helpers";
import { put } from "./harness-helpers";

const sidecar = managed + ".factory-new";
const custom = "Local requirements\r\n";
describe("upgrading a packed consumer through its installed CLI", { timeout: 180_000 }, () => {
  it("@req REQ-INSTALL-005 updates the untouched template and package pair while preserving a local edit", () => {
    const f = fixture();
    f.init(5);
    expect(read(f.dir, managed)).toBe(template(A, managed));
    put(f.dir, managed, custom);
    offer(A, B);
    const r = f.command(["upgrade"], 1, "incomplete");
    entry(r, managed, "pending");
    entry(r, untouched, "updated");
    expect(read(f.dir, managed)).toBe(custom);
    expect(read(f.dir, untouched)).toBe(template(B, untouched));
    expect(f.manifest().files[untouched]?.baseline).toEqual({ version: B, hash: hash(template(B, untouched)) });
    expect(read(f.dir, sidecar)).toBe(template(B, managed));
    expect(f.manifest().files[managed]).toMatchObject({ baseline: { version: A, hash: hash(template(A, managed)) },
      pending: { version: B, hash: hash(template(B, managed)) } });
    expect(JSON.parse(read(f.dir, join("node_modules", name, "package.json"))).version).toBe(B);
    expect(JSON.parse(read(f.dir, "package.json")).devDependencies[name]).toBe(B);
    expect(JSON.parse(read(f.dir, "package-lock.json")).packages["node_modules/" + name].version).toBe(B);
    offer(A, B, C);
    f.command(["upgrade"], 1, "incomplete");
    expect(read(f.dir, untouched)).toBe(template(C, untouched));
    expect(f.manifest().files[untouched]?.baseline).toEqual({ version: C, hash: hash(template(C, untouched)) });
    expect(f.manifest().files[managed]).toMatchObject({
      baseline: { version: A, hash: hash(template(A, managed)) }, pending: { version: B, hash: hash(template(B, managed)) },
    });
    expect(read(f.dir, managed)).toBe(custom);
    expect(read(f.dir, sidecar)).toBe(template(B, managed));
  });

  it("@req REQ-INSTALL-005 installs new paths and retires paths that only existed in the prior manifest", () => {
    const f = fixture();
    f.init(5);
    // Represent an older scaffold using the public v1 manifest. B introduces these two paths.
    const prior = f.manifest();
    delete prior.files[managed];
    delete prior.files[untouched];
    rmSync(join(f.dir, untouched));
    put(f.dir, managed, custom);
    const oldBytes = "Release A only\n";
    for (const path of ["docs/obsolete.md", "docs/customized.md"]) {
      put(f.dir, path, oldBytes);
      prior.files[path] = { baseline: { version: A, hash: hash(oldBytes) } };
    }
    put(f.dir, "docs/customized.md", custom);
    put(f.dir, manifestPath, JSON.stringify(prior));
    offer(A,B);
    const r = f.command(["upgrade"], 1, "incomplete");
    entry(r, untouched, "installed");
    entry(r, managed, "conflict");
    entry(r, "docs/obsolete.md", "removed");
    entry(r, "docs/customized.md", "retired");
    expect(read(f.dir, untouched)).toBe(template(B, untouched));
    expect(read(f.dir, managed)).toBe(custom);
    expect(read(f.dir, "docs/customized.md")).toBe(custom);
    expect(existsSync(join(f.dir, "docs/obsolete.md"))).toBe(false);
    for (const path of [managed, "docs/obsolete.md", "docs/customized.md"]) {
      expect(f.manifest().files[path]).toBeUndefined();
    }
    expect(f.manifest().files[untouched]?.baseline).toEqual({ version: B, hash: hash(template(B, untouched)) });
    const retry = f.command(["upgrade"], 1, "incomplete");
    entry(retry, managed, "conflict");
    expect(read(f.dir, managed)).toBe(custom);
    // Moving the project file aside lets the same B release finish installing.
    renameSync(join(f.dir, managed), join(f.dir, "local-requirements.md"));
    entry(f.command(["upgrade"]), managed, "installed");
    expect(read(f.dir, managed)).toBe(template(B, managed));
    expect(read(f.dir, "local-requirements.md")).toBe(custom);
  });

  it("@req REQ-INSTALL-005 uses the target inventory and retires only owned portions of shared files", () => {
    const f = fixture();
    f.init(6);
    const instructions = "Project instructions\n";
    put(f.dir, "AGENTS.md", instructions + read(f.dir, "AGENTS.md"));
    const path = ".claude/settings.json";
    const settings = JSON.parse(read(f.dir, path));
    settings.permissions.deny.push("Read(./project-secret)");
    settings.hooks.PreToolUse[0].hooks[0].timeout = 444;
    put(f.dir, path, JSON.stringify(settings));
    offer(A, retiredSharedRelease);
    const report = f.command(["upgrade"]);
    entry(report, "docs/release.md", "installed");
    expect(read(f.dir, "docs/release.md")).toBe("New release document\n");
    for (const shared of ["AGENTS.md", path]) {
      entry(report, shared, "retired");
      expect(f.manifest().files[shared]).toBeUndefined();
    }
    expect(read(f.dir, "AGENTS.md")).toContain(instructions);
    expect(read(f.dir, "AGENTS.md")).not.toContain("<!-- factory:begin -->");
    const remaining = JSON.parse(read(f.dir, path));
    expect(remaining.permissions.deny).toEqual(["Read(./project-secret)"]);
    expect(remaining.hooks.PreToolUse.flatMap((group: { hooks: unknown[] }) => group.hooks))
      .toEqual([settings.hooks.PreToolUse[0].hooks[0]]);
  });

  it("@req REQ-INSTALL-007 rejects a manifest that lists Git metadata as a retired file", () => {
    const f = fixture();
    f.init(5);
    const manifest = f.manifest();
    const path = ".git/config";
    const original = read(f.dir, path);
    manifest.files[path] = { baseline: { version: A, hash: hash(original) } };
    const bytes = JSON.stringify(manifest);
    put(f.dir, manifestPath, bytes);
    offer(A,B);
    entry(f.command(["upgrade"], 2, "error"), manifestPath, "error");
    expect(read(f.dir, path)).toBe(original);
    expect(read(f.dir, manifestPath)).toBe(bytes);
  });

  it("@req REQ-INSTALL-005 keeps a conflicting package and lockfile together before touching templates", () => {
    const f = fixture();
    f.init(5);
    const pkg = read(f.dir, "package.json").trim() + "\n\n";
    put(f.dir, "package.json", pkg);
    const lock = read(f.dir, "package-lock.json");
    offer(A,B);
    f.command(["upgrade"], 1, "incomplete");
    expect(read(f.dir, "package.json")).toBe(pkg);
    expect(read(f.dir, "package-lock.json")).toBe(lock);
    expect(read(f.dir, untouched)).toBe(template(A, untouched));
  });

  for (const collision of ["local deletion", "edited candidate", "different release", "hand merge"]) {
    it(`@req REQ-INSTALL-009 preserves the installed baseline across a ${collision}`, () => {
      const f = fixture();
      f.init(5);
      if (collision === "local deletion") rmSync(join(f.dir, managed));
      else put(f.dir, managed, custom);
      offer(A,B);
      f.command(["upgrade"], 1, "incomplete");
      expect(read(f.dir, sidecar)).toBe(template(B, managed));
      if (collision === "local deletion") {
        expect(existsSync(join(f.dir, managed))).toBe(false);
        const check = f.cli(["check", "--level", "5"]);
        expect(check.code).toBe(1);
        expect(check.stdout).toContain(managed);
      }
      if (collision === "edited candidate") put(f.dir, sidecar, "candidate being reviewed\n");
      if (collision === "different release") offer(A,B,C);
      if (collision === "hand merge") put(f.dir, managed, "hand-merged project version\n");
      const before = read(f.dir, sidecar);
      const r = f.command(["upgrade"], 1, "incomplete");
      if (["edited candidate", "different release"].includes(collision)) {
        expect(r.entries.some(e => [managed, sidecar].includes(e.path) && e.action === "conflict")).toBe(true);
      }
      expect(read(f.dir, sidecar)).toBe(before);
      expect(f.manifest().files[managed]?.baseline.version).toBe(A);
      if (collision === "hand merge") expect(read(f.dir, managed)).toBe("hand-merged project version\n");
      if (collision === "different release") {
        renameSync(join(f.dir, sidecar), join(f.dir, "old-candidate"));
        f.command(["upgrade"], 1, "incomplete");
        expect(read(f.dir, sidecar)).toBe(template(C, managed));
        expect(f.manifest().files[managed]?.pending?.version).toBe(C);
      }
    });
  }

  it("@req REQ-INSTALL-007 chooses the highest stable release, then reports a no-op", () => {
    const f = fixture();
    f.init(5);
    offer(A, "2.0.0-rc.1");
    expect(f.command(["upgrade"]).entries).toEqual([]);
    offer(A,C,B,"2.0.0-rc.1");
    f.command(["upgrade"]);
    expect(f.manifest().factoryVersion).toBe(C);
    expect(read(f.dir, managed)).toBe(template(C, managed));
    expect(f.command(["upgrade"]).entries).toEqual([]);
  });
  for (const problem of ["missing", "bad JSON", "unsupported schema"]) {
    it(`@req REQ-INSTALL-007 reports a ${problem} manifest before writing`, () => {
      const f = fixture();
      checked(f.local("npm", ["install", "--no-save", name + "@" + A]));
      if (problem !== "missing") put(f.dir, manifestPath, problem === "bad JSON" ? "{" : '{"schemaVersion":999}');
      const snapshot = () => [git(f.dir, "status", "--porcelain"), existsSync(join(f.dir, manifestPath)) && read(f.dir, manifestPath)];
      const before = snapshot();
      const r = f.command(["upgrade"], 2, "error");
      expect(JSON.stringify(r.entries)).toMatch(/manifest\.json|schemaVersion/);
      expect(snapshot()).toEqual(before);
    });
  }
  for (const problem of ["401", "unreachable"]) {
    it(`@req REQ-INSTALL-007 a registry ${problem} error preserves the consumer`, () => {
      const f = fixture();
      f.init(5);
      commit(f.dir, "installation");
      if (problem === "401") unauthorized();
      else put(f.tools, "npmrc", "@krackenberg:registry=http://127.0.0.1:1/\n");
      const r = f.command(["upgrade"], 1, "error");
      expect(JSON.stringify(r.entries)).toMatch(problem === "401" ? /401|unauthorized/i : /connect|unreachable|refused/i);
      expect(git(f.dir, "status", "--porcelain")).toBe("");
    });
  }

  for (const path of [untouched, sidecar, "package-lock.json", manifestPath]) {
    for (const when of ["before", "after"]) {
      it(`@req REQ-INSTALL-010 converges after interruption ${when} replacing ${path}`, () => {
        const f = fixture();
        f.init(5);
        const pending = path === sidecar;
        if (pending) put(f.dir, managed, custom);
        const backup = join(caseDir(), "consumer");
        cpSync(f.dir, backup, { recursive: true, verbatimSymlinks: true });
        offer(A,B);
        const code = pending ? 1 : 0;
        const status = pending ? "incomplete" : "ok";
        f.command(["upgrade"], code, status);
        const snapshot = () => [f.manifest(), read(f.dir, managed), read(f.dir, untouched),
          read(f.dir, "package.json"), read(f.dir, "package-lock.json"), read(f.dir, join("node_modules", name, "package.json")),
          existsSync(join(f.dir, sidecar)) && read(f.dir, sidecar)];
        const reference = snapshot();
        rmSync(f.dir, { recursive: true });
        cpSync(backup, f.dir, { recursive: true, verbatimSymlinks: true });
        const mark = join(f.tools, "interrupt");
        const interrupted = f.cli(["upgrade"], { NODE_OPTIONS: "--require " + JSON.stringify(join(assets,"interrupt.cjs")),
          FACTORY_FIXTURE_WHEN: when, FACTORY_FIXTURE_DEST: join(f.dir,path), FACTORY_FIXTURE_MARK: mark });
        expect(interrupted.code).not.toBe(0);
        expect(readFileSync(mark, "utf8")).toBe(when);
        offer(A,B,C);
        f.command(["upgrade"], code, status);
        expect(snapshot()).toEqual(reference);
        expect(f.manifest().factoryVersion).toBe(B);
        expect(existsSync(join(f.dir, ".factory/upgrade.tmp"))).toBe(false);
      });
    }
  }
  it("@req REQ-INSTALL-010 preserves an intervening edit when resuming a pinned release", () => {
    const f = fixture();
    f.init(5);
    offer(A,B);
    f.cli(["upgrade"], { NODE_OPTIONS: "--require " + JSON.stringify(join(assets,"interrupt.cjs")),
      FACTORY_FIXTURE_WHEN: "after", FACTORY_FIXTURE_DEST: join(f.dir, untouched), FACTORY_FIXTURE_MARK: join(f.tools,"hit") });
    expect(read(f.tools,"hit")).toBe("after");
    put(f.dir, untouched, custom);
    offer(A,B,C);
    const r = f.command(["upgrade"], 1, "incomplete");
    expect(r.entries.some(e => e.path === untouched)).toBe(true);
    expect(read(f.dir, untouched)).toBe(custom);
    expect(f.manifest().files[untouched]?.baseline.version).toBe(A);
    expect(f.manifest().factoryVersion).not.toBe(C);
    expect(f.command(["upgrade"], 1, "incomplete").entries).toContainEqual(expect.objectContaining({ path: untouched, action: "conflict" }));
    expect(read(f.dir, untouched)).toBe(custom);
    put(f.dir, untouched, template(B, untouched));
    f.command(["upgrade"]);
    expect(f.manifest().factoryVersion).toBe(B);
    f.command(["upgrade"]);
    expect(f.manifest().factoryVersion).toBe(C);
  });
});
