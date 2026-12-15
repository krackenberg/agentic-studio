export interface EmailMessage {
  to: string;
  subject: string;
  body: string;
}

/** Outbound email boundary. Production adapters live outside this repo; tests use a fake. */
export interface EmailService {
  send(message: EmailMessage): Promise<void>;
}
