import {
  isSignupIntent,
  planIntent,
  registerHref,
  signupDestination,
} from '@studiq/server/lib/signup-intent';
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
    // Coerces to an allowed key when matched as text, so only the type check refuses it.
    { toString: () => 'plan:ace' },
  ])('refuses %s', (value) => {
    expect(isSignupIntent(value)).toBe(false);
    expect(signupDestination(value)).toBeNull();
  });

  it('records a plan key without a destination', () => {
    expect(isSignupIntent('plan:ace')).toBe(true);
    expect(signupDestination('plan:ace')).toBeNull();
    expect(registerHref('plan:ace')).toBe('/register?intent=plan%3Aace');
  });

  it('accepts a plan key of 1 to 40 characters and nothing outside that range', () => {
    expect(isSignupIntent(`plan:${'a'.repeat(1)}`)).toBe(true);
    expect(isSignupIntent(`plan:${'a'.repeat(40)}`)).toBe(true);
    expect(isSignupIntent('plan:')).toBe(false);
    expect(isSignupIntent(`plan:${'a'.repeat(41)}`)).toBe(false);
  });

  it('accepts only lower-case letters, digits, underscore and hyphen in a plan key', () => {
    expect(isSignupIntent('plan:a1_b-2')).toBe(true);
    expect(isSignupIntent('plan:Ace')).toBe(false);
    expect(isSignupIntent('plan:a b')).toBe(false);
    expect(isSignupIntent('xplan:ace')).toBe(false);
    expect(isSignupIntent('plan:ace\n')).toBe(false);
  });

  it('sends an organisation plan to the organisation setup and keeps a personal plan key', () => {
    expect(planIntent({ key: 'launch', scope: 'organization' })).toBe('university-plan');
    expect(planIntent({ key: 'ace', scope: 'user' })).toBe('plan:ace');
  });
});
