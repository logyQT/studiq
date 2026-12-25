/**
 * The closed vocabulary of sign-up intent (#1192). A CTA carries a key, never
 * a path or a claim, through `/register` into `user_metadata.signup_intent`.
 * The key is a first-run hint only (ADR-0016 §4.1): the setup shell reads it
 * from `/setup/state` while `setup_completed_at` is null and uses it to mark the
 * institution link or choose a student's Done target. It is never an authority,
 * never a persona write and never a URL parameter on `/setup`.
 */
const SIGNUP_INTENTS = new Set<string>([
  'start-learning',
  'start-quiz',
  'free-plan',
  'premium-plan',
  'university-plan',
]);

/** One plan tile of the pricing pages: recorded as plan:<key>, bounded to 40 characters. */
const PLAN_INTENT = /^plan:[a-z0-9_-]{1,40}$/;

export type SignupIntent =
  | 'start-learning'
  | 'start-quiz'
  | 'free-plan'
  | 'premium-plan'
  | 'university-plan'
  | `plan:${string}`;

export function isSignupIntent(value: unknown): value is SignupIntent {
  return typeof value === 'string' && (SIGNUP_INTENTS.has(value) || PLAN_INTENT.test(value));
}

/** A purchase intent lands the first Done on the persona's upgrade page. */
export function isPurchaseIntent(value: unknown): value is SignupIntent {
  // The Free plan row carries `plan:free`; it is not a purchase (#1192).
  if (value === 'plan:free') return false;
  return (
    typeof value === 'string' &&
    (value === 'premium-plan' || value === 'university-plan' || PLAN_INTENT.test(value))
  );
}

/**
 * The key a pricing row sends. An organization plan maps to the institution
 * intent; a personal plan keeps its own key. An invalid key gives no intent.
 */
export function planIntent(plan: { key: string; scope: string }): SignupIntent | null {
  if (plan.scope === 'organization') return 'university-plan';
  const intent = `plan:${plan.key}`;
  return isSignupIntent(intent) ? intent : null;
}

/** The register link for a valid intent, or the plain `/register` without one. */
export function registerHref(intent: unknown): string {
  return isSignupIntent(intent) ? `/register?intent=${encodeURIComponent(intent)}` : '/register';
}
