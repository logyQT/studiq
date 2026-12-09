import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The hook's wiring guards. The resolver rules have behaviour tests in
 * `__tests__/unit/lib/setup.test.ts`; this suite pins the three lines that feed
 * them, because the project has no React hook renderer and a rule that is not
 * passed its input is the same defect as a missing rule:
 *
 * - R3: the claim wait is passed to the resolver, and the claim outranks a local
 *   choice.
 * - M1: the finalize response's destination is stored and preferred.
 * - M3: `setup.started` is gated by the settled state read and the marker.
 */
function hookSource(): string {
  return fs.readFileSync(path.join(process.cwd(), 'apps/web/src/hooks/use-setup-flow.ts'), 'utf8');
}

describe('useSetupFlow wiring', () => {
  it('waits for the auth claim and lets the claim outrank a local choice (R3)', () => {
    const source = hookSource();

    expect(source).toContain('isAuthPending: authLoading');
    expect(source).toContain('const effectivePersona = claim ?? chosenPersona;');
  });

  it('stores the finalize response destination and prefers it (M1)', () => {
    const source = hookSource();

    expect(source).toContain('setResponseDestination(response.destination)');
    expect(source).toContain('resolveDoneDestination(responseDestination, state)');
  });

  it('gates setup.started on the settled state read and the marker (M3)', () => {
    const source = hookSource();

    expect(source).toContain('shouldEmitSetupStarted({');
    expect(source).toContain('stateResolved: stateQuery.isSuccess');
  });
});
