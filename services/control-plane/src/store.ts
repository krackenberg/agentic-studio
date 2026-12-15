import { createHash, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ReviewEvidence } from "./domain.ts";

export interface WeeklyDigest {
  since: string;
  findings: Array<{ reviewerId: string; ruleId: string; positive: number; negative: number; confused: number; total: number }>;
}

export type ShadowOutcome = "agreed" | "changed" | "rejected" | "reverted" | "open" | "unverified";

/** Each PR the system would have merged, judged by what people then did with it. */
export interface ShadowReport {
  since?: string;
  decisions: Array<{ repository: string; prNumber: number; runId: string; headSha: string; recordedAt: string; outcome: ShadowOutcome; mergedBy?: string; mergedHeadSha?: string }>;
  counts: Record<ShadowOutcome, number> & { wouldMerge: number };
  /** The plan's exit rule: at least 20 agreed and none changed, rejected or reverted. Post-merge CI is not tracked yet. */
  exit: { met: boolean; agreedNeeded: number; postMergeCiTracked: false };
}

export class EvidenceStore {
  db: DatabaseSync;

  constructor(path = process.env.DATABASE_PATH ?? "./data/pr-3po.db") {
    const fullPath = resolve(path);
    mkdirSync(dirname(fullPath), { recursive: true });
    this.db = new DatabaseSync(fullPath);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    this.migrate();
  }

  migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS review_runs (
        run_id TEXT PRIMARY KEY,
        repository TEXT NOT NULL,
        pr_number INTEGER NOT NULL,
        head_sha TEXT NOT NULL,
        author TEXT NOT NULL,
        author_type TEXT NOT NULL,
        started_at TEXT NOT NULL,
        completed_at TEXT NOT NULL,
        risk TEXT NOT NULL,
        decision TEXT NOT NULL,
        approved INTEGER NOT NULL,
        cost_usd REAL NOT NULL,
        time_to_first_review_ms INTEGER NOT NULL,
        evidence_json TEXT NOT NULL,
        UNIQUE(repository, pr_number, head_sha)
      );
      CREATE INDEX IF NOT EXISTS review_runs_completed ON review_runs(completed_at);
      CREATE TABLE IF NOT EXISTS audit_events (
        id TEXT PRIMARY KEY,
        occurred_at TEXT NOT NULL,
        event_type TEXT NOT NULL,
        actor TEXT NOT NULL,
        subject TEXT NOT NULL,
        details_json TEXT NOT NULL,
        previous_hash TEXT NOT NULL,
        event_hash TEXT NOT NULL UNIQUE
      );
      CREATE TABLE IF NOT EXISTS finding_comments (
        comment_id INTEGER PRIMARY KEY,
        run_id TEXT NOT NULL REFERENCES review_runs(run_id),
        reviewer_id TEXT NOT NULL,
        rule_id TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS feedback (
        id TEXT PRIMARY KEY,
        comment_id INTEGER NOT NULL,
        repository TEXT NOT NULL,
        pr_number INTEGER NOT NULL,
        reviewer_id TEXT NOT NULL,
        rule_id TEXT NOT NULL,
        reaction TEXT NOT NULL,
        actor TEXT NOT NULL,
        occurred_at TEXT NOT NULL,
        UNIQUE(comment_id, actor, reaction)
      );
      CREATE TABLE IF NOT EXISTS incidents (
        id TEXT PRIMARY KEY,
        external_id TEXT NOT NULL,
        source TEXT NOT NULL,
        url TEXT,
        declared_at TEXT NOT NULL,
        repository TEXT NOT NULL,
        pr_number INTEGER NOT NULL,
        review_run_id TEXT REFERENCES review_runs(run_id),
        ai_approved INTEGER NOT NULL,
        details_json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS pull_request_lifecycle (
        repository TEXT NOT NULL,
        pr_number INTEGER NOT NULL,
        merged_at TEXT,
        merge_actor TEXT,
        PRIMARY KEY(repository, pr_number)
      );
      CREATE TABLE IF NOT EXISTS reverts (
        repository TEXT NOT NULL,
        revert_pr_number INTEGER NOT NULL,
        target_pr_number INTEGER NOT NULL,
        merged_at TEXT NOT NULL,
        PRIMARY KEY(repository, revert_pr_number, target_pr_number)
      );
      CREATE TABLE IF NOT EXISTS historical_baselines (
        repository TEXT PRIMARY KEY,
        sample_size INTEGER NOT NULL,
        median_time_to_first_review_ms INTEGER,
        median_time_to_merge_ms INTEGER,
        revert_rate REAL,
        incident_rate REAL,
        imported_at TEXT NOT NULL
      );
    `);
    // Columns added for shadow mode; older databases get them here.
    const lifecycleColumns = new Set((this.db.prepare("PRAGMA table_info(pull_request_lifecycle)").all() as any[]).map((column) => String(column.name)));
    if (!lifecycleColumns.has("merged_head_sha")) this.db.exec("ALTER TABLE pull_request_lifecycle ADD COLUMN merged_head_sha TEXT");
    if (!lifecycleColumns.has("closed_at")) this.db.exec("ALTER TABLE pull_request_lifecycle ADD COLUMN closed_at TEXT");
  }

  saveEvidence(evidence: ReviewEvidence): void {
    this.db.prepare(`
      INSERT INTO review_runs(run_id, repository, pr_number, head_sha, author, author_type, started_at, completed_at,
        risk, decision, approved, cost_usd, time_to_first_review_ms, evidence_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(repository, pr_number, head_sha) DO UPDATE SET
        run_id=excluded.run_id, completed_at=excluded.completed_at, risk=excluded.risk, decision=excluded.decision,
        approved=excluded.approved, cost_usd=excluded.cost_usd, time_to_first_review_ms=excluded.time_to_first_review_ms,
        evidence_json=excluded.evidence_json
    `).run(
      evidence.runId, `${evidence.pullRequest.owner}/${evidence.pullRequest.repo}`, evidence.pullRequest.number,
      evidence.pullRequest.headSha, evidence.pullRequest.author, evidence.pullRequest.authorType, evidence.startedAt,
      evidence.completedAt, evidence.verdict.risk, evidence.verdict.decision, evidence.approval.submitted ? 1 : 0,
      evidence.costUsd, evidence.timeToFirstReviewMs, JSON.stringify(evidence),
    );
  }

  costSince(repository: string, since: string): number {
    const row = this.db.prepare("SELECT COALESCE(SUM(cost_usd), 0) cost FROM review_runs WHERE repository=? AND completed_at>=?").get(repository, since) as any;
    return Number(row.cost ?? 0);
  }

  registerFindingComment(commentId: number, runId: string, reviewerId: string, ruleId: string): void {
    this.db.prepare("INSERT OR REPLACE INTO finding_comments(comment_id, run_id, reviewer_id, rule_id) VALUES (?, ?, ?, ?)").run(commentId, runId, reviewerId, ruleId);
  }

  recordFeedback(input: { commentId: number; repository: string; prNumber: number; reaction: string; actor: string; occurredAt: string }): boolean {
    const finding = this.db.prepare("SELECT reviewer_id, rule_id FROM finding_comments WHERE comment_id = ?").get(input.commentId) as any;
    if (!finding) return false;
    const result = this.db.prepare(`INSERT OR IGNORE INTO feedback(id, comment_id, repository, pr_number, reviewer_id, rule_id, reaction, actor, occurred_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(randomUUID(), input.commentId, input.repository, input.prNumber, finding.reviewer_id, finding.rule_id, input.reaction, input.actor, input.occurredAt);
    // Polling sees the same reaction on every pass; only a newly stored reaction is audited.
    if (Number(result.changes) === 0) return false;
    this.appendAudit("finding.reaction", input.actor, `${input.repository}#${input.prNumber}`, { commentId: input.commentId, reviewerId: finding.reviewer_id, ruleId: finding.rule_id, reaction: input.reaction }, input.occurredAt);
    return true;
  }

  findingCommentsSince(since: string): Array<{ commentId: number; repository: string; prNumber: number }> {
    const rows = this.db.prepare(`SELECT f.comment_id, r.repository, r.pr_number FROM finding_comments f
      JOIN review_runs r ON r.run_id = f.run_id WHERE r.completed_at >= ? ORDER BY r.repository, f.comment_id`).all(since) as any[];
    return rows.map((row) => ({ commentId: Number(row.comment_id), repository: String(row.repository), prNumber: Number(row.pr_number) }));
  }

  linkIncident(input: { externalId: string; source: string; url?: string; declaredAt: string; repository: string; prNumber: number; details?: unknown }): { aiApproved: boolean; runId?: string } {
    const review = this.db.prepare("SELECT run_id, approved FROM review_runs WHERE repository=? AND pr_number=? ORDER BY completed_at DESC LIMIT 1").get(input.repository, input.prNumber) as any;
    const aiApproved = Boolean(review?.approved);
    this.db.prepare(`INSERT INTO incidents(id, external_id, source, url, declared_at, repository, pr_number, review_run_id, ai_approved, details_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(randomUUID(), input.externalId, input.source, input.url ?? null, input.declaredAt, input.repository, input.prNumber, review?.run_id ?? null, aiApproved ? 1 : 0, JSON.stringify(input.details ?? {}));
    this.appendAudit("incident.linked", input.source, `${input.repository}#${input.prNumber}`, { ...input, aiApproved, runId: review?.run_id });
    return { aiApproved, runId: review?.run_id };
  }

  markMerged(repository: string, prNumber: number, mergedAt: string, actor: string, headSha?: string): void {
    this.db.prepare(`INSERT INTO pull_request_lifecycle(repository, pr_number, merged_at, merge_actor, merged_head_sha) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(repository, pr_number) DO UPDATE SET merged_at=excluded.merged_at, merge_actor=excluded.merge_actor, merged_head_sha=excluded.merged_head_sha`).run(repository, prNumber, mergedAt, actor, headSha ?? null);
    this.appendAudit("pull_request.merged", actor, `${repository}#${prNumber}`, { mergedAt, headSha }, mergedAt);
  }

  /** A PR closed without merging. A later reopen and merge overwrites nothing here; markMerged wins in the shadow report. */
  markClosed(repository: string, prNumber: number, closedAt: string, actor: string): void {
    this.db.prepare(`INSERT INTO pull_request_lifecycle(repository, pr_number, closed_at) VALUES (?, ?, ?)
      ON CONFLICT(repository, pr_number) DO UPDATE SET closed_at=excluded.closed_at`).run(repository, prNumber, closedAt);
    this.appendAudit("pull_request.closed", actor, `${repository}#${prNumber}`, { closedAt }, closedAt);
  }

  /**
   * Shadow pilot results. For each PR, the first head SHA the system would have merged is compared with what happened:
   * agreed (a person merged that SHA), changed (merged after more commits), rejected (closed unmerged), reverted,
   * open, or unverified (merged before the head SHA was recorded).
   */
  shadowReport(options: { since?: string; repository?: string } = {}): ShadowReport {
    const clauses = ["json_extract(r.evidence_json, '$.shadowMerge.wouldMerge') = 1"];
    const parameters: string[] = [];
    if (options.since) { clauses.push("r.completed_at >= ?"); parameters.push(options.since); }
    if (options.repository) { clauses.push("r.repository = ?"); parameters.push(options.repository); }
    const rows = this.db.prepare(`SELECT r.repository, r.pr_number, r.run_id, r.head_sha, r.completed_at,
        json_extract(r.evidence_json, '$.shadowMerge.recordedAt') recorded_at,
        l.merged_at, l.merge_actor, l.merged_head_sha, l.closed_at,
        EXISTS(SELECT 1 FROM reverts v WHERE v.repository = r.repository AND v.target_pr_number = r.pr_number) reverted
      FROM review_runs r LEFT JOIN pull_request_lifecycle l ON l.repository = r.repository AND l.pr_number = r.pr_number
      WHERE ${clauses.join(" AND ")} ORDER BY r.completed_at`).all(...parameters) as any[];
    const seen = new Set<string>();
    const decisions: ShadowReport["decisions"] = [];
    for (const row of rows) {
      const key = `${row.repository}#${row.pr_number}`;
      if (seen.has(key)) continue;
      seen.add(key);
      let outcome: ShadowOutcome;
      if (row.merged_at) {
        if (Number(row.reverted)) outcome = "reverted";
        else if (!row.merged_head_sha) outcome = "unverified";
        else outcome = row.merged_head_sha === row.head_sha ? "agreed" : "changed";
      } else outcome = row.closed_at ? "rejected" : "open";
      decisions.push({
        repository: String(row.repository), prNumber: Number(row.pr_number), runId: String(row.run_id), headSha: String(row.head_sha),
        recordedAt: String(row.recorded_at ?? row.completed_at), outcome,
        mergedBy: row.merge_actor ?? undefined, mergedHeadSha: row.merged_head_sha ?? undefined,
      });
    }
    const counts = { wouldMerge: decisions.length, agreed: 0, changed: 0, rejected: 0, reverted: 0, open: 0, unverified: 0 };
    for (const decision of decisions) counts[decision.outcome] += 1;
    const agreedNeeded = 20;
    return {
      since: options.since, decisions, counts,
      exit: { met: counts.agreed >= agreedNeeded && counts.changed + counts.rejected + counts.reverted === 0, agreedNeeded, postMergeCiTracked: false },
    };
  }

  recordRevert(repository: string, revertPrNumber: number, targetPrNumber: number, mergedAt: string): void {
    this.db.prepare("INSERT OR IGNORE INTO reverts(repository, revert_pr_number, target_pr_number, merged_at) VALUES (?, ?, ?, ?)").run(repository, revertPrNumber, targetPrNumber, mergedAt);
    this.appendAudit("pull_request.reverted", "github", `${repository}#${targetPrNumber}`, { revertPrNumber, mergedAt });
  }

  appendAudit(eventType: string, actor: string, subject: string, details: unknown, occurredAt = new Date().toISOString()): string {
    const previous = this.db.prepare("SELECT event_hash FROM audit_events ORDER BY rowid DESC LIMIT 1").get() as any;
    const previousHash = String(previous?.event_hash ?? "GENESIS");
    const id = randomUUID();
    const detailsJson = JSON.stringify(details);
    const eventHash = createHash("sha256").update([id, occurredAt, eventType, actor, subject, detailsJson, previousHash].join("\u001f")).digest("hex");
    this.db.prepare("INSERT INTO audit_events VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(id, occurredAt, eventType, actor, subject, detailsJson, previousHash, eventHash);
    return eventHash;
  }

  verifyAuditChain(): { valid: boolean; events: number; brokenAt?: string } {
    const rows = this.db.prepare("SELECT * FROM audit_events ORDER BY rowid").all() as any[];
    let previousHash = "GENESIS";
    for (const row of rows) {
      const calculated = createHash("sha256").update([row.id, row.occurred_at, row.event_type, row.actor, row.subject, row.details_json, previousHash].join("\u001f")).digest("hex");
      if (row.previous_hash !== previousHash || row.event_hash !== calculated) return { valid: false, events: rows.length, brokenAt: row.id };
      previousHash = row.event_hash;
    }
    return { valid: true, events: rows.length };
  }

  importBaseline(input: { repository: string; sampleSize: number; medianTimeToFirstReviewMs?: number; medianTimeToMergeMs?: number; revertRate?: number; incidentRate?: number }): void {
    this.db.prepare(`INSERT INTO historical_baselines(repository, sample_size, median_time_to_first_review_ms, median_time_to_merge_ms, revert_rate, incident_rate, imported_at)
      VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(repository) DO UPDATE SET sample_size=excluded.sample_size,
      median_time_to_first_review_ms=excluded.median_time_to_first_review_ms, median_time_to_merge_ms=excluded.median_time_to_merge_ms,
      revert_rate=excluded.revert_rate, incident_rate=excluded.incident_rate, imported_at=excluded.imported_at`).run(
      input.repository, input.sampleSize, input.medianTimeToFirstReviewMs ?? null, input.medianTimeToMergeMs ?? null,
      input.revertRate ?? null, input.incidentRate ?? null, new Date().toISOString(),
    );
    this.appendAudit("baseline.imported", "internal-api", input.repository, input);
  }

  getReview(runId: string): ReviewEvidence | undefined {
    const row = this.db.prepare("SELECT evidence_json FROM review_runs WHERE run_id=?").get(runId) as any;
    return row ? JSON.parse(row.evidence_json) as ReviewEvidence : undefined;
  }

  getReviewForSha(repository: string, prNumber: number, headSha: string): ReviewEvidence | undefined {
    const row = this.db.prepare("SELECT evidence_json FROM review_runs WHERE repository=? AND pr_number=? AND head_sha=?").get(repository, prNumber, headSha) as any;
    return row ? JSON.parse(row.evidence_json) as ReviewEvidence : undefined;
  }

  listReviews(limit = 100): ReviewEvidence[] {
    return this.queryReviews({ limit });
  }

  queryReviews(options: { limit?: number; approved?: boolean; since?: string; repository?: string } = {}): ReviewEvidence[] {
    const limit = options.limit ?? 100;
    const safeLimit = Math.max(1, Math.min(1000, Math.floor(limit)));
    const clauses: string[] = [];
    const parameters: Array<string | number> = [];
    if (options.approved !== undefined) { clauses.push("approved=?"); parameters.push(options.approved ? 1 : 0); }
    if (options.since) { clauses.push("completed_at>=?"); parameters.push(options.since); }
    if (options.repository) { clauses.push("repository=?"); parameters.push(options.repository); }
    const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db.prepare(`SELECT evidence_json FROM review_runs ${where} ORDER BY completed_at DESC LIMIT ${safeLimit}`).all(...parameters) as any[];
    return rows.map((row) => JSON.parse(row.evidence_json) as ReviewEvidence);
  }

  metrics(): Record<string, unknown> {
    const totals = this.db.prepare(`SELECT COUNT(*) reviews, COALESCE(SUM(approved),0) approvals, COALESCE(SUM(cost_usd),0) cost,
      AVG(cost_usd) avg_cost, AVG(time_to_first_review_ms) avg_first_review_ms FROM review_runs`).get() as any;
    const risk = this.db.prepare("SELECT risk, COUNT(*) count FROM review_runs GROUP BY risk").all() as any[];
    const incidents = this.db.prepare("SELECT COUNT(*) total, COALESCE(SUM(ai_approved),0) ai_approved FROM incidents").get() as any;
    const outcomes = this.db.prepare(`SELECT
      COALESCE(SUM(CASE WHEN r.approved=1 THEN 1 ELSE 0 END),0) ai_reviewed,
      COALESCE(SUM(CASE WHEN r.approved=1 AND v.target_pr_number IS NOT NULL THEN 1 ELSE 0 END),0) ai_reverted,
      COALESCE(SUM(CASE WHEN r.approved=0 THEN 1 ELSE 0 END),0) human_reviewed,
      COALESCE(SUM(CASE WHEN r.approved=0 AND v.target_pr_number IS NOT NULL THEN 1 ELSE 0 END),0) human_reverted
      FROM review_runs r LEFT JOIN reverts v ON v.repository=r.repository AND v.target_pr_number=r.pr_number`).get() as any;
    const byRepo = this.db.prepare(`SELECT r.repository, COUNT(*) reviews, SUM(r.approved) approvals, SUM(r.cost_usd) cost,
      AVG(r.time_to_first_review_ms) avg_first_review_ms,
      AVG(CASE WHEN l.merged_at IS NOT NULL THEN (julianday(l.merged_at)-julianday(json_extract(r.evidence_json, '$.pullRequest.createdAt'))) * 86400000 END) avg_time_to_merge_ms
      FROM review_runs r LEFT JOIN pull_request_lifecycle l ON l.repository=r.repository AND l.pr_number=r.pr_number
      GROUP BY r.repository ORDER BY reviews DESC`).all() as any[];
    const baselines = this.db.prepare("SELECT * FROM historical_baselines ORDER BY repository").all();
    return { totals, risk, incidents, outcomes, byRepo, baselines, audit: this.verifyAuditChain(), generatedAt: new Date().toISOString() };
  }

  weeklyDigest(days = 7): WeeklyDigest {
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
    const rows = this.db.prepare(`SELECT reviewer_id reviewerId, rule_id ruleId,
      SUM(CASE WHEN reaction IN ('+1','heart','hooray') THEN 1 ELSE 0 END) positive,
      SUM(CASE WHEN reaction IN ('-1') THEN 1 ELSE 0 END) negative,
      SUM(CASE WHEN reaction IN ('confused','eyes') THEN 1 ELSE 0 END) confused,
      COUNT(*) total FROM feedback WHERE occurred_at >= ? GROUP BY reviewer_id, rule_id ORDER BY total DESC`).all(since) as any[];
    return { since, findings: rows };
  }

  close(): void { this.db.close(); }
}
