import { describe, expect, it } from 'vitest';
import { enforcementOf } from '../../src/resolvers/enforcement';

const APP = '35c913d0-fae3-4e8c-a7f0-4f8bd57251ae';
const OURS = { ruleKey: 'forge:expression-validator', parameters: { key: `ari:cloud:ecosystem::extension/${APP}/env-1/static/rulebook-validator` } };
const caller = { accountId: 'acc-lead' } as never;

describe('enforcementOf (review 16b round 1)', () => {
  it("fills a name not given from the workflow it already read (one read, inside the 'read' guard)", async () => {
    const reads: string[] = [];
    const kinds: string[] = [];
    const deps = {
      appId: APP,
      guarded: async (_k: unknown, kind: string, run: () => Promise<unknown>) => (kinds.push(kind), run()),
      getWorkflowTransitions: async (k: string) => (reads.push(k), [
        { id: '31', name: 'Pay refund', toStatusId: '10003', validators: [OURS] },
        { id: '31', name: 'Close', toStatusId: '10009', validators: [] },
      ]),
    } as never;
    const out = await enforcementOf(deps, caller, [{ projectKey: 'PAY', transitions: [{ id: '31', name: '', toStatusId: '10003' }] }]);
    expect(out.get('PAY')).toEqual([{ transitionId: '31', transitionName: 'Pay refund', state: 'runs' }]);
    expect(reads).toEqual(['PAY']);
    expect(kinds).toEqual(['read']);
  });
});
