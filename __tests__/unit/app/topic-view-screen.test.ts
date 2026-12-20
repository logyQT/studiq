import type { Flashcard } from '@studiq/server/models/flashcard.model';
import type { Topic } from '@studiq/server/models/topic.model';
import { createTranslator, NextIntlClientProvider } from 'next-intl';
import type * as React from 'react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TopicManagementScreen } from '@/components/flashcards/screens/topic-management-screen';
import en from '@/i18n/messages/en.json';

interface QueryOptions {
  enabled?: boolean;
  queryKey?: unknown;
  queryFn?: (context: { pageParam: string }) => Promise<unknown>;
}

interface ViewDialogProps {
  open: boolean;
  viewTopic: Topic | undefined;
  viewFlashcards: Flashcard[];
}

const viewed = vi.hoisted(() => ({
  id: null as string | null,
  topic: undefined as Topic | undefined,
}));

const query = vi.hoisted(() => ({
  options: undefined as QueryOptions | undefined,
}));

const dialog = vi.hoisted(() => ({
  props: undefined as ViewDialogProps | undefined,
}));

const api = vi.hoisted(() => ({ calls: [] as string[] }));

vi.mock('@/hooks/use-viewed-topic', () => ({
  useViewedTopic: () => ({
    viewedId: viewed.id,
    viewed: viewed.topic,
    view: () => {},
    close: () => {},
  }),
}));

vi.mock('@/hooks/use-permission', () => ({
  usePermission: () => () => true,
}));

vi.mock('@/hooks/use-collection-dialogs', () => ({
  useCollectionDialogs: () => ({
    sharing: { cardControls: () => ({}) },
    stats: { openDialog: () => {} },
  }),
}));

vi.mock('@/components/sharing/collection-dialogs', () => ({
  CollectionDialogs: () => null,
}));

vi.mock('@/components/shared/collection-title-menu', () => ({
  CollectionTitleMenu: () => null,
}));

vi.mock('@tanstack/react-query', () => ({
  useInfiniteQuery: (options: QueryOptions) => {
    query.options = options;
    return { data: { pages: [{ items: [], nextCursor: null, hasMore: false }] } };
  },
}));

vi.mock('@/components/shared/collection-screen', async () => {
  const react = await vi.importActual<typeof React>('react');
  return {
    CollectionScreen(props: { children?: React.ReactNode }) {
      return react.createElement('div', null, props.children);
    },
    useCollectionScreen: () => ({
      items: [] as Topic[],
      selection: {
        selectedIds: new Set<string>(),
        isSelecting: false,
        toggleSelect: () => {},
        setIsSelecting: () => {},
      },
      create: { mutateAsync: () => Promise.resolve({}) },
      update: { mutateAsync: () => Promise.resolve({}) },
      dialogOpen: false,
      editing: null,
      groupsData: [],
      closeDialog: () => {},
      openEdit: () => {},
      openCreate: () => {},
      openDialog: () => {},
      setDeleteId: () => {},
    }),
  };
});

vi.mock('@/components/flashcards/shared/topic-form-dialog', () => ({
  TopicFormDialog: () => null,
}));

vi.mock('@/components/flashcards/shared/topic-view-dialog', () => ({
  TopicViewDialog: (props: ViewDialogProps) => {
    dialog.props = props;
    return null;
  },
}));

vi.mock('@/lib/api', () => ({
  apiGet: (url: string) => {
    api.calls.push(url);
    return Promise.resolve({ items: [], nextCursor: null, hasMore: false });
  },
}));

const topic = (id: string): Topic => ({
  id,
  name: id,
  flashcard_count: 0,
  created_by: 'user-1',
});

const messages = {
  ...en,
  EduFlashcardTopicsPage: { ...en.Common, ...en.EduFlashcardTopicsPage },
};

const t = createTranslator({ locale: 'en', messages, namespace: 'EduFlashcardTopicsPage' });

function renderScreen(): string {
  dialog.props = undefined;
  query.options = undefined;
  return renderToStaticMarkup(
    createElement(
      NextIntlClientProvider,
      { locale: 'en', messages: en, timeZone: 'UTC' },
      createElement(TopicManagementScreen, { t }),
    ),
  );
}

beforeEach(() => {
  viewed.id = null;
  viewed.topic = undefined;
  query.options = undefined;
  dialog.props = undefined;
  api.calls.length = 0;
});

describe('topic view screen (#1327)', () => {
  it('opens the dialog only after the viewed topic is loaded', () => {
    viewed.id = 'linked-topic';
    viewed.topic = undefined;

    renderScreen();
    expect(dialog.props?.open).toBe(false);

    viewed.topic = topic('linked-topic');
    renderScreen();
    expect(dialog.props?.open).toBe(true);
    expect(dialog.props?.viewTopic?.id).toBe('linked-topic');
  });

  it('waits for the viewed topic before querying its cards', () => {
    viewed.id = 'linked-topic';
    viewed.topic = undefined;

    renderScreen();
    expect(query.options?.enabled).toBe(false);

    viewed.topic = topic('linked-topic');
    renderScreen();
    expect(query.options?.enabled).toBe(true);
  });

  it('encodes the topic id in the cards query', async () => {
    const id = 'topic/with space';
    viewed.id = id;
    viewed.topic = topic(id);

    renderScreen();
    const queryFn = query.options?.queryFn;
    if (!queryFn) throw new Error('the cards query did not register');
    await queryFn({ pageParam: '' });

    expect(api.calls).toEqual([`/api/v1/flashcards?topicIds=${encodeURIComponent(id)}&limit=50`]);
  });
});
