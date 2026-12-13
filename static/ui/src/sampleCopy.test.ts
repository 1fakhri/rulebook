import { describe, expect, it } from 'vitest';
import { OPEN_COUNT, PAST_COUNT, SAMPLE_GROUP as GROUP, SAMPLE_PROJECT_NAME, SAMPLE_SPACE_NAME } from '../../../src/sample/data';
import { MAIN_SENTENCE, POLICY_SENTENCES, POLICY_TITLE, policySentences } from '../../../src/sample/policy';
import { SAMPLE_GROUP, SAMPLE_MAIN_N, SAMPLE_PAGE_TITLE, SAMPLE_PROJECT, SAMPLE_REQUESTS, SAMPLE_SPACE, sampleMainSentence } from './sampleCopy';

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
});
