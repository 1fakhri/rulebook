import { describe, expect, it } from 'vitest';
import { progressOf, STEPS } from '../../../src/sample/setup';
import { CARRIES_ON, setupProgress } from './sampleProgress';
import { SAMPLE_RUNNING_PROGRESS } from '../dev/fixturesJira';

/** A setup's details as progressOf reads them (only the fields it uses). */
const details = (step: number, created: number, history: number, total = 145) => ({
  status: 'running', step, issueKeys: Array.from({ length: total }, (_, i) => (i < created ? `RFS-${i + 1}` : '')), historyDone: history, created: {},
}) as any;
const ISSUES = STEPS.findIndex((s) => s.key === 'issues');
const HISTORY = STEPS.findIndex((s) => s.key === 'history');

describe('sample setup progress (Task 16d: no step count next to a percentage that disagrees)', () => {
  it('live case "Step 11 of 13: Creating sample requests (75 of 145)": no percentage, the bar agrees with the steps', () => {
    const p = progressOf(details(ISSUES, 75, 0));
    const c = setupProgress(p, true);
    expect(c.headline).toBe(`Step ${ISSUES + 1} of ${STEPS.length}: Creating sample requests (75 of 145)`);
    expect(c.headline + c.meta).not.toMatch(/%/);
    expect(c.meta).toBe(CARRIES_ON);
    expect(CARRIES_ON).toBe('You can leave this page; setup carries on when you come back.');
    expect(c.fraction).toBeCloseTo((ISSUES + 75 / 145) / STEPS.length, 6);
    expect(c.fraction).toBeGreaterThan(ISSUES / STEPS.length);
    expect(c.fraction).toBeLessThan((ISSUES + 1) / STEPS.length);
  });

  it('the bar only moves forward from step to step (the history step starts where the requests step ended)', () => {
    const endIssues = setupProgress(progressOf(details(ISSUES, 145, 0)), true).fraction;
    const startHistory = setupProgress(progressOf(details(HISTORY, 145, 0)), true).fraction;
    const midHistory = setupProgress(progressOf(details(HISTORY, 145, 70)), true).fraction;
    expect(startHistory).toBeCloseTo(endIssues, 6);
    expect(midHistory).toBeGreaterThan(startHistory);
    const steps = STEPS.map((_, i) => setupProgress(progressOf(details(i, i > ISSUES ? 145 : 0, i > HISTORY ? 145 : 0)), true).fraction);
    for (let i = 1; i < steps.length; i++) expect(steps[i]).toBeGreaterThanOrEqual(steps[i - 1]);
  });

  it('paused: the step count and "Paused.", no percentage', () => {
    const c = setupProgress(progressOf(details(2, 0, 0)), false);
    expect(c.headline).toBe(`Step 3 of ${STEPS.length}: ${STEPS[2].label(details(2, 0, 0))}`);
    expect(c.meta).toBe('Paused.');
  });

  it('a progress without steps (an older server) shows the percentage only, from done and total', () => {
    const c = setupProgress({ done: 29, total: 116, label: 'Working' }, true);
    expect(c.headline).toBe('Working');
    expect(c.meta).toBe(`${Math.round((100 * 29) / 116)}% done. ${CARRIES_ON}`);
    expect(c.fraction).toBeCloseTo(29 / 116, 6);
  });

  it("the harness's running fixture is exactly what the server reports for that state", () => {
    expect(SAMPLE_RUNNING_PROGRESS).toEqual(progressOf(details(ISSUES, 75, 0)));
  });
});
