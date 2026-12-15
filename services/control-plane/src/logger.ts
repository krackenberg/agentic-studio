export function log(level: "info" | "warn" | "error", message: string, fields: Record<string, unknown> = {}): void {
  const record = { timestamp: new Date().toISOString(), level, message, ...fields };
  const output = JSON.stringify(record);
  if (level === "error") console.error(output);
  else if (level === "warn") console.warn(output);
  else console.log(output);
}
