# Testing

## Layout
- Unit tests: `src/**/*.test.ts`, next to the code they cover.
- Integration tests: `tests/integration/*.test.ts`, using real in-memory stores and fake outbound adapters.

## Conventions
- Build the service through a small `makeService()` helper with a deterministic id generator.
- Assert on `Result` values, not thrown errors.
- Fakes for `EmailService` record the messages they receive so tests can assert exactly-once behavior.
- A test that only checks "it did not throw" is not a test. Assert the outcome.

## Requirement tags
Put `@req REQ-X-NNN` in the title of any test that proves a requirement from `specs/**/REQUIREMENTS.md`.
`npm run check:trace -- --strict` fails if a requirement has no test or a test cites an id that does not exist.
The `EmailService` fake in `tests/integration/invoice-send.test.ts` records messages and can be told to fail once.

## Tenant isolation
Every feature that reads or writes invoices needs a test where a second tenant cannot see or change the data.
