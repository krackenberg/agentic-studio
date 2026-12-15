import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { A, B, fixture, offer, read } from "./install-helpers";
import { put } from "./harness-helpers";

const settingsPath = ".claude/settings.json";
const begin = "<!-- factory:begin -->";
const end = "<!-- factory:end -->";
interface Settings {
  permissions: { allow: string[]; deny: string[] };
  hooks: Record<string, Array<{ matcher?: string; hooks: Array<{ type: string; command: string; timeout?: number }> }>>;
}
function defaults(): Settings {
  const fresh = fixture();
  fresh.init(6);
  return JSON.parse(read(fresh.dir, settingsPath));
}

describe("ownership in adopted instructions and settings", { timeout: 180_000 }, () => {
  it("@req REQ-INSTALL-008 preserves instructions, existing permissions and hook order across adopt twice and upgrade", () => {
    const standard = defaults();
    const permission = standard.permissions.deny[0]!;
    const f = fixture();
    const customHooks = ["first", "second"].map(id => ({ matcher: "Bash", hooks: [{ type: "command", command: "echo " + id }] }));
    put(f.dir, "AGENTS.md", "Project instructions\n");
    put(f.dir, settingsPath, JSON.stringify({ permissions: { deny: [permission] }, hooks: { PreToolUse: customHooks } }));
    f.command(["init", "--adopt", "--level", "6"]);
    const owned = f.manifest().files[settingsPath]?.owned;
    const block = read(f.dir, "AGENTS.md");
    put(f.dir, "AGENTS.md", "A newer project instruction\n" + block);
    f.command(["init", "--adopt", "--level", "6"]);
    offer(A,B);
    f.command(["upgrade"]);
    const text = read(f.dir, "AGENTS.md");
    expect(text.split(begin)).toHaveLength(2);
    expect(text.split(end)).toHaveLength(2);
    expect(text).toContain("A newer project instruction\n");
    expect(text).toContain("Project instructions\n");
    const after: Settings = JSON.parse(read(f.dir, settingsPath));
    expect(after.permissions.deny.filter(rule => rule === permission)).toHaveLength(1);
    expect(owned).toBeDefined();
    expect(Object.keys(owned!).some(key => key.includes(permission))).toBe(false);
    const hooks = after.hooks.PreToolUse!.flatMap(group => group.hooks.map(hook => hook.command));
    expect(hooks.filter(cmd => cmd === "echo first" || cmd === "echo second")).toEqual(["echo first","echo second"]);
    for (const cmd of standard.hooks.PreToolUse!.flatMap(group => group.hooks.map(h => h.command))) {
      expect(hooks.filter(command => command === cmd)).toHaveLength(1);
    }
    expect(existsSync(join(f.dir, settingsPath + ".factory-new"))).toBe(false);
  });

  it("@req REQ-INSTALL-003 adopts twice and preserves project settings, instructions and an active hook", () => {
    const f = fixture();
    const standard = defaults();
    const rule = standard.permissions.deny[0]!;
    const commands = ["echo first", "echo second"];
    const instructions = "Local project rules\n";
    const hook = "#!/bin/sh\necho project-check\n";
    put(f.dir, ".git/hooks/pre-commit", hook, 0o755);
    put(f.dir, "AGENTS.md", instructions);
    put(f.dir, ".github/workflows/project.yml", "name: project\n");
    put(f.dir, settingsPath, JSON.stringify({ theme: "dark", permissions: { deny: [rule], defaultMode: "default" },
      hooks: { PreToolUse: commands.map(command => ({ matcher: "Bash", hooks: [{ type: "command", command }] })) } }));
    let first;
    for (let attempt = 0; attempt < 2; attempt++) {
      const r = f.command(["init", "--adopt", "--level", "6"], 1, "incomplete");
      expect(r.entries).toContainEqual(expect.objectContaining({ path: "core.hooksPath", action: "conflict" }));
      expect(read(f.dir, ".git/hooks/pre-commit")).toBe(hook);
      expect(f.local("git", ["config", "--get", "core.hooksPath"]).code).toBe(1);
      expect(read(f.dir, ".github/workflows/project.yml")).toBe("name: project\n");
      const text = read(f.dir, "AGENTS.md");
      expect(text.startsWith(instructions)).toBe(true);
      expect(text.split(begin)).toHaveLength(2);
      const settings = JSON.parse(read(f.dir, settingsPath)) as Settings;
      expect(settings).toMatchObject({ theme: "dark", permissions: { defaultMode: "default" } });
      expect(settings.permissions.deny.filter(value => value === rule)).toEqual([rule]);
      expect(f.manifest().files[settingsPath]!.owned).not.toHaveProperty(JSON.stringify(["permissions", "deny", rule]));
      const hooks = settings.hooks.PreToolUse!.flatMap(group => group.hooks.map(h => h.command));
      expect(hooks).toEqual([...commands, ...standard.hooks.PreToolUse!.flatMap(group => group.hooks.map(h => h.command))]);
      const snapshot = [text, read(f.dir, settingsPath), read(f.dir, ".factory/manifest.json")];
      if (first) expect(snapshot).toEqual(first);
      first = snapshot;
    }
  });

  it("@req REQ-INSTALL-008 rechecks an incompatible permission until the user resolves it", () => {
    const f = fixture();
    const rule = defaults().permissions.deny[0]!;
    const local = JSON.stringify({ permissions: { allow: [rule] } });
    put(f.dir, settingsPath, local);
    for (const args of [["init", "--level", "6", "--adopt"], ["init"]]) {
      const report = f.command(args, 1, "incomplete");
      expect(report.entries).toContainEqual(expect.objectContaining({
        path: settingsPath, action: "conflict", key: rule, existing: "allow", required: "deny",
      }));
      expect(read(f.dir, settingsPath)).toBe(local);
      expect(f.manifest().files[settingsPath]).toBeUndefined();
    }
    put(f.dir, settingsPath, "{}");
    expect(f.command(["init", "--adopt"]).level).toBe(6);
    expect(f.command(["init", "--adopt"]).entries).toEqual([]);
  });

  for (const path of ["AGENTS.md", settingsPath]) {
    it(`@req REQ-INSTALL-008 preserves an edited managed section and builds a candidate for ${path}`, () => {
      const f = fixture();
      f.init(6);
      let local: string;
      let required: string;
      if (path === "AGENTS.md") {
        required = begin;
        local = "Project context\n" + read(f.dir,path).replace(begin, begin + "\nLocally edited managed instructions");
      } else {
        const settings: Settings = JSON.parse(read(f.dir,path));
        required = settings.permissions.deny.shift()!;
        settings.permissions.deny.push("Read(./project-private/**)");
        local = JSON.stringify(settings);
      }
      put(f.dir,path,local);
      offer(A,B);
      f.command(["upgrade"], 1, "incomplete");
      expect(read(f.dir,path)).toBe(local);
      const candidate = read(f.dir,path + ".factory-new");
      expect(candidate).toContain(required);
      if (path === "AGENTS.md") {
        expect(candidate).toContain("Project context\n");
        expect(candidate).not.toContain("Locally edited managed instructions");
      } else {
        expect(JSON.parse(candidate).permissions.deny).toContain("Read(./project-private/**)");
      }
    });
  }
  it("@req REQ-INSTALL-008 reports an incompatible project permission on adoption and upgrade", () => {
    const required = defaults().permissions.deny[0]!;
    const f = fixture();
    const local = JSON.stringify({ permissions: { allow: [required] }, theme: "dark" }, null, 2) + "\n";
    put(f.dir, settingsPath, local);
    for (const args of [["init", "--adopt", "--level", "6"], ["upgrade"], ["upgrade"]]) {
      if (args[0] === "upgrade") offer(A,B);
      const r = f.command(args, 1, "incomplete");
      expect(r.entries).toContainEqual(expect.objectContaining({ path: settingsPath, action: "conflict",
        key: required, existing: "allow", required: "deny" }));
      expect(read(f.dir, settingsPath)).toBe(local);
      expect(f.manifest().files[settingsPath]).toBeUndefined();
      expect(existsSync(join(f.dir, settingsPath + ".factory-new"))).toBe(false);
      expect(r.level).toBe(6);
    }
    put(f.dir, settingsPath, JSON.stringify({ permissions: { deny: [required] }, theme: "dark" }));
    f.command(["upgrade"]);
    expect(JSON.parse(read(f.dir, settingsPath))).toMatchObject({ theme: "dark", permissions: { deny: expect.arrayContaining([required]) } });
    const settingsRecord = f.manifest().files[settingsPath]!;
    expect(settingsRecord.baseline.version).toBe(B);
    expect(Object.keys(settingsRecord.owned!)).not.toContain(JSON.stringify(["permissions", "deny", required]));
    expect(f.command(["upgrade"]).entries).toEqual([]);
  });
});
