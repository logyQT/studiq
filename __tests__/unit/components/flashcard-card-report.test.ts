/**
 * Guard for the flashcard card's report item (#1771).
 *
 * The card rendered the item from `fc.question_id` alone while its handler
 * called `onReport?.()`. The educator deck view passes no `onReport`, so a
 * question-linked card there showed an item that closed the menu and did
 * nothing. The item shows only when the card has the handler too. The dropdown
 * content is portaled and only mounted while open, so the menu parts are plain
 * wrappers here, as in the kit's render test, and each item records its action.
 */

import type { Flashcard } from '@studiq/server/models/flashcard.model';
import type * as Ui from '@studiq/ui';
import { createTranslator, NextIntlClientProvider } from 'next-intl';
import type * as React from 'react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FlashcardCard } from '@/components/flashcards/cards/flashcard-card';
import en from '@/i18n/messages/en.json';

const REPORT_LABEL = 'Report an issue';

const recorded = vi.hoisted(() => ({
  items: [] as Array<{ label: string; onSelect: () => void }>,
}));

vi.mock('@/components/shared/markdown-renderer', async () => {
  const react = await vi.importActual<typeof React>('react');
  return {
    MarkdownRenderer: ({ content }: { content: string }) =>
      react.createElement('span', null, content),
  };
});

vi.mock('@studiq/ui', async (importOriginal) => {
  const react = await vi.importActual<typeof React>('react');
  const container = (tag: string) =>
    function MockPart({ children }: { children?: React.ReactNode }) {
      return react.createElement(tag, null, children);
    };
  return {
    ...(await importOriginal<typeof Ui>()),
    DropdownMenu: container('div'),
    DropdownMenuTrigger: container('div'),
    DropdownMenuContent: container('div'),
    DropdownMenuSeparator: () => react.createElement('hr'),
    DropdownMenuItem: function MockItem({
      children,
      onSelect,
    }: {
      children?: React.ReactNode;
      onSelect?: () => void;
    }) {
      const label = react.Children.toArray(children)
        .filter((child) => typeof child === 'string' || typeof child === 'number')
        .join('');
      if (onSelect) recorded.items.push({ label, onSelect });
      return react.createElement('div', { 'data-slot': 'dropdown-menu-item' }, children);
    },
    DropdownMenuSub: container('div'),
    DropdownMenuSubTrigger: container('div'),
    DropdownMenuSubContent: container('div'),
  };
});

const fc: Flashcard = {
  id: '6b1f0e59-3f4c-4b8e-9a75-2c3d4e5f6a7b',
  front: 'What is a cell?',
  back: 'The smallest unit of life.',
  created_by: '8f14e45f-ceea-467f-a1c5-1a2b3c4d5e6f',
  deck_id: '2f7a1e59-3f4c-4b8e-9a75-2c3d4e5f6a7b',
  question_id: 'a4a2d3c1-5e6f-4a7b-8c9d-0e1f2a3b4c5d',
};

const t = createTranslator({ locale: 'en', messages: en, namespace: 'EduDeckViewPage' });
const noop = () => {};

function renderCard(onReport?: (flashcard: Flashcard) => void): string {
  return renderToStaticMarkup(
    createElement(
      NextIntlClientProvider,
      { locale: 'en', messages: en, timeZone: 'UTC' },
      createElement(FlashcardCard, {
        fc,
        canUpdate: true,
        canDelete: true,
        topics: [],
        t,
        selected: false,
        selectable: false,
        onEdit: noop,
        onDelete: noop,
        onMove: noop,
        onCopy: noop,
        onReport,
        onAddTopic: noop,
        onManageTopics: noop,
        onViewByTopic: noop,
      }),
    ),
  );
}

beforeEach(() => {
  recorded.items.length = 0;
});

describe('flashcard card report item', () => {
  it('renders no report item when the card has no report handler', () => {
    const markup = renderCard();

    expect(markup).not.toContain(REPORT_LABEL);
    expect(recorded.items.map((item) => item.label)).not.toContain(REPORT_LABEL);
  });

  it('renders the report item and runs the handler once when the card has one', () => {
    const onReport = vi.fn<(flashcard: Flashcard) => void>();

    const markup = renderCard(onReport);
    expect(markup).toContain(REPORT_LABEL);

    const report = recorded.items.find((item) => item.label === REPORT_LABEL);
    if (!report) throw new Error('the card rendered no report item');
    report.onSelect();

    expect(onReport).toHaveBeenCalledTimes(1);
    expect(onReport).toHaveBeenCalledWith(fc);
  });
});
