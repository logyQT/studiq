import {
  isPurchaseIntent,
  isSignupIntent,
  planIntent,
  registerHref,
} from '@studiq/server/lib/signup-intent';
import { describe, expect, it } from 'vitest';

describe('sign-up intent (#1192)', () => {
  it.each([
    'start-learning',
    'start-quiz',
    'free-plan',
    'premium-plan',
    'university-plan',
    'plan:ace',
  ])('accepts the allowlisted key %s', (intent) => {
    expect(isSignupIntent(intent)).toBe(true);
  });

  it.each([
    '/manage',
    'https://evil.example',
    '/register?intent=start-quiz',
    '__proto__',
    'constructor',
    'plan:../x',
    'plan:',
    7,
    null,
    undefined,
    // Coerces to an allowed key when matched as text, so only the type check refuses it.
    { toString: () => 'plan:ace' },
  ])('refuses %s', (value) => {
    expect(isSignupIntent(value)).toBe(false);
    expect(registerHref(value)).toBe('/register');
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

  it('maps an organization plan to the institution intent and a personal plan to its key', () => {
    expect(planIntent({ key: 'launch', scope: 'organization' })).toBe('university-plan');
    expect(planIntent({ key: 'plus', scope: 'personal' })).toBe('plan:plus');
    expect(planIntent({ key: 'Ace', scope: 'personal' })).toBeNull();
    expect(planIntent({ key: '', scope: 'personal' })).toBeNull();
  });

  it('encodes the register href for a valid key and leaves an invalid one plain', () => {
    expect(registerHref('start-learning')).toBe('/register?intent=start-learning');
    expect(registerHref('plan:ace')).toBe('/register?intent=plan%3Aace');
    expect(registerHref('university-plan')).toBe('/register?intent=university-plan');
    expect(registerHref(null)).toBe('/register');
    expect(registerHref('plan:Ace')).toBe('/register');
  });

  it('separates purchase intents from the other hints', () => {
    for (const intent of ['premium-plan', 'university-plan', 'plan:plus', 'plan:pro']) {
      expect(isPurchaseIntent(intent), intent).toBe(true);
    }
    for (const intent of [
      'free-plan',
      'start-learning',
      'start-quiz',
      'plan:free',
      'unknown',
      'plan:Ace',
      null,
    ]) {
      expect(isPurchaseIntent(intent), String(intent)).toBe(false);
    }
  });

  it('does not treat the personal Free plan row as a purchase', () => {
    expect(planIntent({ key: 'free', scope: 'personal' })).toBe('plan:free');
    expect(isPurchaseIntent(planIntent({ key: 'free', scope: 'personal' }))).toBe(false);
    expect(isPurchaseIntent(planIntent({ key: 'plus', scope: 'personal' }))).toBe(true);
  });
});
