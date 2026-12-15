import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { layerPolicy, policyDigest, validatePolicy } from "@krackenberg/factory-core";
import type { ReviewPolicy } from "./domain.ts";

export { validatePolicy };

// Reads the default and per-repository policy files; layering, the safety floor, validation and the digest come from the core.
export class PolicyResolver {
  defaultPath: string;
  policyDirectory: string;

  constructor(defaultPath = "config/default-policy.json", policyDirectory = process.env.POLICY_DIRECTORY ?? "policies") {
    this.defaultPath = resolve(defaultPath);
    this.policyDirectory = resolve(policyDirectory);
  }

  async resolve(owner: string, repo: string): Promise<{ policy: ReviewPolicy; digest: string; source: string }> {
    const base = JSON.parse(await readFile(this.defaultPath, "utf8")) as Record<string, unknown>;
    const repoPath = resolve(this.policyDirectory, owner, `${repo}.json`);
    let source = this.defaultPath;
    let override: Record<string, unknown> | undefined;
    try {
      override = JSON.parse(await readFile(repoPath, "utf8")) as Record<string, unknown>;
      source = repoPath;
    } catch (error) {
      if ((error as { code?: string }).code !== "ENOENT") throw error;
    }
    const policy = layerPolicy(base, override);
    validatePolicy(policy);
    return { policy, digest: policyDigest(policy), source };
  }
}
