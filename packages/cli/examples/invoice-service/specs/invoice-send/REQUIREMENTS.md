# Invoice send — Requirements

Request: "Let us email an invoice to the customer and mark it as sent."

## REQ-SEND-001 Sending delivers one email and marks the invoice sent   [stated]
Sending a draft invoice emails the customer once and sets the invoice status to `sent`.
Acceptance: exactly one message goes to `customerEmail`; a follow-up `getInvoice` shows `status: "sent"`.

## REQ-SEND-002 Sending is idempotent   [stated]
Sending an invoice that is already `sent` returns success with the invoice unchanged and sends no email.
Acceptance: after two sequential sends, the fake email service has received one message and both calls returned `ok`.

## REQ-SEND-003 Tenant isolation   [stated]
A tenant cannot send another tenant's invoice. The result is `NOT_FOUND` and no email is sent.
Acceptance: sending tenant t1's invoice as t2 returns `NOT_FOUND`, zero messages sent, invoice still `draft`.

## REQ-SEND-004 Failed delivery leaves the invoice a draft   [confirmed]
If the email service fails, the result is `SEND_FAILED` and the invoice stays `draft` so the send can be retried.
Acceptance: after a failed send the status is `draft`; a later send succeeds and sends one email.
Note: inferred by the analyst, confirmed by the user in the interview.

## REQ-SEND-005 Email content identifies the invoice and amount   [stated]
The subject contains the invoice id. The body shows the amount in dollars with two decimals.
Acceptance: for `inv_1` at 1250 cents the subject contains `inv_1` and the body contains `$12.50`.

## REQ-SEND-006 Concurrent sends deliver once   [confirmed]
Two sends of the same invoice that overlap in time deliver exactly one email, and both calls return `ok`.
Acceptance: `Promise.all` of two sends results in one message sent.
Note: raised by the analyst while specifying REQ-SEND-002; confirmed by the user.

## Out of scope
- Email template design and HTML bodies
- Automatic retry scheduling (callers retry; see REQ-SEND-004)
- Delivery receipts and bounce handling

## Open questions (blocking)
None.
