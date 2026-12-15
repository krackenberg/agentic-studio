import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { checkedGit, project, task } from "./standing-orders-helpers";

it.each([
  ["draft status", { isDraft: false }],
  ["closed draft", { state: "CLOSED" }],
  ["head SHA", { headRefOid: "1".repeat(40) }],
  ["base SHA", { baseRefOid: "2".repeat(40) }],
  ["matching draft", {}],
] as const)("@req REQ-BG-007 verifies the created PR by URL for %s", (name, fields) => {
  const f = project("{}");
  const ready = f.run(["run", task]);
  expect(ready.code, ready.out).toBe(0);
  const r = f.run(["publish", task], { GH_REPO: "forge.example/team/fixture", FIXTURE_PR_FIELDS: JSON.stringify(fields) });
  const url = "https://forge.example/team/fixture/pull/1";
  expect(JSON.parse(readFileSync(join(f.fakes, "gh-views.jsonl"), "utf8"))).toEqual([
    "pr", "view", url, "--json", "state,isDraft,headRefOid,baseRefOid",
  ]);
  if (name === "matching draft") {
    expect(r.code, r.out).toBe(0);
    expect(f.ledger().at(-1)).toMatchObject({ outcome: "published", pr: url });
  } else {
    expect(r.code).not.toBe(0);
    expect(r.out).toContain(url);
    expect(f.outcome(task)).toBe("blocked");
    expect(f.run(["publish", task]).code).not.toBe(0);
  }
  expect(f.ghCalls()).toHaveLength(1);
}, 90_000);

it("@req REQ-BG-007 keeps a restored ready ledger from authorizing publication after draft verification fails", () => {
  const f = project("{}");
  const ready = f.run(["run", task]);
  expect(ready.code, ready.out).toBe(0);
  expect(f.outcome(task)).toBe("ready");
  const ledger = join(f.repo, ".harness/runs.jsonl");
  const snapshot = readFileSync(ledger);
  const receipt = join(f.repo, ".git/info/factory-reviewed/change.json.base");
  expect(existsSync(receipt)).toBe(true);

  const failed = f.run(["publish", task], { FIXTURE_PR_FIELDS: JSON.stringify({ isDraft: false }) });
  expect(failed.out).toContain("could not be verified");
  expect(f.outcome(task)).toBe("blocked");
  expect(existsSync(receipt)).toBe(false);

  writeFileSync(ledger, snapshot);
  const retry = f.run(["publish", task]);
  expect(retry.code).not.toBe(0);
  expect(retry.out).toContain("current run receipt missing");
  expect(f.ghCalls()).toHaveLength(1);
}, 90_000);

it.each(["policy", "policy-free", "interrupted cleanup"])(
  "@req REQ-BG-007 @req REQ-BG-011 revokes %s authorization before worktree removal", mode => {
    const f = mode === "policy" ? project() : project("{}");
    const run = f.run(["run", task]);
    expect(run.code, run.out).toBe(0);
    const tip = checkedGit(f, "rev-parse", "agent/change");
    const receipt = join(f.repo, ".git/info/factory-reviewed/change.json");
    expect(existsSync(mode === "policy" ? receipt : receipt + ".base")).toBe(true);
    const interrupted = mode === "interrupted cleanup";
    if (interrupted) checkedGit(f, "worktree", "lock", f.wt(task));
    const clean = f.run(["clean", task]);
    expect(clean.code === 0, clean.out).toBe(!interrupted);
    expect(existsSync(f.wt(task))).toBe(interrupted);
    for (const suffix of ["", ".base", ".generation"]) expect(existsSync(receipt + suffix)).toBe(false);
    if (!interrupted) checkedGit(f, "branch", "agent/change", tip);
    const retry = f.run(["publish", task]);
    expect(retry.code, retry.out).not.toBe(0);
    expect(f.ghCalls()).toHaveLength(0);
    expect(f.remoteRefs()).not.toContain("refs/heads/agent/change");
  }, 90_000);
