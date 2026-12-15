// Path patterns: relative, "/"-separated, case-sensitive. "*" matches within one segment, "**" across segments.
export const segments = (p) => p.replace(/^\.\//, "").split("/").filter(Boolean);

const rx = (seg) => new RegExp(`^${seg.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*")}$`);
const literal = (seg) => seg.replace(/\*/g, "a");

export function matches(pattern, path) {
  const P = segments(pattern);
  const S = segments(path);
  const go = (i, j) => {
    if (i === P.length) return j === S.length;
    if (P[i] === "**") {
      for (let k = j; k <= S.length; k++) if (go(i + 1, k)) return true;
      return false;
    }
    if (j === S.length) return false;
    return rx(P[i]).test(S[j]) && go(i + 1, j + 1);
  };
  return go(0, 0);
}

/** True when a path is the protected entry or inside it (an entry is a path or a pattern). */
export const covers = (entry, path) => matches(entry, path) || matches(`${entry.replace(/\/$/, "")}/**`, path);

const compatible = (x, y) => x === y || rx(x).test(literal(y)) || rx(y).test(literal(x));

/** True when the two patterns could match the same path, compared segment by segment. */
export function overlap(a, b) {
  const A = segments(a);
  const B = segments(b);
  const go = (i, j) => {
    if (i >= A.length || j >= B.length) return true;
    if (A[i] === "**" || B[j] === "**") return true;
    return compatible(A[i], B[j]) && go(i + 1, j + 1);
  };
  return go(0, 0);
}
