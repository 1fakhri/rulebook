import { describe, expect, it } from 'vitest';
import { queueErrorText } from '../../src/queue/queueError';

describe('queueErrorText', () => {
  it('names the error class from the constructor (the @forge/events errors set no name), with message and code', () => {
    class InternalServerError extends Error {
      errorCode = 'SERVICE_UNAVAILABLE';
      constructor(m: string) {
        super(m);
      }
    }
    expect(queueErrorText(new InternalServerError('503 Service Unavailable: queue down'))).toBe(
      'InternalServerError: 503 Service Unavailable: queue down [errorCode SERVICE_UNAVAILABLE]',
    );
    class RateLimitError extends Error {}
    expect(queueErrorText(new RateLimitError('Too many events'))).toBe('RateLimitError: Too many events');
    expect(queueErrorText(new TypeError('x'))).toBe('TypeError: x');
    expect(queueErrorText('nope')).toBe('UnknownError');
    expect(queueErrorText(new Error('y'.repeat(900))).length).toBeLessThanOrEqual(501);
    class WithDetails extends Error {
      details = { reason: 'x' };
    }
    expect(queueErrorText(new WithDetails('400 Bad Request'))).toBe('WithDetails: 400 Bad Request [details {"reason":"x"}]');
  });
});
