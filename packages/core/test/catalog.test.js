import test from "node:test";
import assert from "node:assert/strict";
import { matchesGlob, reviewerApplies, reviewerCatalog } from "../src/index.js";

test("glob matcher handles root and nested double-star paths", () => {
  assert.equal(matchesGlob("migrations/1.sql", "**/migrations/**"), true);
  assert.equal(matchesGlob("services/api/migrations/1.sql", "**/migrations/**"), true);
  assert.equal(matchesGlob("src/math.ts", "**/*.tf"), false);
});

test("domain reviewer runs only for a relevant diff", () => {
  const backup = reviewerCatalog.find((entry) => entry.id === "backup-correctness");
  const relevant = reviewerApplies(backup, [{ path: "ops/backup/restore.sh", status: "modified", additions: 1, deletions: 0, patch: "+verify snapshot" }]);
  const irrelevant = reviewerApplies(backup, [{ path: "ui/button.css", status: "modified", additions: 1, deletions: 0, patch: "+color:red" }]);
  assert.equal(relevant.applies, true);
  assert.equal(irrelevant.applies, false);
});
