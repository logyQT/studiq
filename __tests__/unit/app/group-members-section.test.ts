import { NextIntlClientProvider, useTranslations } from 'next-intl';
import type * as ReactModule from 'react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { GroupMembersSection } from '@/components/groups/group-members-section';
import en from '@/i18n/messages/en.json';
import type { GroupMember } from '@/lib/group-detail';

/**
 * The parent owns the "already on the page" set, and this pins that the add
 * dialog receives it. A dialog that gets an empty or a different set re-offers
 * everyone, which the roster cannot prevent because it is the parent's filter.
 */
const dialog = vi.hoisted(() => ({ props: null as { takenIds?: ReadonlySet<string> } | null }));

vi.mock('@/components/groups/group-add-members-dialog', async () => {
  const react = await vi.importActual<typeof ReactModule>('react');
  return {
    GroupAddMembersDialog: (props: { takenIds: ReadonlySet<string> }) => {
      dialog.props = props;
      return react.createElement('div', { 'data-testid': 'add-dialog' });
    },
  };
});

const CONFIRMED: GroupMember[] = [
  { userId: 'u1', role: 'teacher' },
  { userId: 'u2', role: 'member' },
];

function Harness() {
  const t = useTranslations('ManageGroupsPage');
  return createElement(GroupMembersSection, {
    confirmed: CONFIRMED,
    people: {
      u1: { name: 'Ada', email: 'ada@example.edu' },
      u2: { name: 'Grace', email: 'grace@example.edu' },
    },
    hasPeople: true,
    addable: [],
    canWrite: true,
    selfId: 'u1',
    loading: false,
    error: false,
    addableLoading: false,
    addableError: false,
    saving: false,
    onRetry: () => {},
    onRetryAddable: () => {},
    onSave: () => Promise.resolve(true),
    t,
  });
}

function render() {
  return renderToStaticMarkup(
    createElement(NextIntlClientProvider, { locale: 'en', messages: en }, createElement(Harness)),
  );
}

describe('GroupMembersSection', () => {
  it('gives the add dialog the ids already on the page', () => {
    const markup = render();
    expect(markup, 'the dialog rendered').toContain('data-testid="add-dialog"');
    expect([...(dialog.props?.takenIds ?? [])]).toEqual(['u1', 'u2']);
  });

  it('offers no role change and no removal on the row of the caller (#1773)', () => {
    const markup = render();
    const [own, other] = markup.split('<li').slice(1);

    expect(own).toContain('(you)');
    expect(own).toContain('You cannot change your own role or remove yourself.');
    expect(own).not.toContain('<button');
    expect(other).not.toContain('(you)');
    expect(other).toContain('role="combobox"');
  });
});
