#!/usr/bin/env node
// Store the PRs that a caller actually creates. Reads never synthesize a successful publication.
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const [group, action, ...args] = process.argv.slice(2);
const opt = (flag) => args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined;
const file = process.env.FACTORY_FIXTURE_PRS;
const prs = JSON.parse(fs.readFileSync(file, "utf8"));
const branch = () => execFileSync("git", ["branch", "--show-current"], { encoding: "utf8" }).trim();
if (group === "pr" && action === "create") {
  if (fs.existsSync(file + ".fail")) process.exit(1);
  const pr = { number: prs.length + 1, headRefName: opt("--head") ?? branch(), baseRefName: opt("--base") ?? "main",
    isDraft: args.includes("--draft"), state: "OPEN", url: "https://fixture.invalid/pull/" + (prs.length + 1) };
  prs.push(pr);
  fs.writeFileSync(file, JSON.stringify(prs));
  console.log(pr.url);
} else if (group === "pr" && ["list", "view"].includes(action)) {
  const head = opt("--head") ?? (action === "view" ? (args[0]?.startsWith("-") ? branch() : args[0] ?? branch()) : undefined);
  const found = prs.filter(p => !head || p.headRefName === head || String(p.number) === head);
  if (action === "view" && !found.length) process.exit(1);
  console.log(JSON.stringify(action === "list" ? found : found[0]));
} else {
  console.error("Unsupported fixture gh invocation", group, action, args);
  process.exit(2);
}
