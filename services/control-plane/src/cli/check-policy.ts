import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { PolicyResolver } from "../policy.ts";

const root = process.env.POLICY_DIRECTORY ?? "policies";
let count = 0;
for (const owner of await readdir(root, { withFileTypes: true })) {
  if (!owner.isDirectory()) continue;
  for (const file of await readdir(join(root, owner.name))) {
    if (!file.endsWith(".json")) continue;
    const repo = file.slice(0, -5);
    const resolved = await new PolicyResolver().resolve(owner.name, repo);
    console.log(`${owner.name}/${repo}: policy v${resolved.policy.version} ${resolved.digest.slice(0, 12)}`);
    count += 1;
  }
}
console.log(`Validated ${count} repository policies`);
