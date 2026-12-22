import { resolveRequestSurface } from '@/lib/surface';
import { describe, expect, it } from 'vitest';

describe('resolveRequestSurface', () => {
  it('keeps every public and auth page on the public surface', () => {
    for (const path of [
      '/',
      '/pricing',
      '/features',
      '/contact',
      '/terms',
      '/privacy',
      '/status',
      '/login',
      '/register',
      '/password/reset',
      '/password/update',
      '/join',
      '/apparently-not-app',
      '/managex',
    ]) {
      expect(resolveRequestSurface(path), path).toBe('public');
    }
  });

  it('marks product pages as the app surface', () => {
    for (const path of [
      '/app',
      '/app/study',
      '/edu',
      '/edu/assignments',
      '/manage',
      '/manage/settings',
      '/setup',
      '/dashboard',
      '/checkout',
      '/billing/success',
    ]) {
      expect(resolveRequestSurface(path), path).toBe('app');
    }
  });

  it('ignores a query string when classifying', () => {
    expect(resolveRequestSurface('/pricing?from=app')).toBe('public');
    expect(resolveRequestSurface('/app?from=pricing')).toBe('app');
  });
});
