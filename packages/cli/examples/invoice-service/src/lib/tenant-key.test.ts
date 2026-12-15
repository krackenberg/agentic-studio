import { describe, expect, it } from "vitest";
import { tenantKey } from "./tenant-key";

/** Every string up to maxLen over the alphabet, including the empty string. */
function allStrings(alphabet: string[], maxLen: number): string[] {
  let layer = [""];
  const out = [""];
  for (let n = 1; n <= maxLen; n++) {
    layer = layer.flatMap((s) => alphabet.map((c) => s + c));
    out.push(...layer);
  }
  return out;
}

describe("tenantKey", () => {
  it("@req REQ-ISO-001 gives every (tenantId, id) pair of short strings its own key", () => {
    const strings = allStrings(["a", ":", "|"], 3); // 40 strings, 1600 pairs
    const keys = new Set<string>();
    for (const tenantId of strings) {
      for (const id of strings) keys.add(tenantKey(tenantId, id));
    }
    expect(keys.size).toBe(strings.length ** 2);
  });
});
