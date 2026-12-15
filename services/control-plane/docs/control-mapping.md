# Control mapping

This is implementation evidence, not a certification opinion. Control owners
should validate the mapping with their auditor and retain deployment-specific
evidence.

| Requirement | Implementation evidence |
|---|---|
| ISO 27001 A.8.32.3: security-sensitive changes require human review | Inherited `neverAutoApprovePaths`, repository `alwaysRequireHuman` paths, and inherited `alwaysRequireHumanContent` expressions are evaluated in `packages/core/src/verdict.js`; tests prove they prevent auto-approval. |
| SOC 2 CC8.1.2: separation of duties | GitHub author type is captured by `src/github/client.ts`; `denyBotAuthors` is a hard stop; the App has no merge permission. |
| SOC 2 CC8.1.3 / ISO 27001 A.8.32.2: attributable change evidence | `ReviewEvidence` includes SHA, actor, policy digest, checks, findings, verdict, approval, cost, and timing; audit events are hash chained. |
| ISO 42001 Annex A.9.3: human oversight | Medium/high/human-only cases require human review; overrides are versioned suppressions with approver, reason, and expiry; feedback never mutates behavior. |
| ISO 42001 Clause 9.1: monitoring and formal review | `/api/metrics`, incident/revert linkage, weekly digest, and `npm run quarterly` produce retained monitoring and sampling evidence. |

Recommended retained artifacts are the exact policy commit, prompt/catalog
commit, deployment version, quarterly JSON packet, approval evidence query,
incident links, suppression PRs, and documented control-owner sign-off.
