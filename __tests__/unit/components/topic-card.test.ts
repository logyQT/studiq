/**
 * Guard for the topic card's glyph hue (#1771).
 *
 * At base the topic card seeded its gradient from `getGradientHex(topic.name)`,
 * like the topic dialogs, chips and view dialog still do. The shared `CardIcon`
 * seeded from the row id, so every topic card changed colour and one topic could
 * show two hues. The card passes the topic name as the seed again; this test
 * fails if it goes back to the id.
 */

import type { Topic } from '@studiq/server/models/topic.model';
import { NextIntlClientProvider, useTranslations } from 'next-intl';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TopicCard } from '@/components/flashcards/cards/topic-card';
import en from '@/i18n/messages/en.json';
import { getGradientHex } from '@/lib/color-utils';

const topic: Topic = {
  id: '9f1c4e0a-2b3d-4c5e-8f60-1a2b3c4d5e6f',
  name: 'Cell Biology',
  flashcard_count: 3,
  created_by: '8f14e45f-ceea-467f-a1c5-1a2b3c4d5e6f',
  organization_id: null,
};

function TopicCardOnTopicsPage() {
  const t = useTranslations('EduFlashcardTopicsPage');
  return createElement(TopicCard, {
    topic,
    isSelected: false,
    isSelecting: false,
    onView: () => {},
    onEdit: () => {},
    share: {
      sharedGroups: [],
      unshareableGroupIds: [],
      recentGroups: [],
      quickSharingGroupId: null,
      onOpenShare: () => {},
      onShareGroup: () => {},
      onUnshareGroup: () => {},
    },
    onStats: () => {},
    onDelete: () => {},
    onToggleSelect: () => {},
    onSelect: () => {},
    canUpdate: true,
    canDelete: true,
    t,
  });
}

describe('topic card glyph', () => {
  it('seeds the glyph from the topic name, not the row id', () => {
    const byName = getGradientHex(topic.name);
    const byId = getGradientHex(topic.id);
    // The two seeds must pick different colours, or this test cannot tell them apart.
    expect(byId).not.toEqual(byName);

    const markup = renderToStaticMarkup(
      createElement(
        NextIntlClientProvider,
        { locale: 'en', messages: en, timeZone: 'UTC' },
        createElement(TopicCardOnTopicsPage),
      ),
    );

    expect(markup).toContain(`stop-color="${byName.from}"`);
    expect(markup).not.toContain(`stop-color="${byId.from}"`);
  });
});
