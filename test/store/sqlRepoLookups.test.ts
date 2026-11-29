import { beforeEach, describe, expect, it, vi } from 'vitest';

const executed: { query: string; params: unknown[] }[] = [];
let selectRows: unknown[] = [];

vi.mock('@forge/sql', () => ({
  migrationRunner: { enqueue: () => ({ run: async () => {} }) },
  sql: {
    prepare: (query: string) => ({
      bindParams: (...params: unknown[]) => ({
        execute: async () => {
          executed.push({ query, params });
          return { rows: query.trim().startsWith('SELECT') ? selectRows : { affectedRows: 1 } };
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
    let runs = 0;
    let failNext = true;
    vi.doMock('@forge/sql', () => ({
      migrationRunner: { enqueue() { return this; }, run: async () => { runs++; if (failNext) { failNext = false; throw new Error('x'); } } },
      sql: {},
    }));
    const { ensureSchema } = await import('../../src/store/sqlRepo');
    await expect(ensureSchema()).rejects.toThrow('x');
    await ensureSchema();
    await ensureSchema();
    expect(runs).toBe(2);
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

  it('policies carry project_key: insert binds it, update keeps it when not given (COALESCE), rows map it', async () => {
    const p = { id: 'p1', pageId: '1', spaceKey: 'S', title: 'T', currentVersion: 0, ownerAccountId: 'a', createdAt: 'c' };
    selectRows = [];
    await new SqlRepo().upsertPolicy({ ...p, projectKey: 'PAY' });
    const insert = executed.find((e) => e.query.includes('INSERT INTO policies'))!;
    expect(insert.query).toContain('project_key');
    expect(insert.params.at(-1)).toBe('PAY');
    executed.length = 0;
    selectRows = [{ id: 'p1', page_id: '1', space_key: 'S', title: 'T', current_version: 0, owner_account_id: 'a', created_at: 'c', project_key: 'PAY' }];
    const out = await new SqlRepo().upsertPolicy({ ...p, title: 'T2' });
    const update = executed.find((e) => e.query.startsWith('UPDATE policies'))!;
    expect(update.query).toContain('project_key = COALESCE(?, project_key)');
    expect(update.params).toEqual(['T2', 'S', 0, 'a', null, 'p1']);
    expect(out.projectKey).toBe('PAY');
    expect((await new SqlRepo().getPolicy('p1'))!.projectKey).toBe('PAY');
  });

  it('saveVersion writes needs_human_json; getVersion maps it; latestVersion reads MAX(version)', async () => {
    await new SqlRepo().saveVersion({ id: 'v1', policyId: 'p1', version: 2, pageVersion: 7, sentences: [], publishedAt: 't', needsHuman: ['x'] });
    expect(executed[0].query).toContain('needs_human_json = VALUES(needs_human_json)');
    expect(executed[0].params.at(-1)).toBe('["x"]');
    selectRows = [{ id: 'v1', policy_id: 'p1', version: 2, page_version: 7, sentences_json: '[]', published_at: 't', needs_human_json: '["x"]' }];
    expect((await new SqlRepo().getVersion('p1', 2))!.needsHuman).toEqual(['x']);
    selectRows = [{ v: '3' }];
    expect(await new SqlRepo().latestVersion('p1')).toBe(3);
    selectRows = [{ v: null }];
    expect(await new SqlRepo().latestVersion('p1')).toBe(0);
    expect(executed.at(-1)!.query).toBe('SELECT MAX(version) AS v FROM policy_versions WHERE policy_id = ?');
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
