import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it } from 'vitest';
import { SetupProgress } from '@/components/setup/setup-progress';
import { SetupDone } from '@/components/setup/setup-done';
import { AccountType } from '@studiq/authz';
import pl from '@/i18n/messages/pl.json';

/**
 * Criterion 11 and the Done half of criterion 12 (ADR-0016 §4.6): the sentence
 * is the status live region, the bar is decoration, and the change-role line
 * appears once.
 */
function renderProgress(
  label: string | null,
  progress: { completed: number; total: number } | null,
) {
  return renderToStaticMarkup(createElement(SetupProgress, { label, progress }));
}

function renderDone() {
  return renderToStaticMarkup(
    createElement(
      NextIntlClientProvider,
      { locale: 'pl', messages: pl, timeZone: 'UTC' },
      createElement(SetupDone, { persona: AccountType.EDUCATOR, onGo: () => {} }),
    ),
  );
}

describe('SetupProgress', () => {
  it('renders the sentence inside the output element', () => {
    const markup = renderProgress('Ostatni krok: przygotuj swoją przestrzeń.', {
      completed: 2,
      total: 3,
    });

    // `<output>` carries the implicit ARIA role `status`; an explicit role on
    // it is redundant and lint rejects it.
    expect(markup).toMatch(/<output\b/);
    expect(markup).toContain('Ostatni krok: przygotuj swoją przestrzeń.');
  });

  it('keeps the bar out of the accessibility tree and puts no fraction in the text', () => {
    const markup = renderProgress('Ostatni krok: przygotuj swoją przestrzeń.', {
      completed: 2,
      total: 3,
    });
    const text = markup.replace(/<[^>]*>/g, '');

    expect(markup).toContain('aria-hidden="true"');
    expect(text).not.toMatch(/\d+\s*\/\s*\d+/);
    expect(text).not.toContain('%');
    expect(text).not.toMatch(/krok\s+\d+\s+z\s+\d+/i);
  });

  it('renders no bar once the first run is complete', () => {
    const markup = renderProgress('Gotowe. Miłej pracy.', null);

    expect(markup).not.toContain('aria-hidden="true"');
  });

  it('renders no status element while there is no sentence to announce', () => {
    const markup = renderProgress(null, null);

    expect(markup).not.toContain('<output');
  });
});

describe('SetupDone', () => {
  it('shows the change-role line once', () => {
    const markup = renderDone();
    const occurrences = markup.split('Rolę możesz zmienić w ustawieniach konta.').length - 1;

    expect(occurrences).toBe(1);
  });
});
