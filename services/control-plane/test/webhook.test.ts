import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { verifyWebhookSignature } from "../src/webhook.ts";

test("verifies GitHub HMAC signatures and rejects tampering", () => {
  const body = Buffer.from('{"action":"opened"}');
  const signature = `sha256=${createHmac("sha256", "secret").update(body).digest("hex")}`;
  assert.equal(verifyWebhookSignature(body, signature, "secret"), true);
  assert.equal(verifyWebhookSignature(Buffer.from("tampered"), signature, "secret"), false);
  assert.equal(verifyWebhookSignature(body, undefined, "secret"), false);
});
