import { NextIntlClientProvider } from 'next-intl';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BackLink } from '@/components/shared/back-link';
import en from '@/i18n/messages/en.json';

/**
 * #1683 — the back control is one anchor. A `Button` rendered as its own element
 * inside the `Link` is a `<button>` in an `<a>`, and one action then costs two
 * Tab stops.
 */
function render(props: Parameters<typeof BackLink>[0]): string {
  return renderToStaticMarkup(
    createElement(
      NextIntlClientProvider,
      { locale: 'en', messages: en },
      createElement(BackLink, props),
    ),
  );
}

describe('BackLink', () => {
  it('renders a button variant as one anchor and no button', () => {
    const markup = render({ href: '/edu/flashcards', variant: 'ghost' });

    expect(markup.match(/<a /g), 'one anchor').toHaveLength(1);
    expect(markup, 'no button').not.toContain('<button');
    expect(markup, 'goes where it is told').toContain('href="/edu/flashcards"');
  });

  it('falls back to Common.common_back when no label is given', () => {
    expect(render({ href: '/edu' })).toContain('>Back<');
  });

  it('renders the icon the union names, not a passed component', () => {
    expect(render({ href: '/app/study/quiz', variant: 'outline', icon: 'eye' })).toContain(
      'lucide-eye',
    );
    expect(render({ href: '/edu' })).toContain('lucide-arrow-left');
  });
});
