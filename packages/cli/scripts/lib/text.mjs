// Handling of untrusted text: stripping, redaction, caps and neutralising.
import { PUBLISH_TOKENS, stashedValue, workerEnvNames } from "./env.mjs";
const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b[\s\S]?/g;
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;
export const FIELD_CAP = 2000;
const MIN_SECRET = 8;

/** Values of the environment variables that must never be written out. */
export function secretValues(config, env = process.env) {
  const names = [...workerEnvNames(config), ...PUBLISH_TOKENS];
  return names.map((n) => env[n] ?? stashedValue(n)).filter((v) => typeof v === "string" && v.length >= MIN_SECRET);
}

export function redact(text, secrets) {
  let out = text;
  for (const s of secrets) out = out.split(s).join("[redacted]");
  return out;
}

/** Strips ANSI and control characters (keeping newline and tab), redacts secrets and caps the length. */
export function clean(text, secrets = [], cap = FIELD_CAP) {
  return redact(String(text ?? "").replace(ANSI, "").replace(CONTROL, ""), secrets).slice(0, cap);
}

/** Keeps @mentions, issue links and images in untrusted text from doing anything on GitHub. */
export function neutralise(text) {
  return text.replace(/@(?=\w)/g, "@\u200b").replace(/#(?=\d)/g, "#\u200b").replace(/!\[/g, "!\u200b[");
}

export function fence(text) {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((r) => r.length));
  const bar = "`".repeat(Math.max(3, longest + 1));
  return `${bar}\n${text}\n${bar}`;
}

const TAIL_LINES = 40;
const TAIL_CHARS = 4000;
export function tail(text) {
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines.slice(-TAIL_LINES).join("\n").slice(-TAIL_CHARS);
}
