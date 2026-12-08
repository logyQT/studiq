/**
 * Guard for the delete confirmation naming its object (#1839).
 *
 * The dialog used to take a generic title only, so a mis-opened row looked identical
 * to the intended one. It now takes an optional `subject`, which the heading quotes;
 * this file pins the named heading in both locales, the unnamed fallback that the
 * other call sites still use, and the truncation of a long question. Dialog content
 * renders through a portal that a static render skips, so the dialog parts become
 * plain wrappers here.
 */

import type * as Ui from '@studiq/ui';
import type * as React from 'react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import { DeleteConfirmDialog } from '@/components/shared/delete-confirm-dialog';
import en from '@/i18n/messages/en.json';
import pl from '@/i18n/messages/pl.json';

vi.mock('@studiq/ui', async (importOriginal) => {
  const react = await vi.importActual<typeof React>('react');
  const wrapper = ({ children }: { children?: React.ReactNode }) =>
    react.createElement('div', null, children);
  return {
    ...(await importOriginal<typeof Ui>()),
    Dialog: wrapper,
    DialogContent: wrapper,
    DialogDescription: wrapper,
    DialogFooter: wrapper,
    DialogHeader: wrapper,
    DialogTitle: wrapper,
  };
});

const noop = () => {};
const messages = { en: { Common: en.Common }, pl: { Common: pl.Common } } as const;

interface RenderProps {
  locale?: 'en' | 'pl';
  title?: string;
  subject?: string;
}

function render({ locale = 'en', title = 'Delete role', subject }: RenderProps): string {
  return renderToStaticMarkup(
    createElement(
      NextIntlClientProvider,
      { locale, messages: messages[locale], timeZone: 'UTC' },
      createElement(DeleteConfirmDialog, {
        open: true,
        onOpenChange: noop,
        onConfirm: noop,
        title,
        subject,
        description: 'This action cannot be undone.',
        cancelText: 'Cancel',
        confirmText: 'Delete',
      }),
    ),
  );
}

describe('delete confirmation subject', () => {
  it('quotes the named object in the heading', () => {
    expect(render({ subject: 'Owner' })).toContain('Delete role “Owner”');
  });

  it('uses the locale’s quotation marks', () => {
    expect(render({ locale: 'pl', title: 'Usunąć rolę', subject: 'Właściciel' })).toContain(
      'Usunąć rolę „Właściciel”',
    );
  });

  it('keeps the caller’s heading when the object has no name', () => {
    const markup = render({ title: 'Delete Role?' });

    expect(markup).toContain('Delete Role?');
    expect(markup).not.toContain('“');
  });

  it('falls back to the caller’s heading for an empty name', () => {
    expect(render({ title: 'Delete Role?', subject: '  ' })).toContain('Delete Role?');
  });

  it('cuts a long name on a word boundary and drops its tail', () => {
    const subject =
      'Explain why the pressure of a gas rises when its volume falls at a constant temperature';
    const markup = render({ title: 'Delete question', subject });
    const quoted = markup.slice(markup.indexOf('“') + 1, markup.indexOf('”'));
    const shown = quoted.slice(0, -1);

    expect(markup).toContain('Delete question “Explain why the pressure of a gas rises');
    expect(quoted, 'the heading ends with an ellipsis').toMatch(/…$/);
    expect(markup, 'the tail of a long question is not shown').not.toContain('temperature');
    expect(subject.startsWith(shown), 'the shown text is a prefix of the name').toBe(true);
    expect(subject[shown.length], 'the cut lands on a word boundary').toBe(' ');
  });

  it('keeps the description and both buttons', () => {
    const markup = render({ subject: 'Owner' });

    expect(markup).toContain('This action cannot be undone.');
    expect(markup).toContain('Cancel');
    expect(markup).toContain('Delete');
  });
});
