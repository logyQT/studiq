import type * as React from 'react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import type * as Ui from '@studiq/ui';
import { ContentShareDialog } from '@/components/sharing/content-share-dialog';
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

function saveButtonDisabled(markup: string): boolean {
  const button = markup.match(/<button([^>]*)>(?:(?!<\/button>)[\s\S])*Save sharing/);
  expect(button, 'the Save sharing button is rendered').not.toBeNull();
  return /\sdisabled(?:=|\s|$)/.test(button![1]!);
}

function renderMarkup(options: {
  visibility?: 'personal' | 'group';
  groupIds?: string[];
  desktop?: boolean;
}): string {
  mockedUseMediaQuery.mockReturnValue(options.desktop ?? true);
  return renderToStaticMarkup(
    createElement(
      NextIntlClientProvider,
      { locale: 'en', messages: en, timeZone: 'UTC' },
      createElement(ContentShareDialog, {
        kind: 'deck',
        item: {
          id: 'deck-1',
          name: 'Cell Biology',
          visibility: options.visibility ?? 'personal',
          groupIds: options.groupIds ?? [],
        },
        countLabel: '3 flashcards',
        open: true,
        bodyKey: 1,
        groups,
        recentGroups: [groups[0]!],
        onOpenChange: () => {},
        onSubmit: () => Promise.resolve(true),
      }),
    ),
  );
}

describe('ContentShareDialog', () => {
  it('opens as a desktop modal and starts from a private item', () => {
    const markup = renderMarkup({});

    expect(markup).toContain('data-surface="dialog"');
    expect(markup).toContain('Share deck');
    expect(markup).toContain('Cell Biology');
    expect(markup).toMatch(/role="radio"[^>]*aria-checked="true"[^>]*>.*?Only me/s);
    expect(markup).not.toContain('Group One');
    expect(markup).not.toContain('Select at least one group');
  });

  it('uses a drawer below the desktop breakpoint', () => {
    const markup = renderMarkup({ desktop: false });

    expect(markup).toContain('data-surface="drawer"');
    expect(markup).toContain('Share deck');
  });

  it('shows the recent groups and the saved group selection for a shared item', () => {
    const markup = renderMarkup({ visibility: 'group', groupIds: ['g1'] });

    expect(markup).toContain('Recent groups');
    expect(markup).toContain('1 group selected');
    expect(markup).toMatch(/aria-pressed="true"[^>]*>.*?Group One/s);
    expect(markup).toMatch(/aria-pressed="false"[^>]*>.*?Group Two/s);
    expect(markup).toContain('Save sharing');
    expect(markup).not.toContain('Select at least one group');
  });

  it('counts offered groups in the selection label and all shared groups in the summary', () => {
    const markup = renderMarkup({ visibility: 'group', groupIds: ['g1', 'hidden-group'] });

    expect(markup).toContain('Shared with 2 groups');
    expect(markup).toContain('1 group selected');
    expect(markup).not.toContain('Shared with 1 group');
    expect(markup).not.toContain('2 groups selected');
    expect(markup).not.toContain('Select at least one group');
    expect(saveButtonDisabled(markup)).toBe(false);
  });

  it('keeps Save enabled for an item shared only to unavailable groups', () => {
    const markup = renderMarkup({ visibility: 'group', groupIds: ['hidden-group'] });

    expect(markup).toContain('Shared with 1 group');
    expect(markup).toContain('0 groups selected');
    expect(markup).not.toContain('Shared with 0 groups');
    expect(markup).not.toContain('Select at least one group');
    expect(saveButtonDisabled(markup)).toBe(false);
  });

  it('requires at least one group for Group access with no group selected', () => {
    const markup = renderMarkup({ visibility: 'group', groupIds: [] });

    expect(markup).toContain('Shared with 0 groups');
    expect(markup).toContain('Select at least one group');
    expect(saveButtonDisabled(markup)).toBe(true);
  });
});
