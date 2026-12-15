# Architecture

## Layers
```
caller (future HTTP layer) -> service -> store interface -> adapter (in-memory today)
                                   \-> EmailService interface (outbound boundary)
```
- **Services** (`src/services/`) own business rules and return `Result<T, AppError>`.
- **Stores** are interfaces. `createMemoryStore()` is the only adapter, used in tests and for local runs.
- **Boundaries** that cause side effects (`EmailService`) are injected as dependencies, never imported directly.

## Tenant isolation
Rows are keyed with `tenantKey(tenantId, id)` from `src/lib/tenant-key.ts`, which JSON-encodes the pair so two different pairs can never share a key. Never join the two values with a separator. Every store method requires a `tenantId`. A service asking for another
tenant's invoice gets `NOT_FOUND`, the same answer as for an id that never existed. Do not return
`FORBIDDEN`; that would confirm the invoice exists.

## Error model
`AppErrorCode` is a closed union in `src/lib/result.ts`: `NOT_FOUND`, `INVALID_INPUT`, `INVALID_STATE`,
`SEND_FAILED`. Adding a code is an API change, so ask first.
