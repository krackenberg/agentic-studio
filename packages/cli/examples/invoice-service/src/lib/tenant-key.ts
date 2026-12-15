/**
 * Collision-free key for a (tenantId, id) pair.
 * A JSON array encoding is injective: two different pairs never produce the same string,
 * whatever characters either value contains. Never build such a key by joining the two
 * values with a separator (see AGENTS.md rule 10).
 */
export const tenantKey = (tenantId: string, id: string): string => JSON.stringify([tenantId, id]);
