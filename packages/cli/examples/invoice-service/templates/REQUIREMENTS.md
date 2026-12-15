# <Feature name> — Requirements

Request: <the original ask, in the user's words>

<!-- Rules for this file
- State outcomes and constraints, never implementation steps.
- Each requirement is one observable behavior with an acceptance criterion a test can assert.
- Heading format is parsed by scripts/check-traceability.mjs:
    ## REQ-<FEATURE>-<NNN> <short title>   [stated|assumed|confirmed]
  stated    = the user said it
  assumed   = the analyst inferred it; must be confirmed or removed before delegation
  confirmed = the analyst inferred it and the user confirmed it
- Each requirement gets at least one test whose title contains "@req REQ-<FEATURE>-<NNN>".
- Aim for 12 requirements or fewer. If you need more, split the feature.
-->

## REQ-FEATURE-001 <short title>   [stated]
<Observable behavior in one or two sentences.>
Acceptance: <what a test asserts, concretely>

## Out of scope
- <things deliberately not covered>

## Open questions (blocking)
None.
