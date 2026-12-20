import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { Sonner } from '@studiq/ui';
import { describe, expect, it, vi } from 'vitest';
import { clearRatingsUnsaved, warnRatingsUnsaved } from '@/lib/practice-save-warning';
import en from '@/i18n/messages/en.json';
import pl from '@/i18n/messages/pl.json';

const sonner = vi.hoisted(() => ({
  toast: { error: vi.fn(), dismiss: vi.fn() },
  toasterProps: undefined as { toastOptions?: { closeButtonAriaLabel?: string } } | undefined,
}));
vi.mock('sonner', () => ({
  toast: sonner.toast,
  Toaster: (props: { toastOptions?: { closeButtonAriaLabel?: string } }) => {
    sonner.toasterProps = props;
    return null;
  },
}));
vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }));

function closeLabel(locale: 'en' | 'pl'): string | undefined {
  renderToStaticMarkup(
    createElement(
      NextIntlClientProvider,
      { locale, messages: locale === 'en' ? en : pl, timeZone: 'UTC' },
      createElement(Sonner, {}),
    ),
  );
  return sonner.toasterProps?.toastOptions?.closeButtonAriaLabel;
}

describe('the unsaved ratings warning (#1910)', () => {
  it('stays until it is dismissed, can be closed, and is dismissed by the same id', () => {
    warnRatingsUnsaved('not saved');
    clearRatingsUnsaved();

    expect(sonner.toast.error).toHaveBeenCalledWith('not saved', {
      id: 'practice-save-failed',
      duration: Number.POSITIVE_INFINITY,
      closeButton: true,
    });
    expect(sonner.toast.dismiss).toHaveBeenCalledWith('practice-save-failed');
  });

  it('localizes the close button of its toast in both locales', () => {
    expect(closeLabel('en')).toBe('Close');
    expect(closeLabel('pl')).toBe('Zamknij');
  });
});
