import { describe, expect, it } from 'vitest';
import { withoutQuery } from '@/lib/speed-insights-event';

describe('withoutQuery (#1954)', () => {
  it.each([
    ['https://studiq.test/join?token=secret', 'https://studiq.test/join'],
    [
      'https://studiq.test/password/reset#access_token=secret',
      'https://studiq.test/password/reset',
    ],
    ['https://studiq.test/app/questions', 'https://studiq.test/app/questions'],
  ])('sends %s as %s, and keeps the rest of the event', (url, sent) => {
    expect(withoutQuery({ type: 'vital', url, route: '/join' })).toEqual({
      type: 'vital',
      url: sent,
      route: '/join',
    });
  });
});
