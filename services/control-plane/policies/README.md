# Repository policies

Create `policies/<owner>/<repository>.json` to override the conservative defaults in
`config/default-policy.json`. Arrays replace defaults, so copy the default
`alwaysRequireHuman` entries when adding repository-specific paths.

Suppressions must include `reviewerId`, `ruleId`, `reason`, `approvedBy`, and an
ISO-8601 `expiresAt` no more than 90 days after the policy change. Expired
suppressions are ignored. The service never writes policy or prompt files.
