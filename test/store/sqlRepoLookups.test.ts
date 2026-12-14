import { beforeEach, describe, expect, it, vi } from 'vitest';

const executed: { query: string; params: unknown[] }[] = [];
let selectRows: unknown[] = [];
let affected = 1;

vi.mock('@forge/sql', () => ({
  migrationRunner: { enqueue: () => ({ run: async () => {} }) },
  sql: {
    prepare: (query: string) => ({
      bindParams: (...params: unknown[]) => ({
        execute: async () => {
          executed.push({ query, params });
          return { rows: query.trim().startsWith('SELECT') ? selectRows : { affectedRows: affected } };
        },
      }),
    }),
  },
}));

import { SqlRepo } from '../../src/store/sqlRepo';

const ruleRow = (id: string, projectKey: string, policyId = 'p1') => ({
  id, version: 1, policy_id: policyId, status: 'active', sentence_ids: '["s1"]',
  scope_json: JSON.stringify({ projectKey, transitionId: '31', transitionName: 'Done', toStatusId: '10001' }),
  conditions_json: '[]', exceptions_json: '[]',
  requirement_json: JSON.stringify({ type: 'approval', group: 'finance', minCount: 1, timing: 'before_transition' }),
  created_by: null, approved_by: 'acc', approved_at: '2026-01-01T00:00:00.000Z',
});

beforeEach(() => {
  executed.length = 0;
  selectRows = [];
  affected = 1;
});

describe('SqlRepo replays (Task 12)', () => {
  it('createReplay writes created_by and input_json; getReplay reads them back', async () => {
    await new SqlRepo(() => new Date('2026-12-01T00:00:00.000Z')).createReplay({
      id: 'rp1', policyId: 'p1', fromVersion: 2, draftHash: 'h', windowStart: 'a', windowEnd: 'b', createdBy: 'acc-lead', input: { jql: 'x' },
      inputHash: 'HASH',
    });
    expect(executed[0].query).toContain('created_by, input_json, updated_at, input_hash');
    expect(executed[0].params.slice(-4)).toEqual(['acc-lead', JSON.stringify({ jql: 'x' }), '2026-12-01T00:00:00.000Z', 'HASH']);
    selectRows = [{
      id: 'rp1', policy_id: 'p1', from_version: 2, draft_hash: 'h', window_start: 'a', window_end: 'b', status: 'queued', progress: 0,
      result_json: null, created_at: 'c', created_by: 'acc-lead', input_json: '{"jql":"x"}',
    }];
    expect(await new SqlRepo().getReplay('rp1')).toMatchObject({ createdBy: 'acc-lead', input: { jql: 'x' }, status: 'queued' });
    selectRows = [{ ...selectRows[0] as object, created_by: null, input_json: null }];
    const old = await new SqlRepo().getReplay('rp1');
    expect(old).not.toHaveProperty('createdBy');
    expect(old).not.toHaveProperty('input');
    expect(old).not.toHaveProperty('updatedAt');
  });

  it('updateReplay stamps updated_at; claimReplay is one conditional update (queued, or running and stale)', async () => {
    const repo = new SqlRepo(() => new Date('2026-12-01T00:20:00.000Z'));
    selectRows = [{ id: 'rp1' }];
    await repo.updateReplay('rp1', { progress: 40 });
    expect(executed[1].query).toBe('UPDATE replays SET progress = ?, updated_at = ? WHERE id = ?');
    expect(executed[1].params).toEqual([40, '2026-12-01T00:20:00.000Z', 'rp1']);
    executed.length = 0;
    affected = 1;
    expect(await repo.claimReplay('rp1', '2026-12-01T00:04:00.000Z')).toBe(true);
    expect(executed).toHaveLength(1);
    expect(executed[0].query).toContain("SET status = 'running', progress = 0, updated_at = ?");
    expect(executed[0].query).toContain("status = 'queued' OR (status = 'running' AND COALESCE(updated_at, created_at) < ?)");
    expect(executed[0].params).toEqual(['2026-12-01T00:20:00.000Z', 'rp1', '2026-12-01T00:04:00.000Z']);
    affected = 0;
    expect(await repo.claimReplay('rp1', '2026-12-01T00:04:00.000Z')).toBe(false);
  });
});

describe('SqlRepo validator lookups', () => {
  it('listActiveRulesForProject selects active rules and filters by scope.projectKey', async () => {
    selectRows = [ruleRow('a', 'ENG'), ruleRow('b', 'OPS'), ruleRow('c', 'ENG', 'p2')];
    const out = await new SqlRepo().listActiveRulesForProject('ENG');
    expect(out.rules.map((r) => `${r.policyId}/${r.id}`)).toEqual(['p1/a', 'p2/c']);
    expect(out.rules[0].approvedBy).toBe('acc');
    expect(out.invalid).toEqual([]);
    expect(executed[0].query).toContain("WHERE status = 'active'");
    expect(executed[0].query).toContain('ORDER BY policy_id, version, id');
  });

  it('listActiveRulesForProject isolates invalid rows (bad JSON or schema) and reads their projectKey guardedly', async () => {
    selectRows = [
      ruleRow('a', 'ENG'),
      { ...ruleRow('b', 'ENG'), conditions_json: '{oops' },
      { ...ruleRow('c', 'OPS'), requirement_json: 'null' },
      { ...ruleRow('d', 'ENG'), scope_json: '{oops' },
    ];
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const out = await new SqlRepo().listActiveRulesForProject('ENG');
    expect(out.rules.map((r) => r.id)).toEqual(['a']);
    expect(out.invalid).toEqual([
      { id: 'b', policyId: 'p1', version: 1, projectKey: 'ENG' },
      { id: 'd', policyId: 'p1', version: 1 },
    ]);
    // Only the row whose project can't be read is warned about, by id, with no content.
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0].join(' ')).toBe('rules: invalid active rule row with unreadable project: id=d version=1');
    warn.mockRestore();
  });

  it('ensureSchema runs the migrations once per process after a success, and retries after a failure', async () => {
    vi.resetModules();
    let tableCreates = 0;
    let failures = 2; // the statement and its one retry
    vi.doMock('@forge/sql', () => ({
      sql: {
        executeDDL: async (q: string) => {
          if (q.startsWith('CREATE TABLE IF NOT EXISTS __migrations')) {
            tableCreates++;
            if (failures-- > 0) throw new Error('x');
          }
          return { rows: [] };
        },
        prepare: () => ({ bindParams: () => ({ execute: async () => ({ rows: { affectedRows: 1 } }) }) }),
      },
    }));
    const { ensureSchema } = await import('../../src/store/sqlRepo');
    await expect(ensureSchema()).rejects.toThrow('x');
    await ensureSchema();
    await ensureSchema();
    expect(tableCreates).toBe(3);
    vi.doUnmock('@forge/sql');
  });

  it('countActiveRules counts active rows', async () => {
    selectRows = [{ n: '4' }];
    expect(await new SqlRepo().countActiveRules()).toBe(4);
    expect(executed[0].query).toContain("SELECT COUNT(*) AS n FROM rules WHERE status = 'active'");
  });

  it('getPolicy maps the row or returns null', async () => {
    selectRows = [{ id: 'p1', page_id: '1', space_key: 'S', title: 'T', current_version: '2', owner_account_id: 'a', created_at: 'c' }];
    expect(await new SqlRepo().getPolicy('p1')).toEqual({ id: 'p1', pageId: '1', spaceKey: 'S', title: 'T', currentVersion: 2, ownerAccountId: 'a', createdAt: 'c' });
    expect(executed[0].query).toContain('FROM policies WHERE id = ?');
    expect(executed[0].params).toEqual(['p1']);
    selectRows = [];
    expect(await new SqlRepo().getPolicy('x')).toBeNull();
  });

  it('policies carry project_key: insert binds it, an update without one leaves it alone, rows map it', async () => {
    const p = { id: 'p1', pageId: '1', spaceKey: 'S', title: 'T', currentVersion: 0, ownerAccountId: 'a', createdAt: 'c' };
    selectRows = [];
    await new SqlRepo().upsertPolicy({ ...p, projectKey: 'PAY' });
    const insert = executed.find((e) => e.query.includes('INSERT INTO policies'))!;
    expect(insert.query).toContain('project_key');
    expect(insert.params.at(-1)).toBe('PAY');
    executed.length = 0;
    selectRows = [{ id: 'p1', page_id: '1', space_key: 'S', title: 'T', current_version: 0, owner_account_id: 'a', created_at: 'c', project_key: 'PAY' }];
    const out = await new SqlRepo().upsertPolicy({ ...p, title: 'T2' });
    const updates = executed.filter((e) => e.query.startsWith('UPDATE policies'));
    expect(updates).toHaveLength(1); // no projectKey given: no link statement
    expect(updates[0].query).not.toContain('project_key');
    expect(updates[0].params).toEqual(['T2', 'S', 0, 'a', 'p1']);
    expect(out.projectKey).toBe('PAY');
    expect((await new SqlRepo().getPolicy('p1'))!.projectKey).toBe('PAY');
  });

  it('linking a project is one conditional UPDATE; 0 rows is re-read and refused only when linked elsewhere', async () => {
    const p = { id: 'p1', pageId: '1', spaceKey: 'S', title: 'T', currentVersion: 0, ownerAccountId: 'a', createdAt: 'c' };
    const row = (projectKey: string | null) => ({
      id: 'p1', page_id: '1', space_key: 'S', title: 'T', current_version: 0, owner_account_id: 'a', created_at: 'c', project_key: projectKey,
    });
    selectRows = [row(null)];
    await new SqlRepo().upsertPolicy({ ...p, projectKey: 'PAY' });
    const link = executed.find((e) => e.query.includes('SET project_key'))!;
    expect(link.query).toBe('UPDATE policies SET project_key = ? WHERE id = ? AND (project_key IS NULL OR project_key = ?)');
    expect(link.params).toEqual(['PAY', 'p1', 'PAY']);

    // Already linked to the same project: MySQL reports 0 changed rows; the re-read shows PAY, so it's fine.
    executed.length = 0;
    affected = 0;
    selectRows = [row('PAY')];
    await expect(new SqlRepo().upsertPolicy({ ...p, projectKey: 'PAY' })).resolves.toMatchObject({ projectKey: 'PAY' });

    // Linked elsewhere (or lost the race): 0 rows and the re-read shows another project.
    executed.length = 0;
    selectRows = [row('OPS')];
    const err = await new SqlRepo().upsertPolicy({ ...p, projectKey: 'PAY' }).catch((e) => e);
    expect(err).toMatchObject({ name: 'StoreError', code: 'POLICY_LINKED' });
    expect(executed.some((e) => e.query.startsWith('UPDATE policies SET title'))).toBe(false); // nothing else written
  });

  it('saveVersion writes needs_human_json; getVersion maps it; latestVersion reads MAX(version)', async () => {
    await new SqlRepo().saveVersion({ id: 'v1', policyId: 'p1', version: 2, pageVersion: 7, sentences: [], publishedAt: 't', needsHuman: ['x'] });
    expect(executed[0].query).toContain('needs_human_json = VALUES(needs_human_json)');
    expect(executed[0].params.at(-2)).toBe('["x"]');
    expect(executed[0].params.at(-1)).toBeNull(); // no source given
    selectRows = [{ id: 'v1', policy_id: 'p1', version: 2, page_version: 7, sentences_json: '[]', published_at: 't', needs_human_json: '["x"]' }];
    expect((await new SqlRepo().getVersion('p1', 2))!.needsHuman).toEqual(['x']);
    selectRows = [{ v: '3' }];
    expect(await new SqlRepo().latestVersion('p1')).toBe(3);
    selectRows = [{ v: null }];
    expect(await new SqlRepo().latestVersion('p1')).toBe(0);
    expect(executed.at(-1)!.query).toBe('SELECT MAX(version) AS v FROM policy_versions WHERE policy_id = ?');
  });

  it('saveVersion writes source; getVersion maps a known source only', async () => {
    await new SqlRepo().saveVersion({ id: 'v1', policyId: 'p1', version: 2, pageVersion: 7, sentences: [], publishedAt: 't', source: 'fallback' });
    expect(executed[0].query).toContain('source = VALUES(source)');
    expect(executed[0].params.at(-1)).toBe('fallback');
    const base = { id: 'v1', policy_id: 'p1', version: 2, page_version: 7, sentences_json: '[]', published_at: 't' };
    selectRows = [{ ...base, source: 'fallback' }];
    expect((await new SqlRepo().getVersion('p1', 2))!.source).toBe('fallback');
    selectRows = [{ ...base, source: 'weird' }];
    expect((await new SqlRepo().getVersion('p1', 2))!.source).toBeUndefined();
  });

  it('stageRules is one UPDATE of drafts of that policy version by id, stamping approved_by', async () => {
    affected = 2;
    expect(await new SqlRepo().stageRules('p1', 3, ['a', 'b', 'a'], 'acc')).toBe(2);
    expect(executed).toHaveLength(1);
    expect(executed[0].query).toMatch(/UPDATE rules SET status = 'staged', approved_by = COALESCE\(\?, approved_by\)/);
    expect(executed[0].query).toContain("WHERE policy_id = ? AND version = ? AND status = 'draft' AND id IN (?, ?)");
    expect(executed[0].params).toEqual(['acc', 'p1', 3, 'a', 'b']);
    executed.length = 0;
    expect(await new SqlRepo().stageRules('p1', 3, [])).toBe(0);
    expect(executed).toHaveLength(0);
  });

  it('activateStaged retires only actives of other versions, in one UPDATE', async () => {
    selectRows = [{ version: 3, n: 2 }];
    await new SqlRepo().activateStaged('p1', 7, 'acc');
    const update = executed.filter((e) => e.query.trim().startsWith('UPDATE'));
    expect(update).toHaveLength(1);
    expect(update[0].query).toContain("((status = 'active' AND version <> ?) OR (status = 'staged' AND version = ?))");
    expect(update[0].query).toContain('COALESCE(?, approved_by)');
    expect(update[0].params.slice(-3)).toEqual(['p1', 3, 3]);
    expect(executed.some((e) => e.query.includes("status = 'active' AND version <> ?"))).toBe(true);
  });

  it('activateDrafts is one UPDATE from draft to active, retiring other versions; nothing when no draft matches', async () => {
    selectRows = [{ n: 2 }];
    expect(await new SqlRepo().activateDrafts('p1', 2, ['a', 'b'], 'acc')).toEqual({ activated: 2, retired: 2 });
    const update = executed.filter((e) => e.query.trim().startsWith('UPDATE'));
    expect(update).toHaveLength(1);
    expect(update[0].query).toContain("((status = 'draft' AND version = ? AND id IN (?, ?)) OR (status = 'active' AND version <> ?))");
    expect(update[0].params.slice(2)).toEqual(['p1', 2, 'a', 'b', 2]);
    executed.length = 0;
    selectRows = [{ n: 0 }];
    expect(await new SqlRepo().activateDrafts('p1', 2, ['a'])).toEqual({ activated: 0, retired: 0 });
    expect(executed.some((e) => e.query.trim().startsWith('UPDATE'))).toBe(false);
  });

  it("writeDraft updates only WHERE status = 'draft'; 0 rows re-reads the status", async () => {
    const r = { ...ruleRow('a', 'ENG'), status: 'draft' };
    const draft = {
      id: 'a', policyId: 'p1', version: 1, status: 'draft' as const, sentenceIds: ['s1'],
      scope: JSON.parse(r.scope_json), conditions: [], exceptions: [], requirement: JSON.parse(r.requirement_json),
    };
    affected = 1;
    expect(await new SqlRepo().writeDraft(draft)).toBe(true);
    expect(executed[0].query).toContain("WHERE id = ? AND version = ? AND policy_id = ? AND status = 'draft'");
    executed.length = 0;
    affected = 0;
    selectRows = [{ status: 'active' }];
    expect(await new SqlRepo().writeDraft(draft)).toBe(false); // a concurrent approve won
    selectRows = [{ status: 'draft' }];
    expect(await new SqlRepo().writeDraft(draft)).toBe(true); // unchanged content, still a draft
    expect(await new SqlRepo().writeDraft({ ...draft, status: 'retired' })).toBe(false);
  });

  it('getVersion maps the row (sentences parsed) or returns null', async () => {
    selectRows = [{ id: 'v1', policy_id: 'p1', version: '3', page_version: '7', sentences_json: '[{"id":"s1"}]', published_at: 't' }];
    expect(await new SqlRepo().getVersion('p1', 3)).toEqual({ id: 'v1', policyId: 'p1', version: 3, pageVersion: 7, sentences: [{ id: 's1' }], publishedAt: 't' });
    expect(executed[0].query).toContain('FROM policy_versions WHERE policy_id = ? AND version = ?');
    expect(executed[0].params).toEqual(['p1', 3]);
    selectRows = [];
    expect(await new SqlRepo().getVersion('p1', 9)).toBeNull();
  });
});

describe('SqlRepo latestReplayFor (Task 13 fix round 1)', () => {
  it("is one query on the caller and the input hash, newest first", async () => {
    selectRows = [{
      id: 'rp9', policy_id: 'p1', from_version: 1, draft_hash: 'h', window_start: 'a', window_end: 'b', status: 'done', progress: 100,
      result_json: null, created_at: 'c', created_by: 'acc-lead', input_json: '{}', updated_at: 'u', input_hash: 'HASH',
    }];
    expect(await new SqlRepo().latestReplayFor('acc-lead', 'HASH')).toMatchObject({ id: 'rp9', inputHash: 'HASH', updatedAt: 'u' });
    expect(executed[0]).toEqual({
      query: 'SELECT * FROM replays WHERE created_by = ? AND input_hash = ? ORDER BY created_at DESC LIMIT 1', params: ['acc-lead', 'HASH'],
    });
    selectRows = [];
    expect(await new SqlRepo().latestReplayFor('acc-lead', 'HASH')).toBeNull();
  });
});

describe('SqlRepo feedback (Task 13)', () => {
  it('saveFeedback is one INSERT IGNORE (UNIQUE account_id): false when the account already answered', async () => {
    const repo = new SqlRepo();
    const f = { id: 'f1', accountId: 'acc-lead', answer: 'yes' as const, comment: 'as typed  ', mayQuote: true, createdAt: '2026-12-07T10:00:00.000Z' };
    expect(await repo.saveFeedback(f)).toBe(true);
    expect(executed[0].query).toBe('INSERT IGNORE INTO feedback (id, account_id, answer, comment, may_quote, created_at) VALUES (?, ?, ?, ?, ?, ?)');
    expect(executed[0].params).toEqual(['f1', 'acc-lead', 'yes', 'as typed  ', true, '2026-12-07T10:00:00.000Z']);
    affected = 0;
    expect(await repo.saveFeedback({ ...f, id: 'f2', comment: undefined })).toBe(false);
    expect(executed[1].params[3]).toBeNull();
  });

  it('hasFeedback and countFeedback (answers only, dismissals not counted)', async () => {
    const repo = new SqlRepo();
    selectRows = [];
    expect(await repo.hasFeedback('acc-lead')).toBe(false);
    selectRows = [{ id: 'f1' }];
    expect(await repo.hasFeedback('acc-lead')).toBe(true);
    expect(executed[1]).toEqual({ query: 'SELECT id FROM feedback WHERE account_id = ? LIMIT 1', params: ['acc-lead'] });
    selectRows = [{ n: 4 }];
    expect(await repo.countFeedback()).toBe(4);
    expect(executed[2].query).toBe("SELECT COUNT(*) AS n FROM feedback WHERE answer <> 'dismissed'");
  });
});

describe('SqlRepo stagings, notices and purges (Task 14)', () => {
  const staging = {
    id: 'st1', policyId: 'p1', version: 2, replayId: 'rp1', stagedBy: 'acc-lead', stagedAt: '2026-12-07T10:00:00.000Z', basePageVersion: 3,
    expected: ['s1', 's2'], openAffected: ['RFS-1'], changedRuleIds: ['r9'], notPreviewed: [{ text: '"x"', reason: 'y' }], status: 'staged' as const,
  };

  it('createStaging writes every column; latestStaging reads the newest back', async () => {
    await new SqlRepo().createStaging(staging);
    expect(executed[0].query).toContain('INSERT INTO stagings');
    expect(executed[0].params).toEqual([
      'st1', 'p1', 2, 'rp1', 'acc-lead', '2026-12-07T10:00:00.000Z', 3, '["s1","s2"]', '["RFS-1"]', '["r9"]', JSON.stringify(staging.notPreviewed), 'staged',
      null, null, null, null,
    ]);
    selectRows = [{
      id: 'st1', policy_id: 'p1', version: 2, replay_id: 'rp1', staged_by: 'acc-lead', staged_at: 'a', base_page_version: 3, expected_json: '["s1"]',
      open_affected_json: '["RFS-1"]', changed_rule_ids_json: '[]', not_previewed_json: '[]', status: 'active', published_differs: null,
      activated_page_version: 4, activated_at: 'b', flagged: 1,
    }];
    const got = await new SqlRepo().latestStaging('p1');
    expect(executed[1].query).toContain('ORDER BY staged_at DESC');
    expect(got).toMatchObject({ id: 'st1', version: 2, expected: ['s1'], openAffected: ['RFS-1'], status: 'active', activatedPageVersion: 4, flagged: 1 });
    expect(got).not.toHaveProperty('publishedDiffers');
    expect(got).not.toHaveProperty('flaggingSince');
    selectRows = [{ ...(selectRows[0] as object), flagging_since: '2026-12-14T08:31:50.000Z' }];
    expect(await new SqlRepo().latestStaging('p1')).toMatchObject({ flaggingSince: '2026-12-14T08:31:50.000Z' });
  });

  it('state changes are conditional single statements', async () => {
    const repo = new SqlRepo();
    await repo.markPublishedDiffers('st1', 4);
    expect(executed[0].query).toContain("WHERE id = ? AND status = 'staged'");
    affected = 0;
    expect(await repo.markStagingActive('st1', 5, 'now')).toBe(false);
    affected = 1;
    expect(await repo.markStagingActive('st1', 5, 'now')).toBe(true);
    expect(executed[1].query).toContain("SET status = 'active'");
    expect(executed[1].query).toContain("AND status = 'staged'");
    await repo.supersedeStagings('p1', 'st9');
    expect(executed[3].query).toBe("UPDATE stagings SET status = 'superseded' WHERE policy_id = ? AND status = 'staged' AND id <> ?");
    expect(executed[3].params).toEqual(['p1', 'st9']);
    await repo.retireStagedRules('p1', 3);
    expect(executed[4].query).toBe("UPDATE rules SET status = 'retired' WHERE policy_id = ? AND status = 'staged' AND version <> ?");
    expect(executed[4].params).toEqual(['p1', 3]);
    await repo.incrementStagingFlagged('st1');
    expect(executed[5].query).toBe('UPDATE stagings SET flagged = COALESCE(flagged, 0) + 1 WHERE id = ?');
    await repo.withdrawStaging('st1');
    expect(executed[6].query).toBe("UPDATE stagings SET status = 'withdrawn' WHERE id = ? AND status = 'staged'");
    expect(await repo.markActiveAfterWithdraw('st1', 5, 'now')).toBe(true);
    expect(executed[7].query).toContain("unstaged_late = 1 WHERE id = ? AND status = 'withdrawn'");
    expect(executed[7].params).toEqual([5, 'now', 'st1']);
  });

  it('task 16p: reclaimVersion is ONE guarded DELETE of the pinned row; its retired rules go only when it went', async () => {
    const repo = new SqlRepo();
    affected = 0;
    expect(await repo.reclaimVersion('p1', 2, 'pv-row', 'st-old')).toBe(false);
    // S5: the staging is renumbered first (pinned by id, discarded only), then the guarded DELETE
    expect(executed[0].query).toBe("UPDATE stagings SET version = -version WHERE id = ? AND policy_id = ? AND version = ? AND status IN ('withdrawn', 'superseded')");
    expect(executed[0].params).toEqual(['st-old', 'p1', 2]);
    expect(executed).toHaveLength(2); // the DELETE refused: no rule is touched
    const del = executed[1];
    expect(del.query).toMatch(/^DELETE FROM policy_versions WHERE id = \? AND policy_id = \? AND version = \? AND page_version = 0/);
    for (const guard of [
      "NOT EXISTS (SELECT 1 FROM rules r WHERE r.policy_id = ? AND r.version = ? AND r.status <> 'retired')",
      "NOT EXISTS (SELECT 1 FROM stagings s WHERE s.policy_id = ? AND s.version = ? AND s.status IN ('staged', 'active'))",
      'NOT EXISTS (SELECT 1 FROM decisions d WHERE d.policy_id = ? AND (d.policy_version = ? OR d.rule_version = ?))',
      'NOT EXISTS (SELECT 1 FROM notices x WHERE x.policy_id = ? AND x.version = ?)',
    ]) expect(del.query).toContain(guard);
    expect(del.params).toEqual(['pv-row', 'p1', 2, 'p1', 2, 'p1', 2, 'p1', 2, 2, 'p1', 2]);
    affected = 1;
    expect(await repo.reclaimVersion('p1', 2, 'pv-row', 'st-old')).toBe(true);
    expect(executed[2].query).toContain('UPDATE stagings SET version = -version');
    expect(executed[3].query).toMatch(/^DELETE FROM policy_versions/);
    expect(executed[4].query).toBe("DELETE FROM rules WHERE policy_id = ? AND version = ? AND status = 'retired'");
    expect(executed[4].params).toEqual(['p1', 2]);
    // a reused number can tie with the discarded staging: the live one is the latest
    await repo.latestStaging('p1');
    expect(executed[5].query).toContain("ORDER BY staged_at DESC, version DESC, (status IN ('staged', 'active')) DESC");
  });

  it('fix round 1 S4: stampVersion is ONE compare-and-set UPDATE on the row id and the page version read', async () => {
    const repo = new SqlRepo();
    affected = 0;
    expect(await repo.stampVersion('p1', 2, 'pv-row', 0, 4)).toBe(false);
    expect(executed[0].query).toBe('UPDATE policy_versions SET page_version = ? WHERE id = ? AND policy_id = ? AND version = ? AND page_version = ?');
    expect(executed[0].params).toEqual([4, 'pv-row', 'p1', 2, 0]);
    affected = 1;
    expect(await repo.stampVersion('p1', 2, 'pv-row', 0, 4)).toBe(true);
  });

  it('task 16p: the flag pass is marked running, and finishing it records the count and clears the mark in one statement', async () => {
    const repo = new SqlRepo();
    await repo.markStagingFlagging('st1', '2026-12-14T08:31:50.000Z');
    expect(executed[0].query).toBe('UPDATE stagings SET flagging_since = ?, unchecked = NULL WHERE id = ?');
    expect(executed[0].params).toEqual(['2026-12-14T08:31:50.000Z', 'st1']);
    await repo.setStagingUnchecked('st1', 2);
    expect(executed[1].query).toBe('UPDATE stagings SET unchecked = ?, flagging_since = NULL WHERE id = ?');
    expect(executed[1].params).toEqual([2, 'st1']);
  });

  it('claimNotice is INSERT IGNORE on the primary key, else takes over a stale claim that has no comment', async () => {
    const repo = new SqlRepo(() => new Date('2026-12-07T10:00:00.000Z'));
    const stale = '2026-12-07T09:50:00.000Z';
    expect(await repo.claimNotice('p1', 2, 'RFS-1', stale)).toBe(true);
    expect(executed[0].query).toContain('INSERT IGNORE INTO notices');
    expect(executed[0].params).toEqual(['p1', 2, 'RFS-1', '2026-12-07T10:00:00.000Z']);
    expect(executed).toHaveLength(1); // inserted: no take-over attempt
    affected = 0;
    expect(await repo.claimNotice('p1', 2, 'RFS-1', stale)).toBe(false);
    expect(executed[2].query).toContain('commented_at IS NULL AND created_at < ?');
    expect(executed[2].params).toEqual(['2026-12-07T10:00:00.000Z', 'p1', 2, 'RFS-1', stale]);
    await repo.markNoticeCommented('p1', 2, 'RFS-1');
    expect(executed[3].query).toBe('UPDATE notices SET commented_at = ? WHERE policy_id = ? AND version = ? AND issue_key = ?');
    await repo.releaseNotice('p1', 2, 'RFS-1');
    expect(executed[4].query).toBe('DELETE FROM notices WHERE policy_id = ? AND version = ? AND issue_key = ?');
  });

  it('createVersion is a plain INSERT; a failure on an existing version reads as DUPLICATE', async () => {
    const repo = new SqlRepo();
    const v = { id: 'v2', policyId: 'p1', version: 2, pageVersion: 0, sentences: [], publishedAt: 'now' };
    await repo.createVersion(v);
    expect(executed[0].query).not.toContain('ON DUPLICATE KEY');
    executed.length = 0;
    const real = executed.push.bind(executed);
    let first = true;
    executed.push = (...e: { query: string; params: unknown[] }[]) => {
      if (first && e[0].query.includes('INSERT INTO policy_versions')) {
        first = false;
        throw new Error('Duplicate entry');
      }
      return real(...e);
    };
    selectRows = [{ id: 'v2' }];
    await expect(repo.createVersion(v)).rejects.toMatchObject({ code: 'DUPLICATE' });
    executed.push = real;
  });

  it('purgeLimits deletes counters whose window started before the cutoff', async () => {
    affected = 7;
    const n = await new SqlRepo(() => new Date('2026-12-07T10:00:00.000Z')).purgeLimits(2);
    expect(n).toBe(7);
    expect(executed[0].query).toBe('DELETE FROM limits WHERE window_start < ?');
    expect(executed[0].params).toEqual(['2026-12-05T10:00:00.000Z']);
  });
});

describe('SqlRepo set queries (security gate 2 M1(b))', () => {
  it('listRulesForPolicies is one IN (...) statement with bound ids; none asks nothing', async () => {
    const repo = new SqlRepo();
    expect(await repo.listRulesForPolicies([])).toEqual([]);
    expect(executed).toHaveLength(0);
    const ids = ['p1', 'p2', "p3'; DROP TABLE rules; --"];
    selectRows = [ruleRow('r1', 'PAY', 'p1'), ruleRow('r2', 'PAY', 'p2')];
    const rules = await repo.listRulesForPolicies([...ids, 'p1'], 'active');
    expect(rules.map((r) => r.id)).toEqual(['r1', 'r2']);
    expect(executed).toHaveLength(1);
    expect(executed[0].query).toBe(`SELECT * FROM rules WHERE policy_id IN (${ids.map(() => '?').join(', ')}) AND status = ? ORDER BY policy_id, version, id`);
    expect(executed[0].params).toEqual([...ids, 'active']);
  });

  it('getVersions is one statement over (policy, version) pairs with bound values', async () => {
    const repo = new SqlRepo();
    expect(await repo.getVersions([])).toEqual([]);
    const keys = [{ policyId: 'p1', version: 2 }, { policyId: 'p2', version: 1 }];
    selectRows = [{ id: 'v', policy_id: 'p1', version: 2, page_version: 7, sentences_json: '[]', published_at: 'x', needs_human_json: null, source: 'rovo' }];
    expect(await repo.getVersions(keys)).toEqual([{ id: 'v', policyId: 'p1', version: 2, pageVersion: 7, sentences: [], publishedAt: 'x', source: 'rovo' }]);
    expect(executed).toHaveLength(1);
    expect(executed[0].query).toBe('SELECT * FROM policy_versions WHERE (policy_id = ? AND version = ?) OR (policy_id = ? AND version = ?)');
    expect(executed[0].params).toEqual(['p1', 2, 'p2', 1]);
  });
});

describe('SqlRepo logDecision caps evidence (security gate 2 L5)', () => {
  it('writes the capped evidence JSON', async () => {
    const { EVIDENCE_SCALAR_CHARS, capEvidence } = await import('../../src/store/repo');
    const ev = { fieldValues: { text: 'x'.repeat(EVIDENCE_SCALAR_CHARS * 3) } };
    await new SqlRepo().logDecision({ issueKey: 'PAY-1', result: 'pass', reason: 'r', at: 'a', evidence: ev });
    expect(executed[0].params[8]).toBe(JSON.stringify(capEvidence(ev)));
    expect(String(executed[0].params[8]).length).toBeLessThan(EVIDENCE_SCALAR_CHARS + 50);
  });
});

describe('SqlRepo purgeStagings (security gate 2 L5)', () => {
  it('deletes the old stagings and their notices with bound values; nothing old asks nothing more', async () => {
    const repo = new SqlRepo(() => new Date('2026-12-10T00:00:00.000Z'));
    expect(await repo.purgeStagings(90)).toBe(0);
    expect(executed).toHaveLength(1);
    executed.length = 0;
    selectRows = [{ policy_id: 'p1', version: 2 }, { policy_id: 'p2', version: 5 }];
    affected = 2;
    expect(await repo.purgeStagings(90)).toBe(2);
    expect(executed.map((e) => e.query)).toEqual([
      'SELECT policy_id, version FROM stagings WHERE staged_at < ? LIMIT 200',
      'DELETE FROM notices WHERE ((policy_id = ? AND version = ?) OR (policy_id = ? AND version = ?))\n'
        + '         AND NOT EXISTS (SELECT 1 FROM stagings s WHERE s.policy_id = notices.policy_id AND s.version = notices.version AND s.staged_at >= ?)',
      'DELETE FROM stagings WHERE staged_at < ? AND ((policy_id = ? AND version = ?) OR (policy_id = ? AND version = ?))',
    ]);
    // task 16p: never the notices of a (policy, version) a newer staging still holds (a reused version number)
    expect(executed[1].params).toEqual(['p1', 2, 'p2', 5, '2026-09-11T00:00:00.000Z']);
    expect(executed[2].params).toEqual(['2026-09-11T00:00:00.000Z', 'p1', 2, 'p2', 5]);
  });
});

describe('SqlRepo sample lease (security gate 2 L6)', () => {
  it('claims with one conditional UPDATE and goes on only when one row changed', async () => {
    const repo = new SqlRepo();
    affected = 1;
    expect(await repo.claimSampleLease('s1', '2026-12-10T00:01:30.000Z', '2026-12-10T00:00:00.000Z')).toBe(true);
    expect(executed[0].query).toBe('UPDATE sample_setups SET lease_until = ? WHERE id = ? AND (lease_until IS NULL OR lease_until < ?)');
    expect(executed[0].params).toEqual(['2026-12-10T00:01:30.000Z', 's1', '2026-12-10T00:00:00.000Z']);
    affected = 0;
    expect(await repo.claimSampleLease('s1', 'x', 'y')).toBe(false);
    await repo.releaseSampleLease('s1');
    expect(executed[2].query).toBe('UPDATE sample_setups SET lease_until = NULL WHERE id = ?');
  });
});

describe('SqlRepo workflow cache (security gate 2 re-check 1, N2)', () => {
  it('reads only a fresh row, upserts, and clears per project with bound values', async () => {
    const repo = new SqlRepo();
    selectRows = [];
    expect(await repo.getWorkflowCache('PAY', '2026-12-11T09:55:00.000Z')).toBeNull();
    expect(executed[0]).toEqual({ query: 'SELECT transitions_json FROM workflow_cache WHERE project_key = ? AND read_at >= ? LIMIT 1', params: ['PAY', '2026-12-11T09:55:00.000Z'] });
    const list = [{ id: '31', name: 'Pay refund', toStatusId: '10003', validators: [] }];
    selectRows = [{ transitions_json: JSON.stringify(list) }];
    expect(await repo.getWorkflowCache('PAY', 'x')).toEqual(list);
    await repo.putWorkflowCache('PAY', list, 'at');
    expect(executed[2].params).toEqual(['PAY', JSON.stringify(list), 'at']);
    await repo.clearWorkflowCache('PAY');
    expect(executed[3]).toEqual({ query: 'DELETE FROM workflow_cache WHERE project_key = ?', params: ['PAY'] });
  });
});

describe('SqlRepo.listActivity (task 16i fix round 1: the lean activity read)', () => {
  it('one statement: only the needed columns, only the given policies and outcomes, newest first, capped', async () => {
    selectRows = [{ issue_key: 'PAY-1', policy_id: 'p1', result: 'block', at: '2026-12-01T00:00:00.000Z' }];
    const ids = ['p1', 'p2', 'p1'];
    const results = ['block', 'pass'] as const;
    const out = await new SqlRepo().listActivity({ policyIds: ids, results: [...results], from: '2026-11-01T00:00:00.000Z', limit: 9999 });
    expect(out).toEqual([{ issueKey: 'PAY-1', policyId: 'p1', result: 'block', at: '2026-12-01T00:00:00.000Z' }]);
    expect(executed).toHaveLength(1);
    const { query, params } = executed[0];
    expect(query).toMatch(/^SELECT issue_key, policy_id, result, at FROM decisions WHERE policy_id IN \(\?, \?\) AND result IN \(\?, \?\)/);
    expect(query).not.toMatch(/reason|evidence|SELECT \*/);
    expect(query).toMatch(/ORDER BY at DESC, id DESC LIMIT 500$/);
    expect(params).toEqual([...new Set(ids), ...results, '2026-11-01T00:00:00.000Z']);
  });

  it('no policies or no outcomes: no statement at all', async () => {
    expect(await new SqlRepo().listActivity({ policyIds: [], results: ['block'], from: 'x' })).toEqual([]);
    expect(await new SqlRepo().listActivity({ policyIds: ['p1'], results: [], from: 'x' })).toEqual([]);
    expect(executed.length).toBe(0);
  });
});

describe('SqlRepo.listDecisions by policies (taste-3 ruling 4: the Policies home\'s recent decisions)', () => {
  it('IN placeholders for the distinct policies, OR no policy when asked, newest first', async () => {
    selectRows = [];
    await new SqlRepo().listDecisions({ policyIds: ['p1', 'p2', 'p1'], orNoPolicy: true, limit: 25 });
    expect(executed).toHaveLength(1);
    const { query, params } = executed[0];
    expect(query).toBe('SELECT * FROM decisions WHERE (policy_id IN (?, ?) OR policy_id IS NULL) ORDER BY at DESC, id DESC LIMIT 25');
    expect(params).toEqual(['p1', 'p2']);
  });

  it('no policies: only the no-policy rows when asked, otherwise no statement at all', async () => {
    selectRows = [];
    await new SqlRepo().listDecisions({ policyIds: [], orNoPolicy: true, limit: 5 });
    expect(executed[0].query).toBe('SELECT * FROM decisions WHERE (policy_id IS NULL) ORDER BY at DESC, id DESC LIMIT 5');
    expect(await new SqlRepo().listDecisions({ policyIds: [] })).toEqual([]);
    expect(executed).toHaveLength(1);
  });
});
