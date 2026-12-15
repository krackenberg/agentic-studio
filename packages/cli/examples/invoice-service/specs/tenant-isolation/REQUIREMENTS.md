# Tenant isolation — Requirements

Request: "Isolation fix first." Tenants must never see or affect each other's invoices, whatever characters appear in tenant ids or invoice ids.
Context: rows and in-flight sends are keyed by joining tenantId and id with ":", so different pairs can collide.
Provenance: the user said only "isolation fix first" and then approved a plan listing these requirements, so each is `[confirmed]`: derived by the analyst, confirmed by the user at plan approval. An independent critic reviewed the first draft and its findings are folded in.

## REQ-ISO-001 Lookups are tenant-exact   [confirmed]
`findById(tenantId, id)` returns a row only when it was stored under exactly that tenantId and exactly that id, for any characters in either value: separators such as `:`, `|` and `/`, the empty string, unicode, very long strings, and names that are special on plain objects such as `__proto__` and `constructor`.
Acceptance:
- Store (`acme`, `1:x`): `findById("acme:1", "x")` is undefined and `findById("acme", "1:x")` returns the row. The reverse direction holds too: store (`acme:1`, `x`) and `findById("acme", "1:x")` is undefined. The same holds with `|` and `/` as the joining character.
- Tenant `""` with id `a`, and tenant `a` with id `""`, each find only their own row.
- Ids `__proto__`, `constructor`, a unicode id and a 10,000-character id round-trip for their own tenant and are not found under another tenant.

## REQ-ISO-002 Writes never touch another tenant's row   [confirmed]
`insert` and `update` for one (tenantId, id) pair never overwrite, change or remove a row stored under a different pair. Inserting a pair that is already stored still replaces its row, as today.
Acceptance: inserting (`acme:1`, `x`) after (`acme`, `1:x`) leaves both retrievable with their own data; updating one leaves the other unchanged; re-inserting the same pair replaces that pair's row.

## REQ-ISO-003 Overlapping sends for different pairs are independent   [confirmed]
Overlapping sends for two different (tenantId, id) pairs each deliver to their own customer and return their own invoice, in any completion order. A failure of one does not affect the other, and the failed send can be retried.
Acceptance, using the colliding pairs from REQ-ISO-001:
- Both sends succeed: two emails, one to each customer, and each result carries its own tenantId.
- The first send's delivery finishes after the second's: both results are still correct.
- The first send's delivery fails: it returns `SEND_FAILED` and stays `draft`, the other succeeds and is `sent`, and a later retry of the first succeeds.

## REQ-ISO-004 Existing behavior is unchanged   [confirmed]
Source: `CLAUDE.md` and `AGENTS.md`, which fix the `Result` shape and require cross-tenant misses to be `NOT_FOUND`.
- A cross-tenant miss is indistinguishable from a genuinely missing id: for the same (tenantId, id) input, `getInvoice` and `sendInvoice` return identical results, code and message included, whether or not another tenant owns that id.
- The `Result` and `AppError` types do not change.
- Overlapping sends of the same pair still share one attempt (REQ-SEND-006).
Acceptance: a test compares the cross-tenant result with the genuinely-missing result for both operations; the existing REQ-SEND-001 to 006 tests pass and their files have no edited lines.

## Out of scope
- Validating or restricting the format of tenant ids and invoice ids
- Authentication and where tenant ids come from
- A persistence adapter (a database would enforce isolation with a tenant column in a composite key)
- `update` on a pair that was never inserted: today it creates the row. That behavior is unchanged here, and changing it is a separate decision
- Delivery to the correct customer in the non-colliding case (REQ-SEND-001)

## Open questions (blocking)
None.
