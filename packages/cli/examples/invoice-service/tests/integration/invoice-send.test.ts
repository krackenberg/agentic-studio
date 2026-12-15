import { describe, expect, it } from "vitest";
import type { EmailMessage, EmailService } from "../../src/lib/email";
import { createInvoiceService } from "../../src/services/invoice";
import { createInvoiceSender } from "../../src/services/invoice-send";
import { createMemoryStore } from "../../src/services/invoice-store";

function setup() {
  const store = createMemoryStore();
  const sent: EmailMessage[] = [];
  const fail = { next: false };
  const email: EmailService = {
    async send(message) {
      if (fail.next) {
        fail.next = false;
        throw new Error("smtp down");
      }
      sent.push(message);
    },
  };
  let n = 0;
  const invoices = createInvoiceService({ store, newId: () => `inv_${++n}` });
  const sender = createInvoiceSender({ store, email });
  const draft = (tenantId = "t1", cents = 1250) => {
    const res = invoices.createInvoice(tenantId, "cust@example.com", cents);
    if (!res.ok) throw new Error("setup failed");
    return res.value;
  };
  return { invoices, sender, sent, fail, draft };
}

describe("invoice send", () => {
  it("@req REQ-SEND-001 delivers one email and marks the invoice sent", async () => {
    const { invoices, sender, sent, draft } = setup();
    const inv = draft();

    const res = await sender.sendInvoice("t1", inv.id);

    expect(res.ok).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.to).toBe("cust@example.com");
    const after = invoices.getInvoice("t1", inv.id);
    expect(after.ok && after.value.status).toBe("sent");
  });

  it("@req REQ-SEND-002 is idempotent for an already sent invoice", async () => {
    const { sender, sent, draft } = setup();
    const inv = draft();

    const first = await sender.sendInvoice("t1", inv.id);
    const second = await sender.sendInvoice("t1", inv.id);

    expect(first.ok).toBe(true);
    expect(second).toEqual(first);
    expect(sent).toHaveLength(1);
  });

  it("@req REQ-SEND-003 refuses to send another tenant's invoice", async () => {
    const { invoices, sender, sent, draft } = setup();
    const inv = draft("t1");

    const res = await sender.sendInvoice("t2", inv.id);

    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe("NOT_FOUND");
    expect(sent).toHaveLength(0);
    const after = invoices.getInvoice("t1", inv.id);
    expect(after.ok && after.value.status).toBe("draft");
  });

  it("@req REQ-SEND-004 keeps the invoice a draft when delivery fails, and a retry works", async () => {
    const { invoices, sender, sent, fail, draft } = setup();
    const inv = draft();

    fail.next = true;
    const failed = await sender.sendInvoice("t1", inv.id);
    expect(failed.ok).toBe(false);
    if (!failed.ok) expect(failed.error.code).toBe("SEND_FAILED");
    const mid = invoices.getInvoice("t1", inv.id);
    expect(mid.ok && mid.value.status).toBe("draft");
    expect(sent).toHaveLength(0);

    const retry = await sender.sendInvoice("t1", inv.id);
    expect(retry.ok).toBe(true);
    expect(sent).toHaveLength(1);
  });

  it("@req REQ-SEND-005 puts the invoice id in the subject and dollars in the body", async () => {
    const { sender, sent, draft } = setup();
    const inv = draft("t1", 1250);

    await sender.sendInvoice("t1", inv.id);

    expect(sent[0]?.subject).toContain(inv.id);
    expect(sent[0]?.body).toContain("$12.50");
  });

  it("@req REQ-SEND-006 delivers once when sends overlap", async () => {
    const { sender, sent, draft } = setup();
    const inv = draft();

    const [a, b] = await Promise.all([
      sender.sendInvoice("t1", inv.id),
      sender.sendInvoice("t1", inv.id),
    ]);

    expect(a.ok).toBe(true);
    expect(b.ok).toBe(true);
    expect(sent).toHaveLength(1);
  });
});
