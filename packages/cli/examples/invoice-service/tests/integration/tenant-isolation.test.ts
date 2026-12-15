import { describe, expect, it } from "vitest";
import type { EmailMessage, EmailService } from "../../src/lib/email";
import { createInvoiceService } from "../../src/services/invoice";
import { createInvoiceSender } from "../../src/services/invoice-send";
import { createMemoryStore, type Invoice } from "../../src/services/invoice-store";

const invoice = (tenantId: string, id: string): Invoice => ({
  id,
  tenantId,
  customerEmail: `${tenantId}-${id}@example.com`,
  amountCents: 1250,
  status: "draft",
});

/** Pairs that join to the same string under a naive "tenant<sep>id" scheme. */
const pair = (sep: string) => ({
  a: invoice("acme", `1${sep}x`),
  b: invoice(`acme${sep}1`, "x"),
});

/** A fake email service whose delivery can be held, released or failed per recipient. */
function controllableEmail() {
  const sent: EmailMessage[] = [];
  const holds = new Set<string>();
  const failFor = new Set<string>();
  const gates = new Map<string, () => void>();
  const email: EmailService = {
    async send(message) {
      if (failFor.has(message.to)) throw new Error("smtp down");
      if (holds.has(message.to)) {
        await new Promise<void>((resolve) => gates.set(message.to, resolve));
      }
      sent.push(message);
    },
  };
  return { email, sent, holds, failFor, release: (to: string) => gates.get(to)?.() };
}

function setup() {
  const store = createMemoryStore();
  const mail = controllableEmail();
  return {
    store,
    ...mail,
    sender: createInvoiceSender({ store, email: mail.email }),
    invoices: createInvoiceService({ store, newId: () => "unused" }),
  };
}

describe("tenant isolation across services", () => {
  for (const sep of [":", "|", "/", ""]) {
    it(`@req REQ-ISO-003 overlapping sends for pairs that join to the same string are independent ("${sep}")`, async () => {
      const { store, sent, sender } = setup();
      const { a, b } = pair(sep);
      store.insert(a);
      store.insert(b);

      const [resA, resB] = await Promise.all([
        sender.sendInvoice(a.tenantId, a.id),
        sender.sendInvoice(b.tenantId, b.id),
      ]);

      expect(resA.ok && resA.value.tenantId).toBe(a.tenantId);
      expect(resB.ok && resB.value.tenantId).toBe(b.tenantId);
      expect(sent.map((m) => m.to).sort()).toEqual([a.customerEmail, b.customerEmail].sort());
    });

    it(
      `@req REQ-ISO-003 results stay correct when the first send finishes last ("${sep}")`,
      async () => {
        const { store, sent, holds, release, sender } = setup();
        const { a, b } = pair(sep);
        store.insert(a);
        store.insert(b);
        holds.add(a.customerEmail);

        const pendingA = sender.sendInvoice(a.tenantId, a.id);
        const pendingB = sender.sendInvoice(b.tenantId, b.id);
        const resB = await pendingB;
        expect(sent.map((m) => m.to)).toEqual([b.customerEmail]);

        release(a.customerEmail);
        const resA = await pendingA;

        expect(resA.ok && resA.value.tenantId).toBe(a.tenantId);
        expect(resB.ok && resB.value.tenantId).toBe(b.tenantId);
        expect(sent.map((m) => m.to).sort()).toEqual([a.customerEmail, b.customerEmail].sort());
      },
      1000,
    );

    it(`@req REQ-ISO-003 one failing send does not affect the other, and can be retried ("${sep}")`, async () => {
      const { store, sent, failFor, sender } = setup();
      const { a, b } = pair(sep);
      store.insert(a);
      store.insert(b);
      failFor.add(a.customerEmail);

      const [resA, resB] = await Promise.all([
        sender.sendInvoice(a.tenantId, a.id),
        sender.sendInvoice(b.tenantId, b.id),
      ]);

      expect(!resA.ok && resA.error.code).toBe("SEND_FAILED");
      expect(resB.ok && resB.value.tenantId).toBe(b.tenantId);
      expect(sent.map((m) => m.to)).toEqual([b.customerEmail]);
      expect(store.findById(a.tenantId, a.id)?.status).toBe("draft");
      expect(store.findById(b.tenantId, b.id)?.status).toBe("sent");

      failFor.delete(a.customerEmail);
      const retry = await sender.sendInvoice(a.tenantId, a.id);

      expect(retry.ok).toBe(true);
      expect(sent.map((m) => m.to).sort()).toEqual([a.customerEmail, b.customerEmail].sort());
    });
  }

  it("@req REQ-ISO-004 a cross-tenant miss is indistinguishable from a genuinely missing id", async () => {
    const owned = setup();
    owned.store.insert(invoice("t1", "inv_1"));
    const empty = setup();

    const crossGet = owned.invoices.getInvoice("t2", "inv_1");
    const missingGet = empty.invoices.getInvoice("t2", "inv_1");
    const crossSend = await owned.sender.sendInvoice("t2", "inv_1");
    const missingSend = await empty.sender.sendInvoice("t2", "inv_1");

    expect(crossGet).toEqual({ ok: false, error: { code: "NOT_FOUND", message: expect.any(String) } });
    expect(crossGet).toEqual(missingGet);
    expect(crossSend).toEqual(missingSend);
    expect(owned.sent).toHaveLength(0);
    expect(owned.store.findById("t1", "inv_1")?.status).toBe("draft");
  });
});
