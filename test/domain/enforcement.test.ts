import { describe, expect, it } from 'vitest';
import { RULEBOOK_CHECK_MODULE, checkStateFor, checkStates, isRulebookCheck, type WorkflowTransition } from '../../src/domain/enforcement';

const APP = '35c913d0-fae3-4e8c-a7f0-4f8bd57251ae';
const OURS = { ruleKey: 'forge:expression-validator', parameters: { key: `ari:cloud:ecosystem::extension/${APP}/env-1/static/${RULEBOOK_CHECK_MODULE}` } };
const OTHER_APP = { ruleKey: 'forge:expression-validator', parameters: { key: `ari:cloud:ecosystem::extension/aaaaaaaa-0000-4000-8000-000000000000/env-1/static/${RULEBOOK_CHECK_MODULE}` } };
const NATIVE = { ruleKey: 'system:check-field-value', parameters: { key: 'x' } };
const t = (id: string, validators: WorkflowTransition['validators']): WorkflowTransition => ({ id, name: `T${id}`, validators });

describe('Rulebook policy check on a workflow (UI gate 2 J-B1)', () => {
  it("recognises only this app's own validator module", () => {
    expect(isRulebookCheck(OURS, APP)).toBe(true);
    expect(isRulebookCheck(OTHER_APP, APP)).toBe(false);
    expect(isRulebookCheck(NATIVE, APP)).toBe(false);
    expect(isRulebookCheck({}, APP)).toBe(false);
  });

  it('runs: every copy of the transition (one per workflow) carries the check', () => {
    expect(checkStateFor([t('31', [NATIVE, OURS]), t('31', [OURS]), t('21', [])], '31', APP)).toBe('runs');
  });

  it('missing: a copy without it, or none at all', () => {
    expect(checkStateFor([t('31', [OURS]), t('31', [NATIVE])], '31', APP)).toBe('missing');
    expect(checkStateFor([t('31', [])], '31', APP)).toBe('missing');
    expect(checkStateFor([t('31', [OTHER_APP])], '31', APP)).toBe('missing');
  });

  it("unknown: the workflow couldn't be read, the transition isn't in it, or the app id is unknown", () => {
    expect(checkStateFor(null, '31', APP)).toBe('unknown');
    expect(checkStateFor([t('21', [OURS])], '31', APP)).toBe('unknown');
    expect(checkStateFor([t('31', [OURS])], '31', undefined)).toBe('unknown');
  });

  it('checkStates answers per transition id, each once', () => {
    const wf = [t('31', [OURS]), t('21', [])];
    expect(checkStates(wf, ['31', '21', '31', '99'], APP)).toEqual({ '31': 'runs', '21': 'missing', '99': 'unknown' });
  });
});
