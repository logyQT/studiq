/**
 * Forwarding guard for `CommandDialog`'s `shouldFilter` prop (#1789).
 *
 * The palette passes `shouldFilter={false}` to stop cmdk filtering a row the
 * server already ranked. The prop only works if `CommandDialog` hands it to
 * `Command`; a swallowed prop would silently restore the defect. The dialog is
 * portaled, so the dialog parts and `cmdk`'s `Command` become recorders here.
 */

import type * as React from 'react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import { CommandDialog } from '@studiq/ui/components/ui/command';
import en from '@/i18n/messages/en.json';

vi.mock('cmdk', async () => {
  const react = await vi.importActual<typeof React>('react');
  return {
    Command(props: { shouldFilter?: boolean; children?: React.ReactNode }) {
      return react.createElement(
        'div',
        { 'data-should-filter': String(props.shouldFilter) },
        props.children,
      );
    },
  };
});

vi.mock('@studiq/ui/components/ui/dialog', async () => {
  const react = await vi.importActual<typeof React>('react');
  const box = (tag: string) =>
    function MockBox(props: { children?: React.ReactNode }) {
      return react.createElement(tag, null, props.children);
    };
  return {
    Dialog: box('div'),
    DialogContent: box('div'),
    DialogHeader: box('div'),
    DialogTitle: box('h2'),
    DialogDescription: box('p'),
  };
});

function render(shouldFilter?: boolean): string {
  return renderToStaticMarkup(
    createElement(
      NextIntlClientProvider,
      { locale: 'en', messages: en, timeZone: 'UTC' },
      createElement(
        CommandDialog as React.ComponentType<Record<string, unknown>>,
        // `open` keeps the dialog mounted; the mocked Dialog renders it inline.
        { open: true, onOpenChange: () => {}, shouldFilter },
        'row',
      ),
    ),
  );
}

describe('command dialog shouldFilter', () => {
  it('forwards shouldFilter={false} to cmdk', () => {
    expect(render(false)).toContain('data-should-filter="false"');
  });

  it('leaves cmdk at its default when the prop is absent', () => {
    expect(render()).toContain('data-should-filter="undefined"');
  });
});
