import { describe, expect, it } from "vitest";
import { put } from "./harness-helpers";
import { A, B, checked, entry, hash, offer, read, template, untouched } from "./install-helpers";
import { jvmFixture } from "./jvm-preset-helpers";

describe("JVM installs", { timeout: 360_000 }, () => {
  it.each([3, 4, 5, 6, 7])("@req REQ-JVM-001 initializes fresh Level %i", level => {
    const f = jvmFixture();
    f.command(["init", "--preset", "jvm", ...(level === 3 ? [] : ["--level", String(level)])]);
    expect(f.manifest()).toMatchObject({ preset: "jvm", level });
    expect(JSON.parse(read(f.dir, "factory.config.json")).preset).toBe("jvm");
    expect(JSON.parse(read(f.dir, ".factory/factory-config.schema.json")).properties.preset.enum).toContain("jvm");
    checked(f.cli(["check", "--level", String(level)]));
    if (level >= 4) checked(f.cli(["trace", "--strict"]));
    if (level === 7) {
      const dispatch = JSON.parse(read(f.dir, "dispatch.config.json"));
      expect(dispatch.worker.command).toContain(".claude/worker-settings.json");
      const worker = JSON.parse(read(f.dir, ".claude/worker-settings.json"));
      expect(worker.permissions.deny).toEqual(expect.arrayContaining(["Bash(git push*)", "Bash(gh *)", "Edit(./dispatch.config.json)"]));
    }
    if (level >= 6) {
      checked(f.local("git", ["add", "-A"]));
      checked(f.local("git", ["commit", "-qm", "first gated commit"]));
      expect(JSON.parse(read(f.dir, ".harness/log.jsonl").trim().split("\n").at(-1)!)).toMatchObject({ ok: true });
    }
  });

  it("@req REQ-JVM-006 retains edits through promotion, repeat init and upgrade", () => {
    const f = jvmFixture();
    f.command(["init", "--preset", "jvm"]);
    const settings = "settings.gradle.kts";
    const local = read(f.dir, settings) + "// Project setting\n";
    const prior = f.manifest().files[settings]!.baseline;
    put(f.dir, settings, local);
    expect(f.command(["init"]).entries).toEqual([]);
    f.command(["init", "--preset", "python"], 2, "error");
    f.command(["init", "--level", "5"]);
    expect(f.manifest()).toMatchObject({ level: 5, preset: "jvm" });
    expect(f.manifest().files[settings]?.baseline).toEqual(prior);
    expect(read(f.dir, settings)).toBe(local);
    const managed = "src/test/java/FactoryConfigTest.java";
    const installed = read(f.dir, managed);
    const before = f.manifest().files[managed]!.baseline;
    const edited = installed + "// Project customization\n";
    put(f.dir, managed, edited);
    offer(A, B);
    const report = f.command(["upgrade"], 1, "incomplete");
    entry(report, untouched, "updated");
    entry(report, managed, "pending");
    expect(read(f.dir, untouched)).toBe(template(B, untouched));
    expect(f.manifest().files[untouched]?.baseline).toEqual({ version: B, hash: hash(template(B, untouched)) });
    expect(f.manifest().files[managed]?.baseline).toEqual(before);
    expect(read(f.dir, managed)).toBe(edited);
    expect(read(f.dir, managed + ".factory-new")).toBe(installed + "\n// Release B\n");
    expect(f.manifest().preset).toBe("jvm");
  });

  it("@req REQ-JVM-006 leaves compatible build settings project owned across repeated adoption", () => {
    const f = jvmFixture();
    const path = "settings.gradle.kts", local = 'rootProject.name = "adopted"\n';
    put(f.dir, path, local);
    for (const args of [["--preset", "jvm", "--adopt"], ["--adopt"]]) {
      entry(f.command(["init", ...args]), path, "skipped");
      expect(read(f.dir, path)).toBe(local);
      expect(f.manifest().files[path]).toBeUndefined();
      checked(f.cli(["check", "--level", "3"]));
    }
  });
});
