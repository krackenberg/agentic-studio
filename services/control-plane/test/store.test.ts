import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { EvidenceStore } from "../src/store.ts";

test("hash-chained audit log detects mutation", () => {
  const directory = mkdtempSync(join(tmpdir(), "pr-3po-store-"));
  const store = new EvidenceStore(join(directory, "test.db"));
  store.appendAudit("one", "tester", "subject", { value: 1 }, "2026-08-12T00:00:00Z");
  store.appendAudit("two", "tester", "subject", { value: 2 }, "2026-08-12T00:01:00Z");
  assert.deepEqual(store.verifyAuditChain(), { valid: true, events: 2 });
  store.db.prepare("UPDATE audit_events SET details_json=? WHERE event_type=?").run('{"value":999}', "one");
  assert.equal(store.verifyAuditChain().valid, false);
  store.close();
  rmSync(directory, { recursive: true, force: true });
});
