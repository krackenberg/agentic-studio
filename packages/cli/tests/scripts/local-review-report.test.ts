import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { findingsJsonSchema } from "@krackenberg/factory-core";
import { describe, expect, it } from "vitest";
import { checkReport } from "../../tools/local-review/report.mjs";

// The shape Reviewer.swift encodes: every key present, keys sorted, confidence fixed at 0.5.
const swiftFinding = {
  confidence: 0.5, description: "loop skips the last item", evidence: "for (i = 0; i < n - 1; i++)",
  file: "src/a.ts", line: 4, recommendation: "iterate to n", ruleId: "review-test-quality",
  severity: "medium", title: "loop skips the last item",
};

describe("local reviewer report check", () => {
  it("accepts the document the Swift reviewer encodes, and an empty one", () => {
    const text = JSON.stringify({ findings: [swiftFinding] });
    expect(checkReport("review-test-quality", text)).toBe(text);
    expect(checkReport("review-security", '{"findings":[]}')).toBe('{"findings":[]}');
  });

  it("rejects output the gate would reject, so it is retried and never saved", () => {
    expect(() => checkReport("r", "VERDICT: PASS")).toThrow(SyntaxError);
    expect(() => checkReport("r", "{}")).toThrow(/findings must be an array/);
    expect(() => checkReport("r", JSON.stringify({ findings: Array(21).fill(swiftFinding) }))).toThrow(/more than 20/);
    expect(() => checkReport("r", JSON.stringify({ findings: [{ ...swiftFinding, severity: "HIGH" }] }))).toThrow(/invalid severity/);
  });

  it("lint: the Swift encoder source declares exactly the shared schema's fields (does not run Swift)", () => {
    const swift = readFileSync(resolve("tools/local-review/Reviewer.swift"), "utf8");
    const struct = /struct CoreFinding: Encodable, Equatable \{([\s\S]*?)\n\}/.exec(swift)?.[1] ?? "";
    const fields = [...struct.matchAll(/let ([^:]+):/g)].flatMap((m) => (m[1] ?? "").split(",").map((f) => f.trim()));
    expect(fields.sort()).toEqual(Object.keys((findingsJsonSchema as { properties: { findings: { items: { properties: object } } } }).properties.findings.items.properties).sort());
    expect(swift).toContain("findings.count <= 20");
  });
});
