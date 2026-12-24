import { afterEach, describe, expect, it, vi } from 'vitest';
import { browserStorage } from '@/lib/browser-storage';

afterEach(() => vi.unstubAllGlobals());

describe('browserStorage', () => {
  it('returns localStorage', () => {
    const localStorage = {};
    vi.stubGlobal('window', { localStorage });

    expect(browserStorage()).toBe(localStorage);
  });

  it('returns null when the browser refuses the property itself', () => {
    vi.stubGlobal('window', {
      get localStorage(): never {
        throw new Error('SecurityError');
      },
    });

    expect(browserStorage()).toBeNull();
  });

  it('returns null on the server', () => {
    vi.stubGlobal('window', undefined);

    expect(browserStorage()).toBeNull();
  });
});
