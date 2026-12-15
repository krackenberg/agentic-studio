// The worker's result file contract (docs/background-agents.md).
const KEYS = ["STATUS", "SUMMARY", "QUESTION", "REASON"];
const STATUSES = ["done", "needs-input", "blocked", "failed"];
const REQUIRED = { done: "SUMMARY", failed: "SUMMARY", "needs-input": "QUESTION", blocked: "REASON" };

/** @returns {{ status: string, text: string } | { error: string }} where text is the field the status requires. */
export function parseResult(raw, policy) {
  if (typeof raw !== "string") return { error: "no result file (.agent/result.md)" };
  const fields = {};
  const statuses = [];
  let current = null;
  const labels = [];
  for (const line of raw.split(/\r?\n/)) {
    if (policy && line.startsWith("QUESTION_CLASS:")) {
      labels.push(line.slice("QUESTION_CLASS:".length).trim());
      current = null;
      continue;
    }
    const m = /^(STATUS|SUMMARY|QUESTION|REASON):[ \t]*(.*)$/.exec(line);
    if (m && KEYS.includes(m[1])) {
      current = m[1];
      if (current === "STATUS") statuses.push((m[2] ?? "").trim());
      else fields[current] = m[2] ?? "";
    } else if (current && current !== "STATUS") {
      fields[current] += `\n${line}`;
    }
  }
  if (statuses.length === 0) return { error: "result file has no STATUS line" };
  if (new Set(statuses).size > 1) return { error: `result file has conflicting STATUS lines (${statuses.join(", ")})` };
  const status = statuses[0];
  if (!STATUSES.includes(status)) return { error: `unknown STATUS "${status}" (expected ${STATUSES.join(", ")})` };
  const key = REQUIRED[status];
  const text = (fields[key] ?? "").trim();
  if (text === "") return { error: `STATUS ${status} needs a non-empty ${key}` };
  if (policy && status === "needs-input") {
    const questionClass = labels.join(", ") || "unspecified";
    const routing = labels.length === 1 && policy.settleQuestions?.includes(questionClass) ? "eligible" : "escalate";
    return { status, text, questionClass, routing };
  }
  return { status, text };
}
