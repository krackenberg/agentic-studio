import { tenantKey } from "../lib/tenant-key";

export type InvoiceStatus = "draft" | "sent";

export interface Invoice {
  id: string;
  tenantId: string;
  customerEmail: string;
  /** Money is always integer cents. */
  amountCents: number;
  status: InvoiceStatus;
}

/** Every read and write is scoped by tenantId. There is deliberately no unscoped lookup. */
export interface InvoiceStore {
  insert(invoice: Invoice): void;
  findById(tenantId: string, id: string): Invoice | undefined;
  update(invoice: Invoice): void;
}

export function createMemoryStore(): InvoiceStore {
  const rows = new Map<string, Invoice>();
  return {
    insert(invoice) {
      rows.set(tenantKey(invoice.tenantId, invoice.id), { ...invoice });
    },
    findById(tenantId, id) {
      const row = rows.get(tenantKey(tenantId, id));
      return row ? { ...row } : undefined;
    },
    update(invoice) {
      rows.set(tenantKey(invoice.tenantId, invoice.id), { ...invoice });
    },
  };
}
