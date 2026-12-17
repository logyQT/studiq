/**
 * Render guard for the staging notice. The popover content is portaled and only
 * opens on click, so the popover parts become plain wrappers here to expose the
 * help copy in the static markup.
 */

import type * as Ui from '@studiq/ui';
import type * as React from 'react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { StagingBanner } from '@/components/layout/StagingBanner';
import {
  STAGING_BANNER_MAX_AGE_SECONDS,
  STAGING_BANNER_NEVER_MAX_AGE_SECONDS,
  serializeStagingBannerCookie,
} from '@/components/layout/staging-banner.constants';

vi.mock('@studiq/ui', async (importOriginal) => {
  const react = await vi.importActual<typeof React>('react');
  const container = (slot: string) =>
    function MockPart({ children }: { children?: React.ReactNode }) {
      return react.createElement('div', { 'data-slot': slot }, children);
    };
  return {
    ...(await importOriginal<typeof Ui>()),
    Popover: container('popover'),
    PopoverTrigger: container('popover-trigger'),
    PopoverContent: container('popover-content'),
  };
});

describe('StagingBanner', () => {
  it('renders the notice, both dismiss actions and the staging limits', () => {
    const markup = renderToStaticMarkup(
      createElement(StagingBanner, { initiallyDismissed: false }),
    );

    expect(markup).toContain('Notice - Staging environment');
    expect(markup).toContain('Dismiss for 1 hour');
    expect(markup).toContain('Never show again');
    expect(markup).toContain('aria-label="About this staging environment"');
    expect(markup).toContain('This is not the real StudiQ app.');
    expect(markup).toContain(
      'Products and plans shown here are not for sale. No payment is collected.',
    );
    expect(markup).toContain(
      'This environment is for testing only. Do not rely on it for real study or work.',
    );
    expect(markup).toContain('Features can change or break without notice, and data can be reset.');
  });

  it('renders nothing when the dismissal cookie is present', () => {
    const markup = renderToStaticMarkup(createElement(StagingBanner, { initiallyDismissed: true }));

    expect(markup).toBe('');
  });

  it('serializes an hour cookie for Dismiss and a 400-day cookie for Never show again', () => {
    expect(serializeStagingBannerCookie(STAGING_BANNER_MAX_AGE_SECONDS, false)).toBe(
      'staging-banner-dismissed=1; Max-Age=3600; Path=/; SameSite=Lax',
    );
    expect(serializeStagingBannerCookie(STAGING_BANNER_NEVER_MAX_AGE_SECONDS, true)).toBe(
      'staging-banner-dismissed=1; Max-Age=34560000; Path=/; SameSite=Lax; Secure',
    );
  });
});
