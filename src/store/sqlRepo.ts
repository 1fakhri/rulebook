import { migrationRunner, sql } from '@forge/sql';
import { RuleSchema, type Rule } from '../domain/rules';
import { MIGRATIONS } from './migrations';
import {
  DEFAULT_REPLAY_RETENTION_DAYS, cutoffIso, newId,
  type Clock, type Decision, type DecisionFilter, type NewReplay, type NewSample, type Policy, type PolicyVersion,
  type Replay, type ReplayPatch, type Repo, type RuleMeta, type RuleStatus, type SampleSetup, type StoredDecision, type StoredRule,
} from './repo';

/**
 * Lazy schema migration. Resolvers call `await ensureSchema()` first. Memoized per module instance
 * (i.e. per warm Forge container); migrationRunner itself is idempotent, so a cold start just re-runs a
 * cheap "already applied" check. A failure clears the memo so the next call retries.
 * Chosen over an installation trigger: the lazy path also self-heals if an upgrade adds migrations.
 */
let schemaReady: Promise<void> | null = null;
export function ensureSchema(): Promise<void> {
  if (!schemaReady) {
    schemaReady = (async () => {
      let runner = migrationRunner;
      for (const m of MIGRATIONS) runner = runner.enqueue(m.name, m.statement);
      await runner.run();
    })().catch((e) => {
      schemaReady = null;
      throw e;
    });
  }
  return schemaReady;
}

type Row = Record<string, any>;

async function q(query: string, ...params: unknown[]): Promise<Row[]> {
  const res = await sql.prepare<Row>(query).bindParams(...params).execute();
  return res.rows as Row[];
}
const parse = (s: unknown): any => (typeof s === 'string' ? JSON.parse(s) : s);
const nn = (v: unknown) => (v === undefined ? null : v);

function toRule(r: Row): StoredRule {
  const rule = RuleSchema.parse({
    id: r.id,
    policyId: r.policy_id,
    version: Number(r.version),
    status: r.status,
    sentenceIds: parse(r.sentence_ids),
    scope: parse(r.scope_json),
    conditions: parse(r.conditions_json),
    exceptions: parse(r.exceptions_json),
    requirement: parse(r.requirement_json),
  });
  return { ...rule, createdBy: r.created_by ?? undefined, approvedBy: r.approved_by ?? undefined, approvedAt: r.approved_at ?? undefined };
}

function toPolicy(r: Row): Policy {
  return {
    id: r.id, pageId: r.page_id, spaceKey: r.space_key, title: r.title,
    currentVersion: Number(r.current_version), ownerAccountId: r.owner_account_id, createdAt: r.created_at,
  };
}

function toDecision(r: Row): StoredDecision {
  return {
    id: r.id, issueKey: r.issue_key, policyId: r.policy_id ?? undefined, ruleId: r.rule_id ?? undefined,
    ruleVersion: r.rule_version == null ? undefined : Number(r.rule_version),
    policyVersion: r.policy_version == null ? undefined : Number(r.policy_version),
    result: r.result, reason: r.reason, evidence: parse(r.evidence_json) ?? {},
    actorAccountId: r.actor_account_id ?? undefined, at: r.at,
  };
}

function toReplay(r: Row): Replay {
  return {
    id: r.id, policyId: r.policy_id, fromVersion: Number(r.from_version), draftHash: r.draft_hash,
    windowStart: r.window_start, windowEnd: r.window_end, status: r.status, progress: Number(r.progress),
    result: r.result_json == null ? undefined : parse(r.result_json), createdAt: r.created_at,
  };
}

export class SqlRepo implements Repo {
  constructor(private now: Clock = () => new Date()) {}

  async upsertPolicy(p: Policy) {
    await q(
      `INSERT INTO policies (id, page_id, space_key, title, current_version, owner_account_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE page_id = VALUES(page_id), space_key = VALUES(space_key), title = VALUES(title),
         current_version = VALUES(current_version), owner_account_id = VALUES(owner_account_id)`,
      p.id, p.pageId, p.spaceKey, p.title, p.currentVersion, p.ownerAccountId, p.createdAt,
    );
  }

  async getPolicyByPage(pageId: string) {
    const rows = await q('SELECT * FROM policies WHERE page_id = ? LIMIT 1', pageId);
    return rows[0] ? toPolicy(rows[0]) : null;
  }

  async saveVersion(v: PolicyVersion) {
    await q(
      `INSERT INTO policy_versions (id, policy_id, version, page_version, sentences_json, published_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE page_version = VALUES(page_version), sentences_json = VALUES(sentences_json),
         published_at = VALUES(published_at)`,
      v.id, v.policyId, v.version, v.pageVersion, JSON.stringify(v.sentences), v.publishedAt,
    );
  }

  async saveRules(rules: Rule[], meta: RuleMeta = {}) {
    for (const r of rules) {
      await q(
        `INSERT INTO rules (id, version, policy_id, status, sentence_ids, scope_json, conditions_json, exceptions_json,
           requirement_json, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE policy_id = VALUES(policy_id), status = VALUES(status),
           sentence_ids = VALUES(sentence_ids), scope_json = VALUES(scope_json), conditions_json = VALUES(conditions_json),
           exceptions_json = VALUES(exceptions_json), requirement_json = VALUES(requirement_json),
           created_by = COALESCE(VALUES(created_by), created_by)`,
        r.id, r.version, r.policyId, r.status, JSON.stringify(r.sentenceIds), JSON.stringify(r.scope),
        JSON.stringify(r.conditions), JSON.stringify(r.exceptions), JSON.stringify(r.requirement), nn(meta.createdBy),
      );
    }
  }

  async listRules(policyId: string, status?: RuleStatus) {
    const rows = status
      ? await q('SELECT * FROM rules WHERE policy_id = ? AND status = ? ORDER BY version, id', policyId, status)
      : await q('SELECT * FROM rules WHERE policy_id = ? ORDER BY version, id', policyId);
    return rows.map(toRule);
  }

  /**
   * Forge SQL (@forge/sql 4.x) exposes no transaction API: every execute() is its own request, so
   * START TRANSACTION/COMMIT cannot span calls. Atomicity therefore comes from ONE UPDATE statement
   * (MySQL statements are atomic) that flips active -> retired and staged -> active together; a failure
   * leaves either the old state or the new one, never zero active rules.
   * approved_at/approved_by are assigned BEFORE status: MySQL evaluates SET assignments left to right,
   * so later expressions would otherwise see the already-updated status.
   */
  async activateStaged(policyId: string, pageVersion: number, approvedBy?: string) {
    const pv = await q('SELECT version FROM policy_versions WHERE policy_id = ? AND page_version = ? ORDER BY version DESC LIMIT 1', policyId, pageVersion);
    if (!pv[0]) throw new Error(`No policy version for policy ${policyId} page version ${pageVersion}`);
    const version = Number(pv[0].version);
    const staged = await q("SELECT COUNT(*) AS n FROM rules WHERE policy_id = ? AND status = 'staged' AND version = ?", policyId, version);
    const stagedN = Number(staged[0]?.n ?? 0);
    if (stagedN === 0) throw new Error(`No staged rules for policy ${policyId} version ${version}`);
    const active = await q("SELECT COUNT(*) AS n FROM rules WHERE policy_id = ? AND status = 'active'", policyId);
    await q(
      `UPDATE rules SET
         approved_at = CASE WHEN status = 'staged' THEN ? ELSE approved_at END,
         approved_by = CASE WHEN status = 'staged' THEN ? ELSE approved_by END,
         status = CASE WHEN status = 'staged' THEN 'active' ELSE 'retired' END
       WHERE policy_id = ? AND (status = 'active' OR (status = 'staged' AND version = ?))`,
      this.now().toISOString(), nn(approvedBy), policyId, version,
    );
    return { activated: stagedN, retired: Number(active[0]?.n ?? 0) };
  }

  async logDecision(d: Decision) {
    const id = d.id ?? newId();
    await q(
      `INSERT INTO decisions (id, issue_key, policy_id, rule_id, rule_version, policy_version, result, reason,
         evidence_json, actor_account_id, at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, d.issueKey, nn(d.policyId), nn(d.ruleId), nn(d.ruleVersion), nn(d.policyVersion), d.result, d.reason,
      JSON.stringify(d.evidence ?? {}), nn(d.actorAccountId), d.at,
    );
    return id;
  }

  async listDecisions(f: DecisionFilter = {}) {
    const where: string[] = [];
    const params: unknown[] = [];
    if (f.policyId) { where.push('policy_id = ?'); params.push(f.policyId); }
    if (f.issueKey) { where.push('issue_key = ?'); params.push(f.issueKey); }
    if (f.ruleId) { where.push('rule_id = ?'); params.push(f.ruleId); }
    if (f.result) { where.push('result = ?'); params.push(f.result); }
    const limit = Math.min(Math.max(Math.trunc(f.limit ?? 500), 1), 5000);
    const rows = await q(
      `SELECT * FROM decisions ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY at DESC LIMIT ${limit}`,
      ...params,
    );
    return rows.map(toDecision);
  }

  async createReplay(r: NewReplay) {
    const full: Replay = { status: 'queued', progress: 0, createdAt: this.now().toISOString(), ...r };
    await q(
      `INSERT INTO replays (id, policy_id, from_version, draft_hash, window_start, window_end, status, progress,
         result_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      full.id, full.policyId, full.fromVersion, full.draftHash, full.windowStart, full.windowEnd, full.status,
      full.progress, full.result === undefined ? null : JSON.stringify(full.result), full.createdAt,
    );
    return full;
  }

  async updateReplay(id: string, patch: ReplayPatch) {
    const sets: string[] = [];
    const params: unknown[] = [];
    if (patch.status !== undefined) { sets.push('status = ?'); params.push(patch.status); }
    if (patch.progress !== undefined) { sets.push('progress = ?'); params.push(patch.progress); }
    if (patch.result !== undefined) { sets.push('result_json = ?'); params.push(JSON.stringify(patch.result)); }
    if (sets.length === 0) return;
    await q(`UPDATE replays SET ${sets.join(', ')} WHERE id = ?`, ...params, id);
  }

  async getReplay(id: string) {
    const rows = await q('SELECT * FROM replays WHERE id = ? LIMIT 1', id);
    return rows[0] ? toReplay(rows[0]) : null;
  }

  // Forge SQL is one database per installation, so sample_setups needs no installation column.
  async recordSample(s: NewSample) {
    const full: SampleSetup = { id: newId(), createdAt: this.now().toISOString(), ...s };
    await q(
      'INSERT INTO sample_setups (id, project_key, page_id, created_at, details_json) VALUES (?, ?, ?, ?, ?)',
      full.id, full.projectKey, full.pageId, full.createdAt, full.details === undefined ? null : JSON.stringify(full.details),
    );
    return full;
  }

  async getSample(projectKey?: string) {
    const rows = projectKey
      ? await q('SELECT * FROM sample_setups WHERE project_key = ? ORDER BY created_at DESC LIMIT 1', projectKey)
      : await q('SELECT * FROM sample_setups ORDER BY created_at DESC LIMIT 1');
    const r = rows[0];
    return r
      ? { id: r.id, projectKey: r.project_key, pageId: r.page_id, createdAt: r.created_at, details: r.details_json == null ? undefined : parse(r.details_json) }
      : null;
  }

  async purgeReplays(days = DEFAULT_REPLAY_RETENTION_DAYS) {
    const res = (await sql
      .prepare<any>('DELETE FROM replays WHERE created_at < ?')
      .bindParams(cutoffIso(this.now(), days))
      .execute()) as { rows: { affectedRows?: number } };
    return Number(res.rows?.affectedRows ?? 0);
  }
}
