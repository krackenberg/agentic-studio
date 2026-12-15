# Approved patterns

## Service factory with injected dependencies
```ts
export function createInvoiceService({ store, newId }: InvoiceServiceDeps) {
  return { createInvoice(...) { ... }, getInvoice(...) { ... } };
}
```
Dependencies (store, id generator, clock, email) are passed in. This keeps services testable without mocks.

## Returning errors
```ts
if (!Number.isInteger(amountCents) || amountCents <= 0) {
  return err("INVALID_INPUT", "amountCents must be a positive integer");
}
return ok(invoice);
```
Expected failures are values. Throwing is reserved for programmer errors.

## Cross-tenant lookups
Always call `store.findById(tenantId, id)` and map a miss to `NOT_FOUND`. See `docs/architecture.md`.

## Guard overlapping async work on the same entity
A service that reads state, awaits, then writes can run twice at once and act on stale state.
Share one in-flight promise per `tenantKey(tenantId, id)` and delete it in `finally`.
See `src/services/invoice-send.ts` (REQ-SEND-006).

## Async side effects
Anything that talks outside the process (email) is `async`, injected, and wrapped so a failure becomes
`err("SEND_FAILED", ...)` rather than a rejected promise escaping the service.
