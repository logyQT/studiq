import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ pending: false }));

vi.mock('@/hooks/use-entitlement', () => ({
  useEntitlement: () => () => false,
}));

vi.mock('@/hooks/use-api', () => ({
  useApiQuery: () => ({ data: { enabled: true }, isError: false, isPending: api.pending }),
}));

vi.mock('@/components/providers/AuthProvider', () => ({
  useAuth: () => ({ user: { id: 'u1' } }),
}));

vi.mock('@/lib/ai-byok', () => ({
  readAiByok: () => ({ apiKey: 'sk-stored', savedAt: null }),
  subscribeAiByok: () => () => {},
}));

import {
  isAiAccessResolved,
  resolveAiAccess,
  useAiAccess,
  useAiAccessStatus,
} from '@/hooks/use-ai-access';

function Probe() {
  return createElement('span', null, useAiAccess() ? 'yes' : 'no');
}

function StatusProbe() {
  const status = useAiAccessStatus();
  return createElement('span', null, `${status.canUse}:${status.resolved}`);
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

describe('isAiAccessResolved', () => {
  it('is unresolved while either answer is outstanding', () => {
    expect(isAiAccessResolved({ capabilityPending: true, keyResolved: true })).toBe(false);
    expect(isAiAccessResolved({ capabilityPending: false, keyResolved: false })).toBe(false);
  });

  it('is resolved once both answers are in', () => {
    expect(isAiAccessResolved({ capabilityPending: false, keyResolved: true })).toBe(true);
  });
});

describe('useAiAccessStatus', () => {
  it('reports an unresolved access while the stored-key read has not happened', () => {
    // The chat screen renders a skeleton, not the locked card, until this is final.
    expect(renderToStaticMarkup(createElement(StatusProbe))).toBe('<span>false:false</span>');
  });

  it('reports an unresolved access while the capability query is pending', () => {
    api.pending = true;

    expect(renderToStaticMarkup(createElement(StatusProbe))).toBe('<span>false:false</span>');

    api.pending = false;
  });
});
