import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The hook's remaining wiring guards. The rules themselves have behaviour tests
 * in `__tests__/unit/lib/setup.test.ts`, and the auth wait plus the persona
 * selection have a render-level test in `__tests__/unit/app/setup-shell.test.ts`.
 *
 * Two lines stay here because the server renderer runs no effect and no
 * re-render: the stored response destination and the settled-state gate are only
 * observable after a state update or an effect. Each pin is the exact value the
 * hook passes, so a mutation that changes the value is caught. A mutation that
 * keeps the literal and ANDs a false condition is not caught here.
 */
function hookSource(): string {
  return fs
    .readFileSync(path.join(process.cwd(), 'apps/web/src/hooks/use-setup-flow.ts'), 'utf8')
    .replace(/\s+/g, ' ');
}

describe('useSetupFlow wiring', () => {
  it('stores the finalize response destination and prefers it', () => {
    const source = hookSource();

    expect(source).toContain('setResponseDestination(response.destination)');
    expect(source).toContain(
      'resolveDoneDestination( responseDestination, state, responseDoneDestination, );',
    );
    expect(source).toContain('const signupIntent = stateQuery.data?.signupIntent ?? null;');
    expect(source).toContain('setResponseDoneDestination(');
    expect(source).toContain('resolveFinalizeDoneTarget({');
  });

  it('passes the /setup/state sign-up hint into the resolver', () => {
    const source = hookSource();

    expect(source).toContain('signupIntent: stateQuery.data?.signupIntent ?? null');
  });

  it('gates setup.started on the settled state read and the marker', () => {
    const source = hookSource();

    expect(source).toContain('shouldEmitSetupStarted({');
    expect(source).toContain('stateResolved: stateQuery.isSuccess');
  });

  it('flags a failed session refresh, then clears the flag on the next attempt', () => {
    const source = hookSource();

    expect(source).toContain('setRefreshFailed(false);');
    expect(source).toContain('setRefreshFailed(true);');
  });
});
