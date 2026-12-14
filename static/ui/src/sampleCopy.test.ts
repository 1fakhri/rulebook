import { describe, expect, it } from 'vitest';
import { OPEN_COUNT, PAST_COUNT, SAMPLE_GROUP as GROUP, SAMPLE_PROJECT_NAME, SAMPLE_SPACE_NAME } from '../../../src/sample/data';
import { MAIN_SENTENCE, POLICY_SENTENCES, POLICY_TITLE, policySentences } from '../../../src/sample/policy';
import { SAMPLE_GROUP, SAMPLE_MAIN_N, SAMPLE_PAGE_TITLE, SAMPLE_PROJECT, SAMPLE_REQUESTS, SAMPLE_SPACE, sampleMainSentence, sampleNames } from './sampleCopy';

// taste-3 ruling 1: the setup copy names what the setup really creates.
describe('sample copy', () => {
  it("mirrors the server's sample names, count and main sentence", () => {
    expect({ SAMPLE_PROJECT, SAMPLE_GROUP, SAMPLE_SPACE, SAMPLE_PAGE_TITLE }).toEqual({
      SAMPLE_PROJECT: SAMPLE_PROJECT_NAME, SAMPLE_GROUP: GROUP, SAMPLE_SPACE: SAMPLE_SPACE_NAME, SAMPLE_PAGE_TITLE: POLICY_TITLE,
    });
    expect(SAMPLE_REQUESTS).toBe(PAST_COUNT + OPEN_COUNT);
    expect(SAMPLE_MAIN_N).toBe(MAIN_SENTENCE + 1);
    expect(sampleMainSentence()).toBe(POLICY_SENTENCES[MAIN_SENTENCE].text);
    expect(sampleMainSentence('Finance 2')).toBe(policySentences('Finance 2')[MAIN_SENTENCE].text);
  });

  it('Task 16j: the copy names what the setup recorded, and the planned names before it has any', () => {
    expect(sampleNames(null)).toEqual({ project: SAMPLE_PROJECT, space: SAMPLE_SPACE, group: SAMPLE_GROUP });
    const recorded = { projectName: 'Refunds 2', spaceName: 'Rulebook sample', group: 'Finance 2' };
    expect(sampleNames(recorded)).toEqual({ project: recorded.projectName, space: recorded.spaceName, group: recorded.group });
    expect(sampleNames({ group: 'Finance 2' })).toEqual({ project: SAMPLE_PROJECT, space: SAMPLE_SPACE, group: 'Finance 2' });
  });
});
