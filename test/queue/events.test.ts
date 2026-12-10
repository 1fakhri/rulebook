import { describe, expect, it } from 'vitest';
import { flagEventOf, replayEventOf } from '../../src/queue/events';

describe('async event bodies (@forge/events v2+ consumers)', () => {
  it('reads the pushed body of a v2 event, and the older top-level shape', () => {
    expect(replayEventOf({ body: { replayId: 'abc-123' }, jobId: 'j', retryContext: {} })).toEqual({ replayId: 'abc-123' });
    expect(replayEventOf({ replayId: 'abc-123' })).toEqual({ replayId: 'abc-123' });
    expect(flagEventOf({ body: { stagingId: 's-1', pageVersion: 4 }, jobId: 'j' })).toEqual({ stagingId: 's-1', pageVersion: 4 });
  });
  it('drops anything else (a probe, a bad id, a bad version)', () => {
    expect(replayEventOf({ body: { probe: 'x' } })).toBeNull();
    expect(replayEventOf({ body: { replayId: "x' OR 1=1" } })).toBeNull();
    expect(replayEventOf(undefined)).toBeNull();
    expect(flagEventOf({ body: { stagingId: 's-1', pageVersion: 0 } })).toBeNull();
    expect(flagEventOf({ body: { stagingId: 5, pageVersion: 2 } })).toBeNull();
  });
});
