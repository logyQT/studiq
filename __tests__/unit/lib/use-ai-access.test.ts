import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/hooks/use-entitlement', () => ({
  useEntitlement: () => () => false,
}));

vi.mock('@/hooks/use-api', () => ({
  useApiQuery: () => ({ data: { enabled: true }, isError: false }),
}));

vi.mock('@/components/providers/AuthProvider', () => ({
  useAuth: () => ({ user: { id: 'u1' } }),
}));

vi.mock('@/lib/ai-byok', () => ({
  readAiByok: () => ({ apiKey: 'sk-stored', savedAt: null }),
  subscribeAiByok: () => () => {},
}));

import { resolveAiAccess, useAiAccess } from '@/hooks/use-ai-access';

function Probe() {
  return createElement('span', null, useAiAccess() ? 'yes' : 'no');
}

describe('resolveAiAccess', () => {
  const base = {
    entitled: false,
    capabilityEnabled: false,
    capabilityFailed: false,
    hasStoredKey: false,
  };

  it('opens on the entitlement alone', () => {
    expect(resolveAiAccess({ ...base, entitled: true })).toBe(true);
  });

  it('opens only when the capability is enabled and a key is stored', () => {
    expect(resolveAiAccess({ ...base, capabilityEnabled: true, hasStoredKey: true })).toBe(true);
    expect(resolveAiAccess({ ...base, capabilityEnabled: true })).toBe(false);
    expect(resolveAiAccess({ ...base, hasStoredKey: true })).toBe(false);
  });

  it('stays closed when the capability read failed, even with a stored key', () => {
    expect(
      resolveAiAccess({
        ...base,
        capabilityEnabled: true,
        hasStoredKey: true,
        capabilityFailed: true,
      }),
    ).toBe(false);
  });
});

describe('useAiAccess', () => {
  it('is false during SSR and hydration, before the stored key is read', () => {
    // The entitlement is off and the capability says yes: only the stored key
    // could open it, and that read happens in an effect, never during SSR.
    expect(renderToStaticMarkup(createElement(Probe))).toBe('<span>no</span>');
  });
});
