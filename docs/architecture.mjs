// Generates docs/architecture.svg. Run: node docs/architecture.mjs
import { writeFileSync } from "node:fs";

const W = 1280, H = 910;
const C = {
  cli: { s: "#2563eb", bg: "#eff6ff" },
  cp: { s: "#7c3aed", bg: "#f5f3ff" },
  core: { s: "#b45309", bg: "#fffbeb" },
  gh: { s: "#374151", bg: "#f3f4f6" },
};
const esc = (t) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const out = [];
const box = (x, y, w, h, col, title, lines = [], dashed = false) => {
  out.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="8" fill="#fff" stroke="${col.s}" stroke-width="1.5"${dashed ? ' stroke-dasharray="6 4"' : ""}/>`);
  out.push(`<text x="${x + 12}" y="${y + 21}" class="t">${esc(title)}</text>`);
  lines.forEach((l, i) => out.push(`<text x="${x + 12}" y="${y + 39 + i * 15}" class="s">${esc(l)}</text>`));
};
const panel = (x, y, w, h, col, title, sub) => {
  out.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="12" fill="${col.bg}" stroke="${col.s}" stroke-width="1.5"/>`);
  out.push(`<text x="${x + 16}" y="${y + 26}" class="p" fill="${col.s}">${esc(title)}</text>`);
  if (sub) out.push(`<text x="${x + 16}" y="${y + 44}" class="s">${esc(sub)}</text>`);
};
const arrow = (d, col = "#4b5563", opts = {}) =>
  out.push(`<path d="${d}" fill="none" stroke="${col}" stroke-width="1.6"${opts.dash ? ' stroke-dasharray="5 4"' : ""} marker-end="url(#a${col.slice(1)})"/>`);
const label = (x, y, t, anchor = "start", fill = "#374151") =>
  out.push(`<text x="${x}" y="${y}" class="l" text-anchor="${anchor}" fill="${fill}">${esc(t)}</text>`);

// Title
out.push(`<text x="40" y="40" class="h">agentic-studio: architecture as built</text>`);
out.push(`<text x="40" y="60" class="s">Models produce findings; packages/core decides. Humans merge.</text>`);

// GitHub band
panel(40, 76, 1200, 84, C.gh, "GitHub", "");
[["Pull requests", "draft PRs from the dispatcher"], ["CI checks (Actions)", "cli.yml · core-and-control-plane.yml"], ["Branch protection", "final shipping control"], ["Human reviewer", "reviews and merges"]].forEach(([t, s], i) =>
  box(190 + i * 262, 88, 240, 60, C.gh, t, [s]));

// CLI panel
panel(40, 186, 590, 500, C.cli, "packages/cli: factory CLI, runs in your repo", "npm: @krackenberg/agentic-factory · levels 3–7");
const AX = 64, BX = 366, BW = 240;
box(AX, 246, BW, 56, C.cli, "Specs + tasks", ["specs/*/REQUIREMENTS.md · tasks/*.md"]);
box(BX, 246, BW, 56, C.cli, "trace + check", ["@req test citations · level checks"]);
box(AX, 322, BW, 56, C.cli, "Dispatcher  (level 7)", ["factory dispatch run · 1 worktree/task"]);
box(AX, 398, BW, 56, C.cli, "Coding agent worker", ["Claude CLI · limited to allowedPaths"]);
box(AX, 474, BW, 56, C.cli, "Gate  (level 6)", ["gate.steps.json · git hook · CI"]);
box(BX, 322, BW, 56, C.cli, "review-scope  (level 5)", ["picks reviewers by changed paths"]);
box(BX, 398, BW, 72, C.cli, "Read-only reviewers", ["Claude subagents · Codex · on-device", "→ .review/results/<name>.json"]);
box(BX, 490, BW, 72, C.cli, "review-gate", ["validate JSON · merge by fingerprint", "--rulings · exit 0 / 1 changes / 2 incomplete"]);
box(AX, 590, BW, 56, C.cli, "Draft PR", ["factory dispatch publish (gh)"]);

arrow(`M${AX + 120} 302 V322`);
arrow(`M${AX + 120} 378 V398`);
arrow(`M${AX + 120} 454 V474`);
arrow(`M${AX + 50} 474 V454`, "#dc2626"); label(AX + 8, 468, "red", "start", "#dc2626");
arrow(`M${AX + BW} 502 H${AX + BW + 14} V350 H${BX}`);
arrow(`M${BX + 120} 378 V398`);
arrow(`M${BX + 120} 470 V490`);
arrow(`M${BX + 60} 562 V618 H${AX + BW}`); label(BX + 66, 600, "approved");
arrow(`M${AX} 618 H52 V160`); label(58, 176, "opens PR");
arrow(`M${BX + 120} 246 V234 H${AX + 120} V246`, "#6b7280", { dash: true });

// Control plane panel
panel(650, 186, 590, 500, C.cp, "services/control-plane: PR-3PO GitHub App", "one Node process · OpenAI Responses API · npm start");
const CX = 674, DX = 976;
box(CX, 246, BW, 56, C.cp, "Webhook receiver", ["HMAC signature check"]);
box(CX, 322, BW, 56, C.cp, "Review coordinator", ["one review per PR · retries"]);
box(CX, 398, BW, 56, C.cp, "Wait for CI", ["checks · head SHA · commit authors"]);
box(CX, 474, BW, 56, C.cp, "Reviewer council", ["15 lenses in parallel · JSON findings"]);
box(CX, 550, BW, 72, C.cp, "Verdict", ["risk · change class + autonomy level", "agent · budget → approve · shadow merge"]);
box(DX, 246, BW, 56, C.cp, "Evidence store", ["SQLite · SHA-256 hash-chained audit"]);
box(DX, 322, BW, 56, C.cp, "Dashboard + API", ["reviews · metrics · shadow · /healthz"]);
box(DX, 398, BW, 56, C.cp, "Feedback + outcomes", ["reactions · merges · reverts · incidents"]);
box(DX, 474, BW, 72, C.cp, "Repo policy", ["default-policy.json + policies/<o>/<r>", "classes · agent ids · budgets · merge"]);
box(DX, 586, BW, 72, C.cp, "Publish to GitHub", ["comments · risk label · APPROVE", "pinned to commit_id · never merges"]);

arrow(`M640 160 V274 H${CX}`); label(646, 178, "webhooks");
arrow(`M${CX + 120} 302 V322`);
arrow(`M${CX + 120} 378 V398`);
arrow(`M${CX + 120} 454 V474`);
arrow(`M${CX + 120} 530 V550`);
arrow(`M${DX} 502 H${CX + BW + 44} V578 H${CX + BW}`);
arrow(`M${CX + BW} 596 H${CX + BW + 14} V622 H${DX}`);
arrow(`M${CX + BW} 560 H${CX + BW + 30} V274 H${DX}`);
arrow(`M${DX + 120} 302 V322`);
arrow(`M${DX + 120} 398 V378`);
arrow(`M${DX + BW} 622 H1230 V160`); label(1224, 176, "review", "end");

// Core band
panel(40, 712, 1200, 112, C.core, "packages/core: @krackenberg/factory-core", "plain ESM + JSDoc · no dependencies · no I/O · the one place a pass/fail decision is made");
[["finding.js", "schema · fingerprint"], ["policy.js", "layer · validate · digest"], ["verdict.js", "determineVerdict"], ["autonomy.js", "classes · levels · agents"], ["rulings.js", "judge a claim once"], ["catalog.js", "15 reviewer lenses"], ["glob.js", "path matching"]].forEach(([t, s], i) =>
  box(56 + i * 168, 762, 156, 52, C.core, t, [s]));
arrow(`M${BX + 120} 712 V562`, C.core.s, { dash: true }); label(BX + 128, 704, "bundled: finding · verdict · rulings", "start", C.core.s);
arrow(`M${CX + 120} 712 V622`, C.core.s, { dash: true }); label(CX + 128, 704, "workspace: all modules", "start", C.core.s);

// Legend + planned
const ly = 852;
out.push(`<line x1="40" y1="${ly}" x2="70" y2="${ly}" stroke="#4b5563" stroke-width="1.6" marker-end="url(#a4b5563)"/>`); label(78, ly + 4, "flow");
out.push(`<line x1="130" y1="${ly}" x2="160" y2="${ly}" stroke="#dc2626" stroke-width="1.6" marker-end="url(#adc2626)"/>`); label(168, ly + 4, "retry the worker");
out.push(`<line x1="300" y1="${ly}" x2="330" y2="${ly}" stroke="${C.core.s}" stroke-width="1.6" stroke-dasharray="5 4" marker-end="url(#a${C.core.s.slice(1)})"/>`); label(338, ly + 4, "imports core");
out.push(`<rect x="460" y="${ly - 16}" width="780" height="50" rx="8" fill="#fff" stroke="#6b7280" stroke-dasharray="6 4"/>`);
label(474, ly + 2, "Planned: observe mode · sandboxed worker-runner · agent publisher App ·");
label(474, ly + 20, "Postgres + job queue · learning loop that promotes change classes · same-model and spec-drift stops · A3 merge (shadow pilot)");

const markers = ["#4b5563", "#dc2626", "#6b7280", C.core.s].map((c) =>
  `<marker id="a${c.slice(1)}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" fill="${c}"/></marker>`).join("");

const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" font-family="-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif">
<title>agentic-studio architecture</title>
<defs>${markers}<style>
.h{font-size:22px;font-weight:700;fill:#111827}.p{font-size:15px;font-weight:700}.t{font-size:13.5px;font-weight:650;fill:#111827}.s{font-size:11.5px;fill:#4b5563}.l{font-size:11px;font-weight:600}
</style></defs>
<rect width="${W}" height="${H}" fill="#ffffff"/>
${out.join("\n")}
</svg>
`;
writeFileSync(new URL("./architecture.svg", import.meta.url), svg);
