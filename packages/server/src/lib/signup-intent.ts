/**
 * What the visitor wanted when they clicked a call to action (#1192). A button sends a key, never
 * a path. The key travels with the account to the activation, where this file alone turns it into
 * a destination. A key without a destination keeps the usual landing.
 */
const DESTINATIONS = new Map<string, string | null>([
  ['start-learning', null],
  ['start-quiz', '/app/study/quiz'],
  ['free-plan', null],
  ['premium-plan', null],
  ['university-plan', '/setup/org'],
]);

/** The tile of one plan of the pricing pages. It is recorded and has no destination yet. */
const PLAN_INTENT = /^plan:[a-z0-9_-]{1,40}$/;

export function isSignupIntent(value: unknown): value is string {
  return typeof value === 'string' && (DESTINATIONS.has(value) || PLAN_INTENT.test(value));
}

/** The path after activation, or null for the usual one. */
export function signupDestination(intent: unknown): string | null {
  return typeof intent === 'string' ? (DESTINATIONS.get(intent) ?? null) : null;
}

/** An organisation plan is bought by a manager, who has an organisation to set up first. */
export function planIntent(plan: { key: string; scope: string }): string {
  return plan.scope === 'organization' ? 'university-plan' : `plan:${plan.key}`;
}

export function registerHref(intent: string): string {
  return `/register?intent=${encodeURIComponent(intent)}`;
}
