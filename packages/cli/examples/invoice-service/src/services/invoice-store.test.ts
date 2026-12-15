import { describe, expect, it } from "vitest";
import { createMemoryStore, type Invoice } from "./invoice-store";

const invoice = (tenantId: string, id: string, amountCents = 100): Invoice => ({
  id,
  tenantId,
  customerEmail: `${tenantId}-${id}@example.com`,
  amountCents,
  status: "draft",
});

// Pairs that join to the same string under a naive "tenant<sep>id" scheme.
const COLLIDING = [":", "|", "/", ""].map((sep) => ({
  sep,
  a: { tenantId: "acme", id: `1${sep}x` },
  b: { tenantId: `acme${sep}1`, id: "x" },
}));

describe("memory store is tenant-exact", () => {
  for (const { sep, a, b } of COLLIDING) {
    it(`@req REQ-ISO-001 lookup distinguishes pairs that join to the same string with "${sep}", in both directions`, () => {
      const forward = createMemoryStore();
      forward.insert(invoice(a.tenantId, a.id));
      expect(forward.findById(b.tenantId, b.id)).toBeUndefined();
      expect(forward.findById(a.tenantId, a.id)?.id).toBe(a.id);

      const reverse = createMemoryStore();
      reverse.insert(invoice(b.tenantId, b.id));
      expect(reverse.findById(a.tenantId, a.id)).toBeUndefined();
      expect(reverse.findById(b.tenantId, b.id)?.id).toBe(b.id);
    });

    it(`@req REQ-ISO-002 inserting a colliding pair keeps both rows retrievable ("${sep}")`, () => {
      const store = createMemoryStore();
      store.insert(invoice(a.tenantId, a.id));
      store.insert(invoice(b.tenantId, b.id));

      expect(store.findById(a.tenantId, a.id)?.customerEmail).toBe(`${a.tenantId}-${a.id}@example.com`);
      expect(store.findById(b.tenantId, b.id)?.customerEmail).toBe(`${b.tenantId}-${b.id}@example.com`);
    });

    it(`@req REQ-ISO-002 updating one pair leaves the other untouched ("${sep}")`, () => {
      const store = createMemoryStore();
      store.insert(invoice(a.tenantId, a.id, 100));
      store.insert(invoice(b.tenantId, b.id, 200));

      store.update({ ...invoice(b.tenantId, b.id, 999), status: "sent" });

      expect(store.findById(a.tenantId, a.id)).toMatchObject({ amountCents: 100, status: "draft" });
      expect(store.findById(b.tenantId, b.id)).toMatchObject({ amountCents: 999, status: "sent" });
    });
  }

  it("@req REQ-ISO-001 distinguishes an empty tenant id from an empty invoice id", () => {
    const store = createMemoryStore();
    store.insert(invoice("", "a"));
    store.insert(invoice("a", ""));

    expect(store.findById("", "a")?.tenantId).toBe("");
    expect(store.findById("a", "")?.tenantId).toBe("a");
    expect(store.findById("", ":x")).toBeUndefined();
  });

  it("@req REQ-ISO-001 handles an empty tenant id next to a separator-led id", () => {
    const store = createMemoryStore();
    store.insert(invoice("", ":x"));

    expect(store.findById(":", "x")).toBeUndefined();
    expect(store.findById("", ":x")?.id).toBe(":x");
  });

  it("@req REQ-ISO-001 round-trips awkward ids for their own tenant only", () => {
    const awkward = ["__proto__", "constructor", "naïve-ünïcode-日本", "x".repeat(10_000)];
    const store = createMemoryStore();
    for (const id of awkward) store.insert(invoice("t1", id));

    for (const id of awkward) {
      expect(store.findById("t1", id)?.id).toBe(id);
      expect(store.findById("t2", id)).toBeUndefined();
    }
  });

  it("@req REQ-ISO-002 re-inserting the same pair replaces its row", () => {
    const store = createMemoryStore();
    store.insert(invoice("t1", "inv_1", 100));
    store.insert(invoice("t1", "inv_1", 500));

    expect(store.findById("t1", "inv_1")?.amountCents).toBe(500);
  });
});
