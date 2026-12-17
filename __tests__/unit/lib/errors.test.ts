import { describe, expect, it } from 'vitest';
import { APP_ERRORS } from '@studiq/server/lib/errors';

describe('APP_ERRORS', () => {
  it('registers the staging BYOK rejected-key code as a 401 with its message key', () => {
    expect(APP_ERRORS.AI_KEY_REJECTED).toEqual({
      code: 'ERROR_AI_KEY_REJECTED',
      status: 401,
    });
  });
});
