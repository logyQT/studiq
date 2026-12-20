import { Pagination, PaginationNext, PaginationPrevious } from '@studiq/ui';
import { NextIntlClientProvider } from 'next-intl';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import pl from '@/i18n/messages/pl.json';

// #1579: the accessible names and the visible words of pagination come from the catalogue.

describe('pagination labels', () => {
  it('reads Polish in the `pl` locale', () => {
    const markup = renderToStaticMarkup(
      createElement(
        NextIntlClientProvider,
        { locale: 'pl', messages: pl },
        createElement(
          Pagination,
          null,
          createElement(PaginationPrevious),
          createElement(PaginationNext),
        ),
      ),
    );

    for (const name of ['Paginacja', 'Poprzednia strona', 'Następna strona']) {
      expect(markup).toContain(`aria-label="${name}"`);
    }
    expect(markup).toContain('>Wstecz<');
    expect(markup).toContain('>Dalej<');
  });
});
