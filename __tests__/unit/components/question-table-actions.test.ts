/**
 * Guard for the question table's row menu (#1800).
 *
 * Every row used to render up to six icon-only buttons, and each copy of them
 * carried its own trigger, accessible names and propagation stop. The row now
 * renders one kit menu; these tests hold the item set and its kit order, the
 * report gate, and the rule that a menu click never reaches the row.
 *
 * The dropdown content is portaled and only mounted while open, so the menu
 * parts become plain wrappers here — the same approach the kit's render test
 * uses — and each wrapper records its items and its click boundary. A menu
 * stays in the row's React subtree, so React delivers its click to the row
 * next: the boundary is walked the way React walks it.
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { Question } from '@studiq/server/models/question.model';
import type * as Ui from '@studiq/ui';
import { createTranslator, NextIntlClientProvider } from 'next-intl';
import type * as React from 'react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QuestionTable } from '@/components/questions/shared/question-table';
import en from '@/i18n/messages/en.json';
import pl from '@/i18n/messages/pl.json';

interface ClickEvent {
  stopped: boolean;
  stopPropagation: () => void;
}

type ClickHandler = (event: ClickEvent) => void;

interface RecordedItem {
  label: string;
  onSelect?: () => void;
  disabled?: boolean;
}

const recorded = vi.hoisted(() => ({
  order: [] as string[],
  items: [] as RecordedItem[],
  triggers: 0,
  boundary: [] as ClickHandler[],
}));

vi.mock('@studiq/ui', async (importOriginal) => {
  const react = await vi.importActual<typeof React>('react');
  const container = (tag: string) =>
    function MockPart({ children }: { children?: React.ReactNode }) {
      return react.createElement(tag, null, children);
    };
  return {
    ...(await importOriginal<typeof Ui>()),
    DropdownMenu: container('div'),
    DropdownMenuTrigger: function MockTrigger({
      children,
      onClick,
    }: {
      children?: React.ReactNode;
      onClick?: ClickHandler;
    }) {
      recorded.triggers += 1;
      if (onClick) recorded.boundary.push(onClick);
      return react.createElement('div', null, children);
    },
    DropdownMenuContent: function MockContent({
      children,
      onClick,
    }: {
      children?: React.ReactNode;
      onClick?: ClickHandler;
    }) {
      if (onClick) recorded.boundary.push(onClick);
      return react.createElement('div', null, children);
    },
    DropdownMenuSeparator: () => {
      recorded.order.push('|');
      return react.createElement('hr');
    },
    DropdownMenuItem: function MockItem({
      children,
      onSelect,
      disabled,
    }: {
      children?: React.ReactNode;
      onSelect?: () => void;
      disabled?: boolean;
    }) {
      const label = react.Children.toArray(children)
        .filter((child) => typeof child === 'string' || typeof child === 'number')
        .join('');
      recorded.order.push(label);
      recorded.items.push({ label, onSelect, disabled });
      return react.createElement('div', { 'data-slot': 'dropdown-menu-item' }, children);
    },
  };
});

const question: Question = {
  id: '0f8fad5b-d9cb-469f-a165-70867728950e',
  organization_id: null,
  created_by: '6b1f0e59-3f4c-4b8e-9a75-2c3d4e5f6a7b',
  type: 'mcq',
  content: 'What is 2 + 2?',
  explanation: null,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
  question_answers: [],
  topics: [],
};

/** The app folds `Common` into every namespace (`i18n/request.ts`); do the same here. */
function translator(locale: 'en' | 'pl') {
  const doc = locale === 'en' ? en : pl;

  return createTranslator({
    locale,
    messages: { QuestionBankDetail: { ...doc.Common, ...doc.QuestionBankDetail } },
    namespace: 'QuestionBankDetail',
  });
}

type TableProps = Parameters<typeof QuestionTable>[0];
const noop = () => {};

function tableProps(overrides: Partial<TableProps> = {}): TableProps {
  return {
    questions: [question],
    isLoading: false,
    total: 1,
    page: 1,
    pageSize: 25,
    onPageChange: noop,
    search: '',
    appliedSearch: '',
    onSearchChange: noop,
    typeFilter: 'all',
    onTypeFilterChange: noop,
    sortBy: 'created_at',
    sortOrder: 'desc',
    onSortChange: noop,
    onEdit: noop,
    onDelete: noop,
    onStudy: noop,
    canUpdate: () => true,
    canDelete: () => true,
    canDuplicate: () => true,
    onRetry: noop,
    t: translator('en'),
    ...overrides,
  };
}

function render(overrides: Partial<TableProps> = {}): string {
  return renderToStaticMarkup(
    createElement(
      NextIntlClientProvider,
      { locale: 'en', messages: en, timeZone: 'UTC' },
      createElement(QuestionTable, tableProps(overrides)),
    ),
  );
}

const fullRow = { onDuplicate: noop, onCreateFlashcard: noop, onReport: noop } as const;

/** Delivers one click to `handlers` in React's order, stopping where one stops. */
function clickThrough(handlers: ClickHandler[]): boolean {
  const event: ClickEvent = {
    stopped: false,
    stopPropagation() {
      event.stopped = true;
    },
  };
  for (const handler of handlers) {
    if (event.stopped) break;
    handler(event);
  }
  return event.stopped;
}

beforeEach(() => {
  recorded.order.length = 0;
  recorded.items.length = 0;
  recorded.boundary.length = 0;
  recorded.triggers = 0;
});

describe('question row menu', () => {
  it('renders one trigger per row', () => {
    render({
      questions: [question, { ...question, id: 'row-2' }, { ...question, id: 'row-3' }],
      total: 3,
    });

    expect(recorded.triggers).toBe(3);
  });

  it('holds the six actions in the kit order, with delete last behind a separator', () => {
    render(fullRow);

    expect(recorded.order).toEqual([
      'Edit',
      'Study',
      'Create a flashcard',
      'Duplicate',
      '|',
      'Report an issue',
      '|',
      'Delete',
    ]);
  });

  it('runs each item once, on its own row', () => {
    const handlers = {
      onEdit: vi.fn<(question: Question) => void>(),
      onDelete: vi.fn<(id: string) => void>(),
      onDuplicate: vi.fn<(question: Question) => void>(),
      onStudy: vi.fn<(question: Question) => void>(),
      onCreateFlashcard: vi.fn<(question: Question) => void>(),
      onReport: vi.fn<(question: Question) => void>(),
    };

    render(handlers);
    for (const item of recorded.items) item.onSelect?.();

    expect(handlers.onStudy).toHaveBeenCalledExactlyOnceWith(question);
    expect(handlers.onCreateFlashcard).toHaveBeenCalledExactlyOnceWith(question);
    expect(handlers.onDuplicate).toHaveBeenCalledExactlyOnceWith(question);
    expect(handlers.onEdit).toHaveBeenCalledExactlyOnceWith(question);
    expect(handlers.onReport).toHaveBeenCalledExactlyOnceWith(question);
    expect(handlers.onDelete).toHaveBeenCalledExactlyOnceWith(question.id);
  });
});

describe('question row report item', () => {
  it('renders no report item when the row has no report handler', () => {
    render();

    expect(recorded.order).toEqual(['Edit', 'Study', '|', 'Delete']);
  });

  it('renders the report item and runs the handler once when the row has one', () => {
    const onReport = vi.fn<(question: Question) => void>();

    render({ ...fullRow, onReport });
    const report = recorded.items.find((item) => item.label === 'Report an issue');
    if (!report) throw new Error('the row rendered no report item');
    report.onSelect?.();

    expect(onReport).toHaveBeenCalledExactlyOnceWith(question);
  });
});

describe('question row action variants', () => {
  it('offers a reader only study and report', () => {
    render({
      onReport: noop,
      canUpdate: () => false,
      canDelete: () => false,
      canDuplicate: () => false,
    });

    expect(recorded.order).toEqual(['Study', '|', 'Report an issue']);
  });

  it('waits on the copy item while a copy is in flight', () => {
    render({ ...fullRow, duplicating: true });

    const copy = recorded.items.find((item) => item.label === 'Duplicate');
    expect(copy?.disabled).toBe(true);
  });
});

describe('question row click isolation', () => {
  it('stops the click at the trigger and at the content, so the row never sees it', () => {
    render(fullRow);

    // The row is the next handler after the menu boundary: the portal keeps the
    // React ancestry, so a click that is not stopped here reaches the row.
    expect(recorded.boundary).toHaveLength(2);
    // One walk stops at the first handler that stops, which would leave the
    // second one unproven; give each handler its own event and its own row.
    for (const handler of recorded.boundary) {
      const rowClick = vi.fn();
      expect(clickThrough([handler, rowClick])).toBe(true);
      expect(rowClick).not.toHaveBeenCalled();
    }
  });

  it('keeps the propagation stop in the kit, not in the row', () => {
    const source = readFileSync(
      path.join(process.cwd(), 'apps/web/src/components/questions/shared/question-table.tsx'),
      'utf8',
    );

    expect(source).toContain('ActionMenu');
    expect(source).not.toContain('stopPropagation');
    expect(source).not.toContain('DropdownMenu');
  });
});

describe('question row menu copy', () => {
  it.each([
    ['en', en],
    ['pl', pl],
  ] as const)('%s has every menu key', (_locale, messages) => {
    const copy = messages.QuestionBankDetail as Record<string, string>;
    const a11y = messages.A11y as Record<string, string>;

    for (const key of ['menu_study', 'menu_create_flashcard', 'menu_duplicate', 'menu_report']) {
      expect(copy[key], `QuestionBankDetail.${key}`).toBeTypeOf('string');
      expect(copy[key], `QuestionBankDetail.${key}`).not.toHaveLength(0);
    }
    expect(a11y.more_actions_question, 'A11y.more_actions_question').toBeTypeOf('string');
  });
});
