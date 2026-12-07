import { isSignupIntent, registerHref, signupDestination } from '@studiq/server/lib/signup-intent';
import { describe, expect, it } from 'vitest';

describe('sign-up intent (#1192)', () => {
  it('resolves only allowlisted keys to a path', () => {
    expect(signupDestination('start-quiz')).toBe('/app/study/quiz');
    expect(signupDestination('university-plan')).toBe('/setup/org');
    expect(signupDestination('free-plan')).toBeNull();
  });

  it.each([
    '/manage',
    'https://evil.example',
    '__proto__',
    'constructor',
    'plan:../x',
    7,
    undefined,
  ])('refuses %s', (value) => {
    expect(isSignupIntent(value)).toBe(false);
    expect(signupDestination(value)).toBeNull();
  });

  it('records a plan key without a destination', () => {
    expect(isSignupIntent('plan:ace')).toBe(true);
    expect(signupDestination('plan:ace')).toBeNull();
    expect(registerHref('plan:ace')).toBe('/register?intent=plan%3Aace');
  });
});
