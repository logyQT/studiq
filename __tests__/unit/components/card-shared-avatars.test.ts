import type { Topic } from '@studiq/server/models/topic.model';
import { NextIntlClientProvider, useTranslations } from 'next-intl';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TopicCard } from '@/components/flashcards/cards/topic-card';
import en from '@/i18n/messages/en.json';

const topic: Topic = {
  id: '9f1c4e0a-2b3d-4c5e-8f60-1a2b3c4d5e6f',
  name: 'Cell Biology',
  flashcard_count: 3,
  created_by: '8f14e45f-ceea-467f-a1c5-1a2b3c4d5e6f',
  organization_id: null,
};

const groups = [
  { id: 'group-1', name: 'Group One' },
  { id: 'group-2', name: 'Group Two' },
];

function CardUnderTest({
  canUpdate,
  unshareableGroupIds,
}: {
  canUpdate: boolean;
  unshareableGroupIds: string[];
}) {
  const t = useTranslations('EduFlashcardTopicsPage');
  return createElement(TopicCard, {
    topic,
    isSelected: false,
    isSelecting: false,
    canUpdate,
    canDelete: false,
    onView: () => {},
    onEdit: () => {},
    onSelect: () => {},
    onToggleSelect: () => {},
    onStats: () => {},
    onDelete: () => {},
    share: {
      sharedGroups: groups,
      unshareableGroupIds,
      recentGroups: [],
      quickSharingGroupId: null,
      onOpenShare: () => {},
      onShareGroup: () => {},
      onUnshareGroup: () => {},
    },
    t,
  });
}

function render(canUpdate: boolean, unshareableGroupIds: string[] = []): string {
  return renderToStaticMarkup(
    createElement(
      NextIntlClientProvider,
      { locale: 'en', messages: en, timeZone: 'UTC' },
      createElement(CardUnderTest, { canUpdate, unshareableGroupIds }),
    ),
  );
}

describe('card shared group avatars', () => {
  it('shows static labelled avatars to a read-only viewer in desktop and mobile rows', () => {
    const markup = render(false);

    expect(markup).not.toContain('type="button" aria-label="Unshare');
    expect(markup.match(/aria-label="Shared with Group One"/g) ?? []).toHaveLength(2);
    expect(markup.match(/aria-label="Shared with Group Two"/g) ?? []).toHaveLength(2);
  });

  it('offers unshare triggers on both desktop and mobile for taught groups', () => {
    const markup = render(true);

    expect(markup.match(/aria-label="Unshare Cell Biology from Group One"/g) ?? []).toHaveLength(2);
    expect(markup.match(/aria-label="Unshare Cell Biology from Group Two"/g) ?? []).toHaveLength(2);
  });

  it('marks groups the caller cannot unshare as static even when edit-capable', () => {
    const markup = render(true, ['group-2']);

    expect(markup.match(/aria-label="Unshare Cell Biology from Group One"/g) ?? []).toHaveLength(2);
    expect(markup).not.toContain('Unshare Cell Biology from Group Two');
    expect(markup.match(/aria-label="Shared with Group Two"/g) ?? []).toHaveLength(2);
  });
});
