import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it } from 'vitest';
import { PageGrid } from '@/components/shared/page-grid';
import en from '@/i18n/messages/en.json';

function render(cols?: 3 | 4): string {
  return renderToStaticMarkup(
    createElement(
      NextIntlClientProvider,
      { locale: 'en', messages: en, timeZone: 'UTC' },
      createElement(PageGrid, { cols }, createElement('div', null, 'Card')),
    ),
  );
}

describe('PageGrid', () => {
  it('uses an 18rem auto-fill minimum and gap-5 for four columns', () => {
    const markup = render(4);

    expect(markup).toContain(
      'grid-template-columns:repeat(auto-fill, minmax(min(100%, 18rem), 1fr))',
    );
    expect(markup).toContain('gap-5');
  });

  it('uses a 20rem auto-fill minimum for the default three columns', () => {
    const markup = render();

    expect(markup).toContain(
      'grid-template-columns:repeat(auto-fill, minmax(min(100%, 20rem), 1fr))',
    );
    expect(markup).toContain('gap-5');
  });
});
