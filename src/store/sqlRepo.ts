import type { WorkflowTransition } from '../domain/enforcement';
import { sql } from '@forge/sql';
import { RuleSchema, type Rule } from '../domain/rules';
import { getAppContext } from '@forge/api';
import { createSchemaSetup, type SchemaSetup } from './schema';
import {
  DEFAULT_REPLAY_RETENTION_DAYS, MAX_POLICIES_LISTED, capEvidence, MAX_POLICIES_QUERY, StoreError, assertRuleCap, cutoffIso, newId, normalizeLimit, ruleKey,
  rawProjectKey, warnUnreadableProject,
  type ActiveRules, type Clock, type PolicyStats, type Decision, type DecisionResult, type InvalidRuleRow, type DecisionFilter, type NewReplay, type NewSample, type Policy, type PolicyVersion,
  type Feedback, type Replay, type ReplayPatch, type Repo, type RuleMeta, type RuleStatus, type SampleSetup, type Staging, type StoredDecision, type StoredRule,
} from './repo';

/**
 * Lazy schema migration. Resolvers call `await ensureSchema()` first. One in-flight run per module instance (a warm
 * Forge container), safe when parallel first calls on a fresh install run it in several containers at once (Task 16d,
 * src/store/schema.ts). A failure clears the memo so the next call retries. The install and upgrade lifecycle trigger
 * (index.appLifecycle) runs it as well, right after install; this lazy path still self-heals if that didn't run.
 */
export const ensureSchema: SchemaSetup = createSchemaSetup(sql, { scope: installationOf });

/** The installation this invocation is for ('' outside Forge): ensureSchema's memo is kept per installation (Task 16n). */
function installationOf(): string {
  try {
    return getAppContext().installationAri?.toString() ?? '';
  } catch {
    return '';
  }
}

/** Whether the schema has been ready at least once for this installation (in this container; Task 16n). */
export const storeEverReady = (): boolean => ensureSchema.everReady();

/**
 * Whether `e` means this installation's brand-new database is still being provisioned: a provisioning-type failure,
 * before the schema was ever ready, within 90 s of the first such failure (SchemaSetup.warming, src/store/warming.ts).
 */
export const storeWarming = (e: unknown): boolean => ensureSchema.warming(e);

type Row = Record<string, any>;

async function q(query: string, ...params: unknown[]): Promise<Row[]> {
  const res = await sql.prepare<Row>(query).bindParams(...params).execute();
  return res.rows as Row[];
}
/** A write statement; returns the affected (changed) row count. */
async function exec(query: string, ...params: unknown[]): Promise<number> {
  const res = (await sql.prepare<any>(query).bindParams(...params).execute()) as { rows?: { affectedRows?: number } };
  return Number(res.rows?.affectedRows ?? 0);
}
const parse = (s: unknown): any => (typeof s === 'string' ? JSON.parse(s) : s);
const nn = (v: unknown) => (v === undefined ? null : v);

export function toRule(r: Row): StoredRule {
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
    ...(r.project_key != null ? { projectKey: String(r.project_key) } : {}),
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
    ...(r.created_by != null ? { createdBy: String(r.created_by) } : {}),
    ...(r.input_json != null ? { input: parse(r.input_json) } : {}),
    ...(r.updated_at != null ? { updatedAt: String(r.updated_at) } : {}),
    ...(r.input_hash != null ? { inputHash: String(r.input_hash) } : {}),
  };
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

function toStaging(r: Row): Staging {
  const np = parse(r.not_previewed_json);
  return {
    id: String(r.id), policyId: String(r.policy_id), version: Number(r.version), stagedBy: String(r.staged_by),
    stagedAt: String(r.staged_at), basePageVersion: Number(r.base_page_version),
    expected: strings(parse(r.expected_json)), openAffected: strings(parse(r.open_affected_json)),
    changedRuleIds: strings(parse(r.changed_rule_ids_json)),
    notPreviewed: Array.isArray(np) ? np.filter((x) => x && typeof x.text === 'string' && typeof x.reason === 'string') : [],
    status: r.status,
    ...(r.replay_id != null ? { replayId: String(r.replay_id) } : {}),
    ...(r.published_differs != null ? { publishedDiffers: Number(r.published_differs) } : {}),
    ...(r.activated_page_version != null ? { activatedPageVersion: Number(r.activated_page_version) } : {}),
    ...(r.activated_at != null ? { activatedAt: String(r.activated_at) } : {}),
    ...(r.flagged != null ? { flagged: Number(r.flagged) } : {}),
    ...(r.unchecked != null ? { unchecked: Number(r.unchecked) } : {}),
    ...(r.flagging_since != null ? { flaggingSince: String(r.flagging_since) } : {}),
    ...(Number(r.unstaged_late) === 1 ? { unstagedLate: true } : {}),
  };
}

function toVersion(r: Row): PolicyVersion {
  return {
    id: r.id, policyId: r.policy_id, version: Number(r.version), pageVersion: Number(r.page_version),
    sentences: parse(r.sentences_json) ?? [], publishedAt: r.published_at,
    ...(r.needs_human_json != null ? { needsHuman: parse(r.needs_human_json) ?? [] } : {}),
    ...(r.source === 'rovo' || r.source === 'fallback' ? { source: r.source as 'rovo' | 'fallback' } : {}),
  };
}

export class SqlRepo implements Repo {
  constructor(private now: Clock = () => new Date()) {}

  async upsertPolicy(p: Policy) {
    const byPage = await q('SELECT * FROM policies WHERE page_id = ? LIMIT 1', p.pageId);
    if (byPage[0]) {
      const id = byPage[0].id;
      if (p.projectKey !== undefined) {
        // Atomic link: only an unlinked policy (or one already linked to this project) takes the project. MySQL
        // counts changed rows only, so 0 rows is re-read to tell "already this project" from "another project".
        const linked = await exec(
          'UPDATE policies SET project_key = ? WHERE id = ? AND (project_key IS NULL OR project_key = ?)',
          p.projectKey, id, p.projectKey,
        );
        if (linked === 0) {
          const now = await q('SELECT project_key FROM policies WHERE id = ? LIMIT 1', id);
          if (now[0]?.project_key !== p.projectKey) throw new StoreError('POLICY_LINKED', 'Policy is linked to another project');
        }
      }
      await q(
        'UPDATE policies SET title = ?, space_key = ?, current_version = ?, owner_account_id = ? WHERE id = ?',
        p.title, p.spaceKey, p.currentVersion, p.ownerAccountId, id,
      );
      const before = toPolicy(byPage[0]);
      return {
        ...before, title: p.title, spaceKey: p.spaceKey, currentVersion: p.currentVersion, ownerAccountId: p.ownerAccountId,
        ...(p.projectKey !== undefined ? { projectKey: p.projectKey } : {}),
      };
    }
    const byId = await q('SELECT id FROM policies WHERE id = ? LIMIT 1', p.id);
    if (byId[0]) throw new StoreError('POLICY_CONFLICT', `Policy id ${p.id} already belongs to a different page`);
    await q(
      `INSERT INTO policies (id, page_id, space_key, title, current_version, owner_account_id, created_at, project_key)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      p.id, p.pageId, p.spaceKey, p.title, p.currentVersion, p.ownerAccountId, p.createdAt, nn(p.projectKey),
    );
    return { ...p };
  }

  async getPolicyByPage(pageId: string) {
    const rows = await q('SELECT * FROM policies WHERE page_id = ? LIMIT 1', pageId);
    return rows[0] ? toPolicy(rows[0]) : null;
  }

  async getPolicy(id: string) {
    const rows = await q('SELECT * FROM policies WHERE id = ? LIMIT 1', id);
    return rows[0] ? toPolicy(rows[0]) : null;
  }

  async getVersion(policyId: string, version: number) {
    const rows = await q('SELECT * FROM policy_versions WHERE policy_id = ? AND version = ? LIMIT 1', policyId, version);
    const r = rows[0];
    return r ? toVersion(r) : null;
  }

  async getVersions(keys: { policyId: string; version: number }[]): Promise<PolicyVersion[]> {
    const list = keys.slice(0, MAX_POLICIES_QUERY);
    if (list.length === 0) return [];
    const where = list.map(() => '(policy_id = ? AND version = ?)').join(' OR ');
    const rows = await q(`SELECT * FROM policy_versions WHERE ${where}`, ...list.flatMap((k) => [k.policyId, k.version]));
    return rows.map(toVersion);
  }

  async listRulesForPolicies(policyIds: string[], status?: RuleStatus) {
    const ids = [...new Set(policyIds)].slice(0, MAX_POLICIES_QUERY);
    if (ids.length === 0) return [];
    const marks = ids.map(() => '?').join(', ');
    const rows = status
      ? await q(`SELECT * FROM rules WHERE policy_id IN (${marks}) AND status = ? ORDER BY policy_id, version, id`, ...ids, status)
      : await q(`SELECT * FROM rules WHERE policy_id IN (${marks}) ORDER BY policy_id, version, id`, ...ids);
    return rows.map(toRule);
  }

  async saveVersion(v: PolicyVersion) {
    await q(
      `INSERT INTO policy_versions (id, policy_id, version, page_version, sentences_json, published_at, needs_human_json, source)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE page_version = VALUES(page_version), sentences_json = VALUES(sentences_json),
         published_at = VALUES(published_at), needs_human_json = VALUES(needs_human_json), source = VALUES(source)`,
      v.id, v.policyId, v.version, v.pageVersion, JSON.stringify(v.sentences), v.publishedAt,
      v.needsHuman === undefined ? null : JSON.stringify(v.needsHuman), nn(v.source),
    );
  }

  /** Plain INSERT (no upsert): a second version with the same number fails, read back as DUPLICATE. */
  async createVersion(v: PolicyVersion) {
    try {
      await q(
        `INSERT INTO policy_versions (id, policy_id, version, page_version, sentences_json, published_at, needs_human_json, source)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        v.id, v.policyId, v.version, v.pageVersion, JSON.stringify(v.sentences), v.publishedAt,
        v.needsHuman === undefined ? null : JSON.stringify(v.needsHuman), nn(v.source),
      );
    } catch (e) {
      const exists = await q('SELECT id FROM policy_versions WHERE policy_id = ? AND version = ? LIMIT 1', v.policyId, v.version);
      if (exists[0]) throw new StoreError('DUPLICATE', `Policy ${v.policyId} already has version ${v.version}`);
      throw e;
    }
  }

  async deleteVersion(policyId: string, version: number) {
    await exec('DELETE FROM policy_versions WHERE policy_id = ? AND version = ?', policyId, version);
  }

  /**
   * See Repo.reclaimVersion. Order (review fix S5): the discarded staging is renumbered to -version first (pinned by
   * id, withdrawn or superseded only), then ONE guarded DELETE of the pinned version row, then its retired rules. When
   * the DELETE refuses (the version went live, a decision or notice cites it), the renumber is put back.
   */
  async reclaimVersion(policyId: string, version: number, versionRowId: string, stagingId: string) {
    const moved = await exec(
      "UPDATE stagings SET version = -version WHERE id = ? AND policy_id = ? AND version = ? AND status IN ('withdrawn', 'superseded')",
      stagingId, policyId, version,
    );
    const n = await exec(
      `DELETE FROM policy_versions WHERE id = ? AND policy_id = ? AND version = ? AND page_version = 0
         AND NOT EXISTS (SELECT 1 FROM rules r WHERE r.policy_id = ? AND r.version = ? AND r.status <> 'retired')
         AND NOT EXISTS (SELECT 1 FROM stagings s WHERE s.policy_id = ? AND s.version = ? AND s.status IN ('staged', 'active'))
         AND NOT EXISTS (SELECT 1 FROM decisions d WHERE d.policy_id = ? AND (d.policy_version = ? OR d.rule_version = ?))
         AND NOT EXISTS (SELECT 1 FROM notices x WHERE x.policy_id = ? AND x.version = ?)`,
      versionRowId, policyId, version, policyId, version, policyId, version, policyId, version, version, policyId, version,
    );
    if (n === 0) {
      if (moved > 0) await exec('UPDATE stagings SET version = ? WHERE id = ? AND version = ?', version, stagingId, -version);
      return false;
    }
    await exec("DELETE FROM rules WHERE policy_id = ? AND version = ? AND status = 'retired'", policyId, version);
    return true;
  }

  /** Repo.stampVersion: ONE compare-and-set UPDATE on the row id and the page version read (review fix S4). */
  async stampVersion(policyId: string, version: number, versionRowId: string, fromPageVersion: number, toPageVersion: number) {
    const n = await exec(
      'UPDATE policy_versions SET page_version = ? WHERE id = ? AND policy_id = ? AND version = ? AND page_version = ?',
      toPageVersion, versionRowId, policyId, version, fromPageVersion,
    );
    return n > 0;
  }

  async latestVersion(policyId: string) {
    const rows = await q('SELECT MAX(version) AS v FROM policy_versions WHERE policy_id = ?', policyId);
    const n = Number(rows[0]?.v ?? 0);
    return Number.isFinite(n) ? n : 0;
  }

  async saveRules(rules: Rule[], meta: RuleMeta = {}) {
    const policyIds = [...new Set(rules.map((r) => r.policyId))];
    if (policyIds.length) {
      const existing = await q(
        `SELECT policy_id, version, id FROM rules WHERE policy_id IN (${policyIds.map(() => '?').join(', ')})`,
        ...policyIds,
      );
      assertRuleCap(existing.map((e) => ruleKey(e.policy_id, Number(e.version), e.id)), rules);
    }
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
   * The rules table has no project column (scope lives in scope_json), so active rules are read and filtered
   * here. Active rules are bounded (at most 50 per policy version, one active version per policy).
   */
  async listActiveRulesForProject(projectKey: string): Promise<ActiveRules> {
    const rows = await q("SELECT * FROM rules WHERE status = 'active' ORDER BY policy_id, version, id");
    const rules: StoredRule[] = [];
    const invalid: InvalidRuleRow[] = [];
    for (const r of rows) {
      let rule: StoredRule | undefined;
      try {
        rule = toRule(r);
      } catch {
        rule = undefined;
      }
      if (rule) {
        if (rule.scope.projectKey === projectKey) rules.push(rule);
        continue;
      }
      const pk = rawProjectKey(r.scope_json);
      if (pk !== undefined && pk !== projectKey) continue;
      const base = { id: String(r.id), policyId: String(r.policy_id ?? ''), version: Number(r.version) };
      if (pk === undefined) warnUnreadableProject(base.id, base.version);
      invalid.push(pk === undefined ? base : { ...base, projectKey: pk });
    }
    return { rules, invalid };
  }

  async countActiveRules() {
    const rows = await q("SELECT COUNT(*) AS n FROM rules WHERE status = 'active'");
    return Number(rows[0]?.n ?? 0);
  }

  /** Draft -> staged by id within one policy version; a single UPDATE (only draft rows of that version change). */
  async stageRules(policyId: string, version: number, ruleIds: string[], approvedBy?: string) {
    const ids = [...new Set(ruleIds)];
    if (ids.length === 0) return 0;
    return exec(
      `UPDATE rules SET status = 'staged', approved_by = COALESCE(?, approved_by)
       WHERE policy_id = ? AND version = ? AND status = 'draft' AND id IN (${ids.map(() => '?').join(', ')})`,
      nn(approvedBy), policyId, version, ...ids,
    );
  }

  /**
   * Draft -> active for the named drafts of one version, retiring the policy's actives of OTHER versions, in ONE
   * UPDATE (see activateStaged on atomicity). Counts come from pre-update COUNTs.
   */
  async activateDrafts(policyId: string, version: number, ruleIds: string[], approvedBy?: string) {
    const ids = [...new Set(ruleIds)];
    if (ids.length === 0) return { activated: 0, retired: 0 };
    const marks = ids.map(() => '?').join(', ');
    const drafts = await q(
      `SELECT COUNT(*) AS n FROM rules WHERE policy_id = ? AND version = ? AND status = 'draft' AND id IN (${marks})`,
      policyId, version, ...ids,
    );
    const activated = Number(drafts[0]?.n ?? 0);
    if (activated === 0) return { activated: 0, retired: 0 }; // never retire the live rules for nothing
    const others = await q("SELECT COUNT(*) AS n FROM rules WHERE policy_id = ? AND status = 'active' AND version <> ?", policyId, version);
    await q(
      `UPDATE rules SET
         approved_at = CASE WHEN status = 'draft' THEN ? ELSE approved_at END,
         approved_by = CASE WHEN status = 'draft' THEN COALESCE(?, approved_by) ELSE approved_by END,
         status = CASE WHEN status = 'draft' THEN 'active' ELSE 'retired' END
       WHERE policy_id = ? AND ((status = 'draft' AND version = ? AND id IN (${marks})) OR (status = 'active' AND version <> ?))`,
      this.now().toISOString(), nn(approvedBy), policyId, version, ...ids, version,
    );
    return { activated, retired: Number(others[0]?.n ?? 0) };
  }

  /**
   * Forge SQL (@forge/sql 4.x) exposes no transaction API: every execute() is its own request, so
   * START TRANSACTION/COMMIT cannot span calls. Atomicity therefore comes from ONE UPDATE statement
   * (MySQL statements are atomic) that flips active (other versions) -> retired and staged -> active together; a
   * failure leaves either the old state or the new one, never zero active rules. Active rules of the staged version
   * itself stay active (approving more rules of the live version adds to it).
   * approved_at/approved_by are assigned BEFORE status: MySQL evaluates SET assignments left to right,
   * so later expressions would otherwise see the already-updated status. An undefined approvedBy keeps the approver
   * stamped at staging (COALESCE): Task 14 (activate on publish) passes undefined.
   * Returned counts come from the pre-update COUNTs (affectedRows would only give the sum, and MySQL
   * does not count unchanged rows); the highest policy version for the page_version is used, as in MemoryRepo.
   */
  async activateStaged(policyId: string, pageVersion: number, approvedBy?: string) {
    const pv = await q('SELECT version FROM policy_versions WHERE policy_id = ? AND page_version = ? ORDER BY version DESC LIMIT 1', policyId, pageVersion);
    if (!pv[0]) throw new StoreError('NOT_FOUND', `No policy version for policy ${policyId} page version ${pageVersion}`);
    const version = Number(pv[0].version);
    const staged = await q("SELECT COUNT(*) AS n FROM rules WHERE policy_id = ? AND status = 'staged' AND version = ?", policyId, version);
    const stagedN = Number(staged[0]?.n ?? 0);
    if (stagedN === 0) throw new StoreError('NO_STAGED', `No staged rules for policy ${policyId} version ${version}`);
    const active = await q("SELECT COUNT(*) AS n FROM rules WHERE policy_id = ? AND status = 'active' AND version <> ?", policyId, version);
    await q(
      `UPDATE rules SET
         approved_at = CASE WHEN status = 'staged' THEN ? ELSE approved_at END,
         approved_by = CASE WHEN status = 'staged' THEN COALESCE(?, approved_by) ELSE approved_by END,
         status = CASE WHEN status = 'staged' THEN 'active' ELSE 'retired' END
       WHERE policy_id = ? AND ((status = 'active' AND version <> ?) OR (status = 'staged' AND version = ?))`,
      this.now().toISOString(), nn(approvedBy), policyId, version, version,
    );
    return { activated: stagedN, retired: Number(active[0]?.n ?? 0) };
  }

  /**
   * Content + status of one rule, written only while the stored row is still a draft (a concurrent approve wins).
   * MySQL counts changed rows only, so 0 affected rows is re-read: a still-draft row means "no change", not a loss.
   */
  async writeDraft(r: Rule) {
    const changed = await exec(
      `UPDATE rules SET status = ?, sentence_ids = ?, scope_json = ?, conditions_json = ?, exceptions_json = ?, requirement_json = ?
       WHERE id = ? AND version = ? AND policy_id = ? AND status = 'draft'`,
      r.status, JSON.stringify(r.sentenceIds), JSON.stringify(r.scope), JSON.stringify(r.conditions),
      JSON.stringify(r.exceptions), JSON.stringify(r.requirement), r.id, r.version, r.policyId,
    );
    if (changed > 0) return true;
    const now = await q('SELECT status FROM rules WHERE id = ? AND version = ? AND policy_id = ? LIMIT 1', r.id, r.version, r.policyId);
    return now[0]?.status === 'draft' && r.status === 'draft';
  }

  async logDecision(d: Decision) {
    const id = d.id ?? newId();
    await q(
      `INSERT INTO decisions (id, issue_key, policy_id, rule_id, rule_version, policy_version, result, reason,
         evidence_json, actor_account_id, at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, d.issueKey, nn(d.policyId), nn(d.ruleId), nn(d.ruleVersion), nn(d.policyVersion), d.result, d.reason,
      JSON.stringify(capEvidence(d.evidence)), nn(d.actorAccountId), d.at,
    );
    return id;
  }

  async listDecisions(f: DecisionFilter = {}) {
    const where: string[] = [];
    const params: unknown[] = [];
    if (f.policyId) { where.push('policy_id = ?'); params.push(f.policyId); }
    if (f.policyIds) {
      const ids = [...new Set(f.policyIds)].slice(0, MAX_POLICIES_QUERY);
      const inIds = ids.length ? `policy_id IN (${ids.map(() => '?').join(', ')})` : '';
      const none = f.orNoPolicy ? 'policy_id IS NULL' : '';
      if (!inIds && !none) return [];
      where.push(`(${[inIds, none].filter(Boolean).join(' OR ')})`);
      params.push(...ids);
    }
    if (f.issueKey) { where.push('issue_key = ?'); params.push(f.issueKey); }
    if (f.ruleId) { where.push('rule_id = ?'); params.push(f.ruleId); }
    if (f.result) { where.push('result = ?'); params.push(f.result); }
    if (f.from) { where.push('at >= ?'); params.push(f.from); }
    if (f.to) { where.push('at < ?'); params.push(f.to); }
    if (f.before) { where.push('(at < ? OR (at = ? AND id < ?))'); params.push(f.before.at, f.before.at, f.before.id); }
    const limit = normalizeLimit(f.limit);
    const rows = await q(
      `SELECT * FROM decisions ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY at DESC, id DESC LIMIT ${limit}`,
      ...params,
    );
    return rows.map(toDecision);
  }

  async listActivity(f: { policyIds: string[]; results: DecisionResult[]; from: string; limit?: number }) {
    const ids = [...new Set(f.policyIds)].slice(0, MAX_POLICIES_QUERY);
    const results = [...new Set(f.results)];
    if (ids.length === 0 || results.length === 0) return [];
    const marks = (n: number) => Array.from({ length: n }, () => '?').join(', ');
    const rows = await q(
      `SELECT issue_key, policy_id, result, at FROM decisions WHERE policy_id IN (${marks(ids.length)}) AND result IN (${marks(results.length)})
       AND at >= ? ORDER BY at DESC, id DESC LIMIT ${normalizeLimit(f.limit)}`,
      ...ids, ...results, f.from,
    );
    return rows.map((r) => ({ issueKey: String(r.issue_key), policyId: String(r.policy_id), result: String(r.result) as DecisionResult, at: String(r.at) }));
  }

  async listPolicies(limit = MAX_POLICIES_LISTED) {
    const n = Math.max(1, Math.min(Math.trunc(Number.isFinite(limit) ? limit : MAX_POLICIES_LISTED), MAX_POLICIES_QUERY));
    const rows = await q(`SELECT * FROM policies ORDER BY title, id LIMIT ${n}`);
    return rows.map(toPolicy);
  }

  async policyStats(since: string) {
    const [rules, versions, decisions] = await Promise.all([
      q("SELECT policy_id, COUNT(*) AS n, MAX(version) AS v, MAX(approved_at) AS a FROM rules WHERE status = 'active' GROUP BY policy_id"),
      q('SELECT policy_id, MAX(version) AS v, MAX(published_at) AS p FROM policy_versions GROUP BY policy_id'),
      q('SELECT policy_id, COUNT(*) AS n FROM decisions WHERE at >= ? AND policy_id IS NOT NULL GROUP BY policy_id', since),
    ]);
    const out: Record<string, PolicyStats> = {};
    const at = (id: string) => (out[id] ??= { activeRules: 0, activeVersion: null, latestVersion: 0, lastChange: null, decisions: 0 });
    const later = (a: string | null, b: unknown) => (typeof b === 'string' && b !== '' && (a === null || b > a) ? b : a);
    for (const r of rules) {
      const s = at(String(r.policy_id));
      s.activeRules = Number(r.n ?? 0);
      s.activeVersion = r.v == null ? null : Number(r.v);
      s.lastChange = later(s.lastChange, r.a);
    }
    for (const r of versions) {
      const s = at(String(r.policy_id));
      s.latestVersion = Number(r.v ?? 0);
      s.lastChange = later(s.lastChange, r.p);
    }
    for (const r of decisions) at(String(r.policy_id)).decisions = Number(r.n ?? 0);
    return out;
  }

  async findRule(id: string) {
    const rows = await q('SELECT * FROM rules WHERE id = ? ORDER BY version DESC LIMIT 1', id);
    if (!rows[0]) return null;
    try {
      return toRule(rows[0]);
    } catch {
      return null;
    }
  }

  async createReplay(r: NewReplay) {
    const full: Replay = { status: 'queued', progress: 0, createdAt: this.now().toISOString(), ...r };
    await q(
      `INSERT INTO replays (id, policy_id, from_version, draft_hash, window_start, window_end, status, progress,
         result_json, created_at, created_by, input_json, updated_at, input_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      full.id, full.policyId, full.fromVersion, full.draftHash, full.windowStart, full.windowEnd, full.status,
      full.progress, full.result === undefined ? null : JSON.stringify(full.result), full.createdAt,
      nn(full.createdBy), full.input === undefined ? null : JSON.stringify(full.input), full.createdAt, nn(full.inputHash),
    );
    return { ...full, updatedAt: full.createdAt };
  }

  async latestReplayFor(createdBy: string, inputHash: string) {
    const rows = await q('SELECT * FROM replays WHERE created_by = ? AND input_hash = ? ORDER BY created_at DESC LIMIT 1', createdBy, inputHash);
    return rows[0] ? toReplay(rows[0]) : null;
  }

  async updateReplay(id: string, patch: ReplayPatch) {
    const sets: string[] = [];
    const params: unknown[] = [];
    if (patch.status !== undefined) { sets.push('status = ?'); params.push(patch.status); }
    if (patch.progress !== undefined) { sets.push('progress = ?'); params.push(patch.progress); }
    if (patch.result !== undefined) { sets.push('result_json = ?'); params.push(JSON.stringify(patch.result)); }
    const exists = await q('SELECT id FROM replays WHERE id = ? LIMIT 1', id);
    if (!exists[0]) throw new StoreError('NOT_FOUND', `Replay ${id} not found`);
    if (sets.length === 0) return;
    sets.push('updated_at = ?');
    params.push(this.now().toISOString());
    await q(`UPDATE replays SET ${sets.join(', ')} WHERE id = ?`, ...params, id);
  }

  async claimReplay(id: string, staleBefore: string) {
    const n = await exec(
      `UPDATE replays SET status = 'running', progress = 0, updated_at = ?
       WHERE id = ? AND (status = 'queued' OR (status = 'running' AND COALESCE(updated_at, created_at) < ?))`,
      this.now().toISOString(), id, staleBefore,
    );
    return n > 0;
  }

  async getReplay(id: string) {
    const rows = await q('SELECT * FROM replays WHERE id = ? LIMIT 1', id);
    return rows[0] ? toReplay(rows[0]) : null;
  }

  // Forge SQL is one database per installation, so sample_setups needs no installation column.
  async getWorkflowCache(projectKey: string, notBefore: string) {
    const rows = await q('SELECT transitions_json FROM workflow_cache WHERE project_key = ? AND read_at >= ? LIMIT 1', projectKey, notBefore);
    if (!rows[0]) return null;
    const list = parse(rows[0].transitions_json);
    return Array.isArray(list) ? (list as WorkflowTransition[]) : null;
  }

  async putWorkflowCache(projectKey: string, transitions: WorkflowTransition[], at: string) {
    await exec(
      `INSERT INTO workflow_cache (project_key, transitions_json, read_at) VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE transitions_json = VALUES(transitions_json), read_at = VALUES(read_at)`,
      projectKey, JSON.stringify(transitions), at,
    );
  }

  async clearWorkflowCache(projectKey: string) {
    await exec('DELETE FROM workflow_cache WHERE project_key = ?', projectKey);
  }

  async claimSampleLease(id: string, until: string, now: string) {
    return (await exec('UPDATE sample_setups SET lease_until = ? WHERE id = ? AND (lease_until IS NULL OR lease_until < ?)', until, id, now)) === 1;
  }

  async releaseSampleLease(id: string) {
    await exec('UPDATE sample_setups SET lease_until = NULL WHERE id = ?', id);
  }

  async recordSample(s: NewSample) {
    const id = s.id ?? newId();
    const createdAt = s.createdAt ?? this.now().toISOString();
    await q(
      `INSERT INTO sample_setups (id, project_key, page_id, created_at, details_json) VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE page_id = VALUES(page_id), details_json = VALUES(details_json)`,
      id, s.projectKey, s.pageId, createdAt, s.details === undefined ? null : JSON.stringify(s.details),
    );
    const stored = await this.getSample(s.projectKey);
    if (!stored) throw new StoreError('NOT_FOUND', `Sample for ${s.projectKey} not found after upsert`);
    return stored;
  }

  async getSample(projectKey?: string) {
    const rows = projectKey
      ? await q('SELECT * FROM sample_setups WHERE project_key = ? ORDER BY created_at DESC, id DESC LIMIT 1', projectKey)
      : await q('SELECT * FROM sample_setups ORDER BY created_at DESC, id DESC LIMIT 1');
    const r = rows[0];
    return r
      ? { id: r.id, projectKey: r.project_key, pageId: r.page_id, createdAt: r.created_at, details: r.details_json == null ? undefined : parse(r.details_json) }
      : null;
  }

  async listSamples() {
    const rows = await q('SELECT * FROM sample_setups ORDER BY created_at DESC, id DESC LIMIT 50');
    return rows.map((r: any) => ({
      id: r.id, projectKey: r.project_key, pageId: r.page_id, createdAt: r.created_at, details: r.details_json == null ? undefined : parse(r.details_json),
    }));
  }

  async purgeStagings(days: number) {
    const cut = cutoffIso(this.now(), days);
    const old = await q('SELECT policy_id, version FROM stagings WHERE staged_at < ? LIMIT 200', cut);
    if (old.length === 0) return 0;
    // Notices first: a failure leaves the stagings for the next run, never orphaned notices. Never the notices of a
    // (policy, version) a newer staging still holds (task 16p: a reused version number).
    const where = old.map(() => '(policy_id = ? AND version = ?)').join(' OR ');
    await exec(
      `DELETE FROM notices WHERE (${where})
         AND NOT EXISTS (SELECT 1 FROM stagings s WHERE s.policy_id = notices.policy_id AND s.version = notices.version AND s.staged_at >= ?)`,
      ...old.flatMap((r) => [r.policy_id, Number(r.version)]), cut,
    );
    return exec(`DELETE FROM stagings WHERE staged_at < ? AND (${where})`, cut, ...old.flatMap((r) => [r.policy_id, Number(r.version)]));
  }

  async purgeReplays(days = DEFAULT_REPLAY_RETENTION_DAYS) {
    const res = (await sql
      .prepare<any>('DELETE FROM replays WHERE created_at < ?')
      .bindParams(cutoffIso(this.now(), days))
      .execute()) as { rows: { affectedRows?: number } };
    return Number(res.rows?.affectedRows ?? 0);
  }

  async reserveLimit(bucket: string, windowStart: string) {
    await q(
      'INSERT INTO limits (bucket, window_start, `count`) VALUES (?, ?, 1) ON DUPLICATE KEY UPDATE `count` = `count` + 1',
      bucket, windowStart,
    );
    const rows = await q('SELECT `count` AS c FROM limits WHERE bucket = ? AND window_start = ?', bucket, windowStart);
    const n = Number(rows[0]?.c);
    // fail closed: a missing row or unreadable count must not read as "under the limit"
    if (rows.length === 0 || !Number.isFinite(n) || n < 1) throw new StoreError('LIMIT_STATE', 'Limit counter unavailable');
    return n;
  }

  async refundLimit(bucket: string, windowStart: string) {
    await q('UPDATE limits SET `count` = GREATEST(`count` - 1, 0) WHERE bucket = ? AND window_start = ?', bucket, windowStart);
  }

  async createStaging(st: Staging) {
    await q(
      `INSERT INTO stagings (id, policy_id, version, replay_id, staged_by, staged_at, base_page_version, expected_json,
         open_affected_json, changed_rule_ids_json, not_previewed_json, status, published_differs, activated_page_version,
         activated_at, flagged)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      st.id, st.policyId, st.version, nn(st.replayId), st.stagedBy, st.stagedAt, st.basePageVersion, JSON.stringify(st.expected),
      JSON.stringify(st.openAffected), JSON.stringify(st.changedRuleIds), JSON.stringify(st.notPreviewed), st.status,
      nn(st.publishedDiffers), nn(st.activatedPageVersion), nn(st.activatedAt), nn(st.flagged),
    );
  }

  async latestStaging(policyId: string) {
    // A reused number (task 16p) can tie on staged_at and version with the discarded staging: the live one wins.
    const rows = await q(
      "SELECT * FROM stagings WHERE policy_id = ? ORDER BY staged_at DESC, version DESC, (status IN ('staged', 'active')) DESC LIMIT 1",
      policyId,
    );
    return rows[0] ? toStaging(rows[0]) : null;
  }

  async getStaging(id: string) {
    const rows = await q('SELECT * FROM stagings WHERE id = ? LIMIT 1', id);
    return rows[0] ? toStaging(rows[0]) : null;
  }

  async withdrawStaging(id: string) {
    return (await exec("UPDATE stagings SET status = 'withdrawn' WHERE id = ? AND status = 'staged'", id)) > 0;
  }

  async supersedeStagings(policyId: string, exceptId?: string) {
    return exec(
      "UPDATE stagings SET status = 'superseded' WHERE policy_id = ? AND status = 'staged' AND id <> ?",
      policyId, exceptId ?? '',
    );
  }

  async markPublishedDiffers(id: string, pageVersion: number) {
    await exec("UPDATE stagings SET published_differs = ? WHERE id = ? AND status = 'staged'", pageVersion, id);
  }

  async markStagingActive(id: string, pageVersion: number, at: string) {
    const n = await exec(
      "UPDATE stagings SET status = 'active', activated_page_version = ?, activated_at = ? WHERE id = ? AND status = 'staged'",
      pageVersion, at, id,
    );
    return n > 0;
  }

  async incrementStagingFlagged(id: string) {
    await exec('UPDATE stagings SET flagged = COALESCE(flagged, 0) + 1 WHERE id = ?', id);
  }

  async markActiveAfterWithdraw(id: string, pageVersion: number, at: string) {
    const n = await exec(
      "UPDATE stagings SET status = 'active', activated_page_version = ?, activated_at = ?, unstaged_late = 1 WHERE id = ? AND status = 'withdrawn'",
      pageVersion, at, id,
    );
    return n > 0;
  }

  async setStagingUnchecked(id: string, unchecked: number) {
    await exec('UPDATE stagings SET unchecked = ?, flagging_since = NULL WHERE id = ?', unchecked, id);
  }

  async markStagingFlagging(id: string, at: string) {
    await exec('UPDATE stagings SET flagging_since = ?, unchecked = NULL WHERE id = ?', at, id);
  }

  async retireStagedRules(policyId: string, exceptVersion?: number) {
    return exec(
      "UPDATE rules SET status = 'retired' WHERE policy_id = ? AND status = 'staged' AND version <> ?",
      policyId, exceptVersion ?? -1,
    );
  }

  /**
   * INSERT IGNORE on the (policy, version, issue) primary key: only the first claim inserts a row. Otherwise one
   * conditional UPDATE takes over a claim that never got its comment and is older than `staleBefore`.
   */
  async claimNotice(policyId: string, version: number, issueKey: string, staleBefore: string) {
    const at = this.now().toISOString();
    const n = await exec(
      'INSERT IGNORE INTO notices (policy_id, version, issue_key, created_at) VALUES (?, ?, ?, ?)',
      policyId, version, issueKey, at,
    );
    if (n > 0) return true;
    const taken = await exec(
      'UPDATE notices SET created_at = ? WHERE policy_id = ? AND version = ? AND issue_key = ? AND commented_at IS NULL AND created_at < ?',
      at, policyId, version, issueKey, staleBefore,
    );
    return taken > 0;
  }

  async markNoticeCommented(policyId: string, version: number, issueKey: string) {
    await exec(
      'UPDATE notices SET commented_at = ? WHERE policy_id = ? AND version = ? AND issue_key = ?',
      this.now().toISOString(), policyId, version, issueKey,
    );
  }

  async releaseNotice(policyId: string, version: number, issueKey: string) {
    await exec('DELETE FROM notices WHERE policy_id = ? AND version = ? AND issue_key = ?', policyId, version, issueKey);
  }

  async purgeLimits(olderThanDays: number) {
    return exec('DELETE FROM limits WHERE window_start < ?', cutoffIso(this.now(), olderThanDays));
  }

  /** INSERT IGNORE on the UNIQUE account_id: a second answer from the same account changes nothing (affected 0). */
  async saveFeedback(f: Feedback) {
    const n = await exec(
      'INSERT IGNORE INTO feedback (id, account_id, answer, comment, may_quote, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      f.id, f.accountId, f.answer, nn(f.comment), f.mayQuote, f.createdAt,
    );
    return n > 0;
  }

  async hasFeedback(accountId: string) {
    const rows = await q('SELECT id FROM feedback WHERE account_id = ? LIMIT 1', accountId);
    return rows.length > 0;
  }

  async countFeedback() {
    const rows = await q("SELECT COUNT(*) AS n FROM feedback WHERE answer <> 'dismissed'");
    return Number(rows[0]?.n ?? 0);
  }
}
