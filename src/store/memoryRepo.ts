import type { WorkflowTransition } from '../domain/enforcement';
import { RuleSchema, type Rule } from '../domain/rules';
import {
  DEFAULT_REPLAY_RETENTION_DAYS, MAX_POLICIES_LISTED, capEvidence, MAX_POLICIES_QUERY, StoreError, assertRuleCap, cutoffIso, newId, normalizeLimit, ruleKey,
  rawProjectKey, warnUnreadableProject,
  type ActiveRules, type Clock, type PolicyStats, type Decision, type DecisionResult, type InvalidRuleRow, type DecisionFilter, type NewReplay, type NewSample, type Policy, type PolicyVersion,
  type Feedback, type Replay, type ReplayPatch, type Repo, type RuleMeta, type RuleStatus, type SampleSetup, type Staging, type StoredDecision, type StoredRule,
} from './repo';

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/** In-memory Repo for tests; mirrors SqlRepo semantics (JSON round-trip, RuleSchema on read). */
export class MemoryRepo implements Repo {
  private policies = new Map<string, Policy>();
  private versions: PolicyVersion[] = [];
  private rules = new Map<string, { json: string; createdBy?: string; approvedBy?: string; approvedAt?: string }>();
  private decisions: StoredDecision[] = [];
  private replays = new Map<string, Replay>();
  private samples: SampleSetup[] = [];
  private limits = new Map<string, number>();
  private feedback: Feedback[] = [];
  private stagings: Staging[] = [];
  private notices = new Map<string, { createdAt: string; commentedAt?: string }>();
  constructor(private now: Clock = () => new Date()) {}

  async upsertPolicy(p: Policy) {
    const existing = [...this.policies.values()].find((x) => x.pageId === p.pageId);
    if (existing) {
      if (p.projectKey !== undefined && existing.projectKey !== undefined && existing.projectKey !== p.projectKey) {
        throw new StoreError('POLICY_LINKED', 'Policy is linked to another project');
      }
      const updated: Policy = {
        ...existing, title: p.title, spaceKey: p.spaceKey, currentVersion: p.currentVersion, ownerAccountId: p.ownerAccountId,
        ...(p.projectKey !== undefined ? { projectKey: p.projectKey } : {}),
      };
      this.policies.set(existing.id, updated);
      return { ...updated };
    }
    if (this.policies.has(p.id)) throw new StoreError('POLICY_CONFLICT', `Policy id ${p.id} already belongs to a different page`);
    this.policies.set(p.id, { ...p });
    return { ...p };
  }
  async getPolicyByPage(pageId: string) {
    const p = [...this.policies.values()].find((x) => x.pageId === pageId);
    return p ? { ...p } : null;
  }
  async getPolicy(id: string) {
    const p = this.policies.get(id);
    return p ? { ...p } : null;
  }
  async getVersion(policyId: string, version: number) {
    const v = this.versions.find((x) => x.policyId === policyId && x.version === version);
    return v ? clone(v) : null;
  }
  async saveVersion(v: PolicyVersion) {
    // Mirrors SQL ON DUPLICATE KEY UPDATE on (policy_id, version): the original id is kept.
    const i = this.versions.findIndex((x) => x.policyId === v.policyId && x.version === v.version);
    if (i >= 0) this.versions[i] = clone({ ...v, id: this.versions[i].id });
    else this.versions.push(clone(v));
  }
  async createVersion(v: PolicyVersion) {
    if (this.versions.some((x) => x.policyId === v.policyId && x.version === v.version)) {
      throw new StoreError('DUPLICATE', `Policy ${v.policyId} already has version ${v.version}`);
    }
    this.versions.push(clone(v));
  }
  async deleteVersion(policyId: string, version: number) {
    const i = this.versions.findIndex((x) => x.policyId === policyId && x.version === version);
    if (i >= 0) this.versions.splice(i, 1);
  }
  async reclaimVersion(policyId: string, version: number, versionRowId: string, stagingId: string) {
    // Mirrors SqlRepo: the staging renumbered first, then the guarded delete; put back when the delete refuses.
    const st = this.stagings.find((s) => s.id === stagingId && s.policyId === policyId && s.version === version && (s.status === 'withdrawn' || s.status === 'superseded'));
    if (st) st.version = -version;
    const refuse = () => {
      if (st && st.version === -version) st.version = version;
      return false;
    };
    const i = this.versions.findIndex((x) => x.id === versionRowId && x.policyId === policyId && x.version === version && x.pageVersion === 0);
    if (i < 0) return refuse();
    const mine = this.entriesOf(policyId).filter((x) => x.r.version === version);
    if (mine.some((x) => x.r.status !== 'retired')) return refuse();
    if (this.stagings.some((s) => s.policyId === policyId && s.version === version && (s.status === 'staged' || s.status === 'active'))) return refuse();
    if (this.decisions.some((d) => d.policyId === policyId && (d.policyVersion === version || d.ruleVersion === version))) return refuse();
    if ([...this.notices.keys()].some((k) => k.startsWith(`${policyId}|${version}|`))) return refuse();
    this.versions.splice(i, 1);
    for (const x of mine) this.rules.delete(x.k);
    return true;
  }
  async stampVersion(policyId: string, version: number, versionRowId: string, fromPageVersion: number, toPageVersion: number) {
    const v = this.versions.find((x) => x.id === versionRowId && x.policyId === policyId && x.version === version && x.pageVersion === fromPageVersion);
    if (!v) return false;
    v.pageVersion = toPageVersion;
    return true;
  }
  async latestVersion(policyId: string) {
    return this.versions.filter((x) => x.policyId === policyId).reduce((m, x) => Math.max(m, x.version), 0);
  }
  async saveRules(rules: Rule[], meta: RuleMeta = {}) {
    const existing = [...this.rules.values()].map((e) => JSON.parse(e.json) as Rule).map((r) => ruleKey(r.policyId, r.version, r.id));
    assertRuleCap(existing, rules);
    for (const r of rules) {
      const key = `${r.id}@${r.version}`;
      const prev = this.rules.get(key);
      this.rules.set(key, { ...prev, json: JSON.stringify(r), createdBy: meta.createdBy ?? prev?.createdBy });
    }
  }
  async listRules(policyId: string, status?: RuleStatus): Promise<StoredRule[]> {
    return [...this.rules.values()]
      .map((e) => ({ ...RuleSchema.parse(JSON.parse(e.json)), createdBy: e.createdBy, approvedBy: e.approvedBy, approvedAt: e.approvedAt }))
      .filter((r) => r.policyId === policyId && (!status || r.status === status))
      .sort((a, b) => a.version - b.version || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }
  async listRulesForPolicies(policyIds: string[], status?: RuleStatus): Promise<StoredRule[]> {
    const ids = new Set(policyIds.slice(0, MAX_POLICIES_QUERY));
    const out: StoredRule[] = [];
    for (const id of [...ids].sort()) out.push(...(await this.listRules(id, status)));
    return out;
  }
  async getVersions(keys: { policyId: string; version: number }[]): Promise<PolicyVersion[]> {
    const want = new Set(keys.slice(0, MAX_POLICIES_QUERY).map((k) => `${k.policyId}|${k.version}`));
    return this.versions.filter((v) => want.has(`${v.policyId}|${v.version}`)).map((v) => clone(v));
  }
  async listActiveRulesForProject(projectKey: string): Promise<ActiveRules> {
    const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
    const rules: StoredRule[] = [];
    const invalid: InvalidRuleRow[] = [];
    for (const [k, e] of this.rules) {
      const at = k.lastIndexOf('@');
      const id = k.slice(0, at);
      const version = Number(k.slice(at + 1));
      let raw: Record<string, unknown> | undefined;
      try {
        raw = JSON.parse(e.json);
      } catch {
        raw = undefined;
      }
      if (raw && raw.status !== 'active') continue;
      const parsed = raw ? RuleSchema.safeParse(raw) : undefined;
      if (parsed?.success) {
        if (parsed.data.scope.projectKey === projectKey) {
          rules.push({ ...parsed.data, createdBy: e.createdBy, approvedBy: e.approvedBy, approvedAt: e.approvedAt });
        }
        continue;
      }
      const pk = rawProjectKey(raw?.scope);
      if (pk !== undefined && pk !== projectKey) continue;
      const policyId = typeof raw?.policyId === 'string' ? raw.policyId : '';
      if (pk === undefined) warnUnreadableProject(id, version);
      invalid.push(pk === undefined ? { id, policyId, version } : { id, policyId, version, projectKey: pk });
    }
    rules.sort((a, b) => cmp(a.policyId, b.policyId) || a.version - b.version || cmp(a.id, b.id));
    invalid.sort((a, b) => cmp(a.policyId, b.policyId) || a.version - b.version || cmp(a.id, b.id));
    return { rules, invalid };
  }
  async countActiveRules() {
    let n = 0;
    for (const e of this.rules.values()) {
      try {
        if ((JSON.parse(e.json) as Rule).status === 'active') n++;
      } catch {
        // unreadable row: not counted
      }
    }
    return n;
  }

  /** Test hook: overwrite the stored JSON of a rule row (simulates a corrupt row). */
  corruptRule(id: string, version: number, json: string) {
    const e = this.rules.get(`${id}@${version}`);
    if (!e) throw new StoreError('NOT_FOUND', `Rule ${id}@${version} not found`);
    this.rules.set(`${id}@${version}`, { ...e, json });
  }
  async stageRules(policyId: string, version: number, ruleIds: string[], approvedBy?: string) {
    const ids = new Set(ruleIds);
    let n = 0;
    for (const [k, e] of this.rules) {
      let r: Rule;
      try {
        r = JSON.parse(e.json) as Rule;
      } catch {
        continue; // unreadable row: never staged
      }
      if (r.policyId !== policyId || r.version !== version || r.status !== 'draft' || !ids.has(r.id)) continue;
      this.rules.set(k, { ...e, json: JSON.stringify({ ...r, status: 'staged' }), approvedBy: approvedBy ?? e.approvedBy });
      n++;
    }
    return n;
  }

  async activateDrafts(policyId: string, version: number, ruleIds: string[], approvedBy?: string) {
    const ids = new Set(ruleIds);
    const entries = this.entriesOf(policyId);
    const drafts = entries.filter((x) => x.r.status === 'draft' && x.r.version === version && ids.has(x.r.id));
    if (drafts.length === 0) return { activated: 0, retired: 0 };
    const others = entries.filter((x) => x.r.status === 'active' && x.r.version !== version);
    const at = this.now().toISOString();
    for (const x of others) this.rules.set(x.k, { ...x.e, json: JSON.stringify({ ...x.r, status: 'retired' }) });
    for (const x of drafts) {
      this.rules.set(x.k, { ...x.e, json: JSON.stringify({ ...x.r, status: 'active' }), approvedAt: at, approvedBy: approvedBy ?? x.e.approvedBy });
    }
    return { activated: drafts.length, retired: others.length };
  }

  async activateStaged(policyId: string, pageVersion: number, approvedBy?: string) {
    const pv = this.versions
      .filter((v) => v.policyId === policyId && v.pageVersion === pageVersion)
      .sort((a, b) => b.version - a.version)[0];
    if (!pv) throw new StoreError('NOT_FOUND', `No policy version for policy ${policyId} page version ${pageVersion}`);
    const entries = this.entriesOf(policyId);
    const staged = entries.filter((x) => x.r.status === 'staged' && x.r.version === pv.version);
    if (staged.length === 0) throw new StoreError('NO_STAGED', `No staged rules for policy ${policyId} version ${pv.version}`);
    // Actives of other versions retire; actives of the staged version itself stay (they are the same version).
    const active = entries.filter((x) => x.r.status === 'active' && x.r.version !== pv.version);
    const at = this.now().toISOString();
    for (const x of active) this.rules.set(x.k, { ...x.e, json: JSON.stringify({ ...x.r, status: 'retired' }) });
    for (const x of staged) {
      this.rules.set(x.k, { ...x.e, json: JSON.stringify({ ...x.r, status: 'active' }), approvedAt: at, approvedBy: approvedBy ?? x.e.approvedBy });
    }
    return { activated: staged.length, retired: active.length };
  }

  async writeDraft(r: Rule) {
    const key = `${r.id}@${r.version}`;
    const e = this.rules.get(key);
    if (!e) return false;
    let stored: Rule;
    try {
      stored = JSON.parse(e.json) as Rule;
    } catch {
      return false;
    }
    if (stored.policyId !== r.policyId || stored.status !== 'draft') return false;
    this.rules.set(key, { ...e, json: JSON.stringify(r) });
    return true;
  }

  /** Readable rule rows of one policy (unreadable rows are skipped, never changed). */
  private entriesOf(policyId: string) {
    const out: { k: string; e: { json: string; createdBy?: string; approvedBy?: string; approvedAt?: string }; r: Rule }[] = [];
    for (const [k, e] of this.rules) {
      try {
        const r = JSON.parse(e.json) as Rule;
        if (r.policyId === policyId) out.push({ k, e, r });
      } catch {
        // unreadable row
      }
    }
    return out;
  }

  async logDecision(d: Decision) {
    const id = d.id ?? newId();
    if (this.decisions.some((x) => x.id === id)) throw new StoreError('DUPLICATE', `Decision ${id} already exists`);
    this.decisions.push(clone({ ...d, id, evidence: capEvidence(d.evidence) }));
    return id;
  }
  async listDecisions(f: DecisionFilter = {}) {
    const out = this.decisions
      .filter((d) => (!f.policyId || d.policyId === f.policyId) && (!f.issueKey || d.issueKey === f.issueKey)
        && (!f.policyIds || (d.policyId ? f.policyIds.slice(0, MAX_POLICIES_QUERY).includes(d.policyId) : !!f.orNoPolicy))
        && (!f.ruleId || d.ruleId === f.ruleId) && (!f.result || d.result === f.result)
        && (!f.from || d.at >= f.from) && (!f.to || d.at < f.to)
        && (!f.before || d.at < f.before.at || (d.at === f.before.at && d.id < f.before.id)))
      .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
    return clone(out.slice(0, normalizeLimit(f.limit)));
  }
  async listActivity(f: { policyIds: string[]; results: DecisionResult[]; from: string; limit?: number }) {
    const ids = new Set(f.policyIds.slice(0, MAX_POLICIES_QUERY));
    const results = new Set(f.results);
    return this.decisions
      .filter((d) => !!d.policyId && ids.has(d.policyId) && results.has(d.result) && d.at >= f.from)
      .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
      .slice(0, normalizeLimit(f.limit))
      .map((d) => ({ issueKey: d.issueKey, policyId: d.policyId!, result: d.result, at: d.at }));
  }
  async listPolicies(limit = MAX_POLICIES_LISTED) {
    const n = Math.max(1, Math.min(Math.trunc(Number.isFinite(limit) ? limit : MAX_POLICIES_LISTED), MAX_POLICIES_QUERY));
    return [...this.policies.values()]
      .sort((a, b) => (a.title < b.title ? -1 : a.title > b.title ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .slice(0, n)
      .map((p) => ({ ...p }));
  }
  async policyStats(since: string) {
    const out: Record<string, PolicyStats> = {};
    const at = (id: string) => (out[id] ??= { activeRules: 0, activeVersion: null, latestVersion: 0, lastChange: null, decisions: 0 });
    const later = (a: string | null, b?: string) => (b && (a === null || b > a) ? b : a);
    for (const e of this.rules.values()) {
      let r: Rule;
      try {
        r = JSON.parse(e.json) as Rule;
      } catch {
        continue;
      }
      if (r.status !== 'active') continue;
      const s = at(r.policyId);
      s.activeRules++;
      s.activeVersion = Math.max(s.activeVersion ?? 0, r.version);
      s.lastChange = later(s.lastChange, e.approvedAt);
    }
    for (const v of this.versions) {
      const s = at(v.policyId);
      s.latestVersion = Math.max(s.latestVersion, v.version);
      s.lastChange = later(s.lastChange, v.publishedAt);
    }
    for (const d of this.decisions) if (d.policyId && d.at >= since) at(d.policyId).decisions++;
    return out;
  }
  async findRule(id: string) {
    let best: StoredRule | null = null;
    for (const e of this.rules.values()) {
      const parsed = (() => {
        try {
          return RuleSchema.safeParse(JSON.parse(e.json));
        } catch {
          return undefined;
        }
      })();
      if (!parsed?.success || parsed.data.id !== id) continue;
      if (!best || parsed.data.version > best.version) {
        best = { ...parsed.data, createdBy: e.createdBy, approvedBy: e.approvedBy, approvedAt: e.approvedAt };
      }
    }
    return best;
  }
  async createReplay(r: NewReplay) {
    const base: Replay = { status: 'queued', progress: 0, createdAt: this.now().toISOString(), ...r };
    const full: Replay = { ...base, updatedAt: base.createdAt };
    this.replays.set(full.id, clone(full));
    return full;
  }
  async latestReplayFor(createdBy: string, inputHash: string) {
    const mine = [...this.replays.values()].filter((r) => r.createdBy === createdBy && r.inputHash === inputHash);
    mine.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return mine[0] ? clone(mine[0]) : null;
  }
  async updateReplay(id: string, patch: ReplayPatch) {
    const r = this.replays.get(id);
    if (!r) throw new StoreError('NOT_FOUND', `Replay ${id} not found`);
    this.replays.set(id, clone({ ...r, ...patch, updatedAt: this.now().toISOString() }));
  }
  async claimReplay(id: string, staleBefore: string) {
    const r = this.replays.get(id);
    if (!r) return false;
    const last = r.updatedAt ?? r.createdAt;
    if (!(r.status === 'queued' || (r.status === 'running' && last < staleBefore))) return false;
    this.replays.set(id, clone({ ...r, status: 'running', progress: 0, updatedAt: this.now().toISOString() }));
    return true;
  }
  async getReplay(id: string) {
    const r = this.replays.get(id);
    return r ? clone(r) : null;
  }
  private leases = new Map<string, string>();
  private workflows = new Map<string, { json: string; at: string }>();
  async getWorkflowCache(projectKey: string, notBefore: string) {
    const c = this.workflows.get(projectKey);
    return c && c.at >= notBefore ? (JSON.parse(c.json) as WorkflowTransition[]) : null;
  }
  async putWorkflowCache(projectKey: string, transitions: WorkflowTransition[], at: string) {
    this.workflows.set(projectKey, { json: JSON.stringify(transitions), at });
  }
  async clearWorkflowCache(projectKey: string) {
    this.workflows.delete(projectKey);
  }
  async claimSampleLease(id: string, until: string, now: string) {
    const cur = this.leases.get(id);
    if (cur !== undefined && !(cur < now)) return false;
    this.leases.set(id, until);
    return true;
  }
  async releaseSampleLease(id: string) {
    this.leases.delete(id);
  }
  async recordSample(s: NewSample) {
    const i = this.samples.findIndex((x) => x.projectKey === s.projectKey);
    if (i >= 0) {
      const updated: SampleSetup = { ...this.samples[i], pageId: s.pageId, details: s.details };
      this.samples[i] = clone(updated);
      return clone(updated);
    }
    const full: SampleSetup = { id: newId(), createdAt: this.now().toISOString(), ...s };
    this.samples.push(clone(full));
    return full;
  }
  async getSample(projectKey?: string) {
    const l = this.samples
      .filter((s) => !projectKey || s.projectKey === projectKey)
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : a.id < b.id ? 1 : -1));
    return l[0] ? clone(l[0]) : null;
  }
  async listSamples() {
    return this.samples
      .slice()
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : a.id < b.id ? 1 : -1))
      .slice(0, 50)
      .map(clone);
  }
  async purgeStagings(days: number) {
    const cut = cutoffIso(this.now(), days);
    const old = this.stagings.filter((x) => x.stagedAt < cut);
    const held = (st: Staging) => this.stagings.some((x) => x.policyId === st.policyId && x.version === st.version && x.stagedAt >= cut);
    for (const st of old) {
      if (held(st)) continue; // a newer staging holds this (policy, version): its notices stay
      for (const k of [...this.notices.keys()]) if (k.startsWith(`${st.policyId}|${st.version}|`)) this.notices.delete(k);
    }
    this.stagings = this.stagings.filter((x) => x.stagedAt >= cut);
    return old.length;
  }
  async purgeReplays(days = DEFAULT_REPLAY_RETENTION_DAYS) {
    const cut = cutoffIso(this.now(), days);
    let n = 0;
    for (const [id, r] of this.replays) {
      if (r.createdAt < cut) { this.replays.delete(id); n++; }
    }
    return n;
  }
  async reserveLimit(bucket: string, windowStart: string) {
    const k = `${bucket}|${windowStart}`;
    const n = (this.limits.get(k) ?? 0) + 1;
    this.limits.set(k, n);
    return n;
  }
  async refundLimit(bucket: string, windowStart: string) {
    const k = `${bucket}|${windowStart}`;
    const n = this.limits.get(k);
    if (n !== undefined) this.limits.set(k, Math.max(n - 1, 0));
  }
  async createStaging(st: Staging) {
    if (this.stagings.some((x) => x.id === st.id)) throw new StoreError('DUPLICATE', `Staging ${st.id} already exists`);
    this.stagings.push(clone(st));
  }
  async latestStaging(policyId: string) {
    const mine = this.stagings.filter((x) => x.policyId === policyId);
    const live = (s: Staging) => (s.status === 'staged' || s.status === 'active' ? 1 : 0);
    mine.sort((a, b) => (a.stagedAt < b.stagedAt ? 1 : a.stagedAt > b.stagedAt ? -1 : b.version - a.version || live(b) - live(a)));
    return mine[0] ? clone(mine[0]) : null;
  }
  async getStaging(id: string) {
    const x = this.stagings.find((y) => y.id === id);
    return x ? clone(x) : null;
  }
  async withdrawStaging(id: string) {
    const x = this.stagings.find((y) => y.id === id && y.status === 'staged');
    if (!x) return false;
    x.status = 'withdrawn';
    return true;
  }
  async supersedeStagings(policyId: string, exceptId?: string) {
    let n = 0;
    for (const x of this.stagings) {
      if (x.policyId === policyId && x.status === 'staged' && x.id !== exceptId) {
        x.status = 'superseded';
        n++;
      }
    }
    return n;
  }
  async markPublishedDiffers(id: string, pageVersion: number) {
    const x = this.stagings.find((y) => y.id === id && y.status === 'staged');
    if (x) x.publishedDiffers = pageVersion;
  }
  async markStagingActive(id: string, pageVersion: number, at: string) {
    const x = this.stagings.find((y) => y.id === id && y.status === 'staged');
    if (!x) return false;
    Object.assign(x, { status: 'active', activatedPageVersion: pageVersion, activatedAt: at });
    return true;
  }
  async incrementStagingFlagged(id: string) {
    const x = this.stagings.find((y) => y.id === id);
    if (x) x.flagged = (x.flagged ?? 0) + 1;
  }
  async markActiveAfterWithdraw(id: string, pageVersion: number, at: string) {
    const x = this.stagings.find((y) => y.id === id && y.status === 'withdrawn');
    if (!x) return false;
    Object.assign(x, { status: 'active', activatedPageVersion: pageVersion, activatedAt: at, unstagedLate: true });
    return true;
  }
  async setStagingUnchecked(id: string, unchecked: number) {
    const x = this.stagings.find((y) => y.id === id);
    if (x) {
      x.unchecked = unchecked;
      delete x.flaggingSince;
    }
  }
  async markStagingFlagging(id: string, at: string) {
    const x = this.stagings.find((y) => y.id === id);
    if (x) {
      x.flaggingSince = at;
      delete x.unchecked;
    }
  }
  async retireStagedRules(policyId: string, exceptVersion?: number) {
    let n = 0;
    for (const x of this.entriesOf(policyId)) {
      if (x.r.status !== 'staged' || x.r.version === exceptVersion) continue;
      this.rules.set(x.k, { ...x.e, json: JSON.stringify({ ...x.r, status: 'retired' }) });
      n++;
    }
    return n;
  }
  async claimNotice(policyId: string, version: number, issueKey: string, staleBefore: string) {
    const k = `${policyId}|${version}|${issueKey}`;
    const at = this.now().toISOString();
    const cur = this.notices.get(k);
    if (!cur) {
      this.notices.set(k, { createdAt: at });
      return true;
    }
    if (cur.commentedAt || cur.createdAt >= staleBefore) return false;
    this.notices.set(k, { createdAt: at }); // a killed run's claim: taken over
    return true;
  }
  async markNoticeCommented(policyId: string, version: number, issueKey: string) {
    const k = `${policyId}|${version}|${issueKey}`;
    const cur = this.notices.get(k);
    if (cur) cur.commentedAt = this.now().toISOString();
  }
  async releaseNotice(policyId: string, version: number, issueKey: string) {
    this.notices.delete(`${policyId}|${version}|${issueKey}`);
  }
  async purgeLimits(olderThanDays: number) {
    const cut = cutoffIso(this.now(), olderThanDays);
    let n = 0;
    for (const k of [...this.limits.keys()]) {
      const windowStart = k.slice(k.lastIndexOf('|') + 1);
      if (windowStart < cut) {
        this.limits.delete(k);
        n++;
      }
    }
    return n;
  }
  /** Test helper: the limiter counters as `bucket|windowStart` keys. */
  limitKeys(): string[] {
    return [...this.limits.keys()];
  }
  async saveFeedback(f: Feedback) {
    if (this.feedback.some((x) => x.accountId === f.accountId)) return false;
    this.feedback.push(clone(f));
    return true;
  }
  async hasFeedback(accountId: string) {
    return this.feedback.some((x) => x.accountId === accountId);
  }
  async countFeedback() {
    return this.feedback.filter((x) => x.answer !== 'dismissed').length;
  }
  /** Test helper: the stored feedback rows. */
  feedbackRows(): Feedback[] {
    return clone(this.feedback);
  }
}
