import { RuleSchema, type Rule } from '../domain/rules';
import {
  DEFAULT_REPLAY_RETENTION_DAYS, cutoffIso, newId,
  type Clock, type Decision, type DecisionFilter, type NewReplay, type NewSample, type Policy, type PolicyVersion,
  type Replay, type ReplayPatch, type Repo, type RuleMeta, type RuleStatus, type SampleSetup, type StoredDecision, type StoredRule,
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
  constructor(private now: Clock = () => new Date()) {}

  async upsertPolicy(p: Policy) {
    const existing = [...this.policies.values()].find((x) => x.pageId === p.pageId);
    if (existing && existing.id !== p.id) this.policies.delete(existing.id);
    this.policies.set(p.id, { ...p });
  }
  async getPolicyByPage(pageId: string) {
    const p = [...this.policies.values()].find((x) => x.pageId === pageId);
    return p ? { ...p } : null;
  }
  async saveVersion(v: PolicyVersion) {
    this.versions = this.versions.filter((x) => !(x.policyId === v.policyId && x.version === v.version));
    this.versions.push(clone(v));
  }
  async saveRules(rules: Rule[], meta: RuleMeta = {}) {
    for (const r of rules) {
      const key = `${r.id}@${r.version}`;
      const prev = this.rules.get(key);
      this.rules.set(key, { ...prev, json: JSON.stringify(r), createdBy: meta.createdBy ?? prev?.createdBy });
    }
  }
  async listRules(policyId: string, status?: RuleStatus): Promise<StoredRule[]> {
    return [...this.rules.values()]
      .map((e) => ({ ...RuleSchema.parse(JSON.parse(e.json)), createdBy: e.createdBy, approvedBy: e.approvedBy, approvedAt: e.approvedAt }))
      .filter((r) => r.policyId === policyId && (!status || r.status === status));
  }
  async activateStaged(policyId: string, pageVersion: number, approvedBy?: string) {
    const pv = this.versions.find((v) => v.policyId === policyId && v.pageVersion === pageVersion);
    if (!pv) throw new Error(`No policy version for policy ${policyId} page version ${pageVersion}`);
    const entries = [...this.rules.entries()]
      .map(([k, e]) => ({ k, e, r: JSON.parse(e.json) as Rule }))
      .filter((x) => x.r.policyId === policyId);
    const staged = entries.filter((x) => x.r.status === 'staged' && x.r.version === pv.version);
    if (staged.length === 0) throw new Error(`No staged rules for policy ${policyId} version ${pv.version}`);
    const active = entries.filter((x) => x.r.status === 'active');
    const at = this.now().toISOString();
    for (const x of active) this.rules.set(x.k, { ...x.e, json: JSON.stringify({ ...x.r, status: 'retired' }) });
    for (const x of staged) {
      this.rules.set(x.k, { ...x.e, json: JSON.stringify({ ...x.r, status: 'active' }), approvedAt: at, approvedBy });
    }
    return { activated: staged.length, retired: active.length };
  }
  async logDecision(d: Decision) {
    const id = d.id ?? newId();
    this.decisions.push(clone({ ...d, id }));
    return id;
  }
  async listDecisions(f: DecisionFilter = {}) {
    const out = this.decisions
      .filter((d) => (!f.policyId || d.policyId === f.policyId) && (!f.issueKey || d.issueKey === f.issueKey)
        && (!f.ruleId || d.ruleId === f.ruleId) && (!f.result || d.result === f.result))
      .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
    return clone(f.limit ? out.slice(0, f.limit) : out);
  }
  async createReplay(r: NewReplay) {
    const full: Replay = { status: 'queued', progress: 0, createdAt: this.now().toISOString(), ...r };
    this.replays.set(full.id, clone(full));
    return full;
  }
  async updateReplay(id: string, patch: ReplayPatch) {
    const r = this.replays.get(id);
    if (!r) throw new Error(`Replay ${id} not found`);
    this.replays.set(id, clone({ ...r, ...patch }));
  }
  async getReplay(id: string) {
    const r = this.replays.get(id);
    return r ? clone(r) : null;
  }
  async recordSample(s: NewSample) {
    const full: SampleSetup = { id: newId(), createdAt: this.now().toISOString(), ...s };
    this.samples.push(clone(full));
    return full;
  }
  async getSample(projectKey?: string) {
    const l = this.samples
      .filter((s) => !projectKey || s.projectKey === projectKey)
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
    return l[0] ? clone(l[0]) : null;
  }
  async purgeReplays(days = DEFAULT_REPLAY_RETENTION_DAYS) {
    const cut = cutoffIso(this.now(), days);
    let n = 0;
    for (const [id, r] of this.replays) {
      if (r.createdAt < cut) { this.replays.delete(id); n++; }
    }
    return n;
  }
}
