import type * as React from 'react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import type * as Ui from '@studiq/ui';
import { CollectionStatsDialog } from '@/components/stats/collection-stats-dialog';
import { useMediaQuery } from '@/hooks/use-media-query';
import en from '@/i18n/messages/en.json';

vi.mock('@/hooks/use-media-query', () => ({ useMediaQuery: vi.fn() }));

vi.mock('@studiq/ui', async (importOriginal) => {
  const react = await vi.importActual<typeof React>('react');
  const surface = (name: string) =>
    function Surface({ children }: { children?: React.ReactNode }) {
      return react.createElement('div', { 'data-surface': name }, children);
    };
  const part = ({ children }: { children?: React.ReactNode }) =>
    react.createElement('div', null, children);
  return {
    ...(await importOriginal<typeof Ui>()),
    Dialog: surface('dialog'),
    DialogContent: part,
    DialogDescription: part,
    DialogHeader: part,
    DialogTitle: part,
    Drawer: surface('drawer'),
    DrawerContent: part,
    DrawerDescription: part,
    DrawerHeader: part,
    DrawerTitle: part,
  };
});

const mockedUseMediaQuery = vi.mocked(useMediaQuery);
const groups = [
  { id: 'g1', name: 'Group One' },
  { id: 'g2', name: 'Group Two' },
];

function renderMarkup(desktop = true): string {
  mockedUseMediaQuery.mockReturnValue(desktop);
  return renderToStaticMarkup(
    createElement(
      NextIntlClientProvider,
      { locale: 'en', messages: en, timeZone: 'UTC' },
      createElement(CollectionStatsDialog, {
        kind: 'deck',
        item: {
          id: 'deck-1',
          name: 'Cell Biology',
          count: 12,
          visibility: 'group',
          groupIds: ['g1', 'g2'],
          updatedAt: '2026-12-19T12:00:00.000Z',
        },
        open: true,
        groups,
        onOpenChange: () => {},
      }),
    ),
  );
}

describe('CollectionStatsDialog', () => {
  it('shows the resource count, access state and shared groups in a desktop modal', () => {
    const markup = renderMarkup();

    expect(markup).toContain('data-surface="dialog"');
    expect(markup).toContain('Deck stats');
    expect(markup).toContain('Cell Biology');
    expect(markup).toMatch(/>12</);
    expect(markup).toContain('Flashcards');
    expect(markup).toContain('Shared with 2 groups');
    expect(markup).toContain('Group One');
    expect(markup).toContain('Group Two');
  });

  it('uses the drawer below the desktop breakpoint', () => {
    const markup = renderMarkup(false);

    expect(markup).toContain('data-surface="drawer"');
    expect(markup).toContain('Deck stats');
  });

  it('shows private access for an unshared collection', () => {
    mockedUseMediaQuery.mockReturnValue(true);
    const markup = renderToStaticMarkup(
      createElement(
        NextIntlClientProvider,
        { locale: 'en', messages: en, timeZone: 'UTC' },
        createElement(CollectionStatsDialog, {
          kind: 'bank',
          item: { id: 'bank-1', name: 'Exam Questions', count: 4, visibility: 'personal' },
          open: true,
          groups,
          onOpenChange: () => {},
        }),
      ),
    );

    expect(markup).toContain('Question bank stats');
    expect(markup).toContain('Questions');
    expect(markup).toContain('Only me');
    expect(markup).not.toContain('Shared groups');
  });

  it('keeps the access count and chips aligned for an unavailable group', () => {
    mockedUseMediaQuery.mockReturnValue(true);
    const markup = renderToStaticMarkup(
      createElement(
        NextIntlClientProvider,
        { locale: 'en', messages: en, timeZone: 'UTC' },
        createElement(CollectionStatsDialog, {
          kind: 'deck',
          item: {
            id: 'deck-2',
            name: 'Cell Biology',
            count: 5,
            visibility: 'group',
            groupIds: ['g1', 'missing-group'],
          },
          open: true,
          groups,
          onOpenChange: () => {},
        }),
      ),
    );

    expect(markup).toContain('Shared with 2 groups');
    expect(markup).toContain('Group One');
    expect(markup).toContain('Unavailable group');
  });
});
