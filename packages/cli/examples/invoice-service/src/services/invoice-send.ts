import type { EmailService } from "../lib/email";
import { err, ok, type AppError, type Result } from "../lib/result";
import { tenantKey } from "../lib/tenant-key";
import type { Invoice, InvoiceStore } from "./invoice-store";

export interface InvoiceSenderDeps {
  store: InvoiceStore;
  email: EmailService;
}

const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;

export function createInvoiceSender({ store, email }: InvoiceSenderDeps) {
  // Overlapping sends of the same invoice share one in-flight attempt (REQ-SEND-006).
  const inFlight = new Map<string, Promise<Result<Invoice, AppError>>>();

  async function deliver(tenantId: string, id: string): Promise<Result<Invoice, AppError>> {
    const invoice = store.findById(tenantId, id);
    if (!invoice) return err("NOT_FOUND", `invoice ${id} not found`);
    if (invoice.status === "sent") return ok(invoice);

    try {
      await email.send({
        to: invoice.customerEmail,
        subject: `Invoice ${invoice.id}`,
        body: `Amount due: ${dollars(invoice.amountCents)}`,
      });
    } catch {
      return err("SEND_FAILED", `could not deliver invoice ${id}`);
    }

    const sent: Invoice = { ...invoice, status: "sent" };
    store.update(sent);
    return ok(sent);
  }

  return {
    sendInvoice(tenantId: string, id: string): Promise<Result<Invoice, AppError>> {
      const key = tenantKey(tenantId, id);
      const existing = inFlight.get(key);
      if (existing) return existing;
      const attempt = deliver(tenantId, id).finally(() => inFlight.delete(key));
      inFlight.set(key, attempt);
      return attempt;
    },
  };
}
