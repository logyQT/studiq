import { NextIntlClientProvider } from 'next-intl';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { SessionMissedCards } from '@/components/flashcards/session-missed-cards';
import en from '@/i18n/messages/en.json';

// #1350: the summary of a review session lists the cards the student got wrong.

vi.mock('@/components/shared/markdown-renderer', () => ({
  MarkdownRenderer: ({ content }: { content: string }) => content,
}));

function render(fronts: string[]) {
  return renderToStaticMarkup(
    createElement(
      NextIntlClientProvider,
      { locale: 'en', messages: en, timeZone: 'UTC' },
      createElement(SessionMissedCards, {
        cards: fronts.map((front) => ({ id: front, front })),
        onCram: vi.fn(),
      }),
    ),
  );
}

describe('missed cards of a session summary (#1350)', () => {
  it('lists the given cards and offers to cram that many', () => {
    const html = render(['first miss', 'second miss']);

    expect(html).toContain('Missed (2)');
    expect(html.match(/<li/g)).toHaveLength(2);
    expect(html).toContain('first miss');
    expect(html).toContain('Cram these 2 now');
  });

  it('shows no list and no button when nothing was missed', () => {
    const html = render([]);

    expect(html).toContain('No mistakes this session');
    expect(html).not.toContain('<button');
    expect(html).not.toContain('<li');
  });
});
