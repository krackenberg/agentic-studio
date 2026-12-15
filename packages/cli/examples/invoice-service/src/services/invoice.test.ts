import { describe, expect, it } from "vitest";
import { createInvoiceService } from "./invoice";
import { createMemoryStore } from "./invoice-store";

function makeService() {
  let n = 0;
  return createInvoiceService({ store: createMemoryStore(), newId: () => `inv_${++n}` });
}

describe("invoice service", () => {
  it("creates a draft invoice and reads it back", () => {
    const svc = makeService();
    const created = svc.createInvoice("t1", "a@example.com", 1250);
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.value.status).toBe("draft");

    const fetched = svc.getInvoice("t1", created.value.id);
    expect(fetched).toEqual({ ok: true, value: created.value });
  });

  it("rejects non-integer or non-positive amounts", () => {
    const svc = makeService();
    for (const bad of [0, -5, 12.5, Number.NaN]) {
      const res = svc.createInvoice("t1", "a@example.com", bad);
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error.code).toBe("INVALID_INPUT");
    }
  });

  it("rejects an invalid customer email", () => {
    const res = makeService().createInvoice("t1", "not-an-email", 100);
    expect(res.ok).toBe(false);
  });

  it("does not reveal invoices across tenants", () => {
    const svc = makeService();
    const created = svc.createInvoice("t1", "a@example.com", 100);
    if (!created.ok) throw new Error("setup failed");

    const crossTenant = svc.getInvoice("t2", created.value.id);
    expect(crossTenant.ok).toBe(false);
    if (!crossTenant.ok) expect(crossTenant.error.code).toBe("NOT_FOUND");
  });
});
