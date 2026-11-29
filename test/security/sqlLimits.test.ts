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
import { StoreError } from '../../src/store/repo';

beforeEach(() => {
  executed.length = 0;
  selectRows = [];
});

describe('SqlRepo limiter counters', () => {
  it('reserve with no row back fails closed', async () => {
    const repo = new SqlRepo();
    await expect(repo.reserveLimit('b', 'w')).rejects.toThrow(StoreError);
  });

  it('reserve with an unreadable count fails closed', async () => {
    const repo = new SqlRepo();
    for (const c of [undefined, null, 'x', NaN, 0]) {
      selectRows = [{ c }];
      await expect(repo.reserveLimit('b', 'w')).rejects.toThrow(StoreError);
    }
  });

  it('reserve returns the stored count and pins the SQL', async () => {
    selectRows = [{ c: '3' }];
    expect(await new SqlRepo().reserveLimit('bk', 'wk')).toBe(3);
    expect(executed[0].query).toContain('INSERT INTO limits (bucket, window_start, `count`) VALUES (?, ?, 1)');
    expect(executed[0].query).toContain('ON DUPLICATE KEY UPDATE `count` = `count` + 1');
    expect(executed[0].params).toEqual(['bk', 'wk']);
    expect(executed[1].query).toContain('WHERE bucket = ? AND window_start = ?');
    expect(executed[1].params).toEqual(['bk', 'wk']);
  });

  it('refund is floored at zero and scoped to the same window row', async () => {
    await new SqlRepo().refundLimit('bk', 'wk');
    expect(executed).toHaveLength(1);
    expect(executed[0].query).toContain('SET `count` = GREATEST(`count` - 1, 0)');
    expect(executed[0].query).toContain('WHERE bucket = ? AND window_start = ?');
    expect(executed[0].params).toEqual(['bk', 'wk']);
  });
});
