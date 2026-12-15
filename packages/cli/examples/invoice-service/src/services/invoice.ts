import { err, ok, type AppError, type Result } from "../lib/result";
import type { Invoice, InvoiceStore } from "./invoice-store";

export interface InvoiceServiceDeps {
  store: InvoiceStore;
  newId: () => string;
}

export function createInvoiceService({ store, newId }: InvoiceServiceDeps) {
  return {
    createInvoice(
      tenantId: string,
      customerEmail: string,
      amountCents: number,
    ): Result<Invoice, AppError> {
      if (!Number.isInteger(amountCents) || amountCents <= 0) {
        return err("INVALID_INPUT", "amountCents must be a positive integer");
      }
      if (!customerEmail.includes("@")) {
        return err("INVALID_INPUT", "customerEmail must be an email address");
      }
      const invoice: Invoice = {
        id: newId(),
        tenantId,
        customerEmail,
        amountCents,
        status: "draft",
      };
      store.insert(invoice);
      return ok(invoice);
    },

    getInvoice(tenantId: string, id: string): Result<Invoice, AppError> {
      const invoice = store.findById(tenantId, id);
      // Cross-tenant access looks identical to "does not exist" so existence never leaks.
      return invoice ? ok(invoice) : err("NOT_FOUND", `invoice ${id} not found`);
    },
  };
}
