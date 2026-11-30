import { assertE2eAppTarget } from '#test/helpers/e2e-app-url';
import { sandboxAppUrl } from '#test/stripe/sandbox';

/**
 * Refuse a canary run that names no app, and prove the named app answers.
 *
 * The config resolves the URL but never throws, because Playwright tooling also
 * reads it; the refusal belongs here. `STRIPE_SANDBOX_APP_URL` is the explicit
 * target; otherwise the repository's e2e resolution applies, and outside CI a
 * run with nothing recorded stops before it can drive a stranger's build.
 */
export default async function globalSetup(): Promise<void> {
  if (process.env.STRIPE_SANDBOX_BROWSER !== 'true') return;

  const appUrl = sandboxAppUrl();
  if (!appUrl) {
    throw new Error(
      [
        'stripe canary: no app URL. Set STRIPE_SANDBOX_APP_URL to the app served with PAYMENT_DRIVER=stripe and the sandbox key.',
        'There is no default: a local run must name the app it pays against.',
      ].join('\n'),
    );
  }

  await assertE2eAppTarget({ env: { ...process.env, E2E_APP_URL: appUrl } });
}
