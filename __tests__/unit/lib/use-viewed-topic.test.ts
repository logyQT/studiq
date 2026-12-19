import type { Topic } from '@studiq/server/models/topic.model';
import type * as React from 'react';
import { createElement, type EffectCallback } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useViewedTopic } from '@/hooks/use-viewed-topic';

interface QueryOptions {
  url?: string;
  enabled?: boolean;
  queryKey?: unknown;
}

const nav = vi.hoisted(() => ({
  topic: null as string | null,
  pathname: '/app/topics',
  replace: vi.fn<(url: string) => void>(),
}));

const query = vi.hoisted(() => ({
  data: undefined as Topic | undefined,
  isError: false,
  last: undefined as QueryOptions | undefined,
}));

const mount = vi.hoisted(() => ({
  slots: [] as unknown[],
  index: 0,
  effects: [] as Array<{ run: EffectCallback; deps: unknown }>,
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof React>();
  return {
    ...actual,
    useState(initial: unknown) {
      const slot = mount.index++;
      if (slot >= mount.slots.length) mount.slots[slot] = initial;
      const setValue = (next: unknown) => {
        mount.slots[slot] = next;
      };
      return [mount.slots[slot], setValue] as const;
    },
    useEffect(run: EffectCallback, deps: unknown) {
      mount.effects.push({ run, deps });
    },
  };
});

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: nav.replace }),
  usePathname: () => nav.pathname,
  useSearchParams: () => ({
    get: (key: string) => (key === 'topic' ? nav.topic : null),
  }),
}));

const orgs = vi.hoisted(() => ({ pending: false }));

vi.mock('@/hooks/use-orgs', () => ({
  useOrgs: () => ({
    activeOrg: orgs.pending ? null : { id: 'org-1' },
    isPending: orgs.pending,
  }),
}));

vi.mock('@/hooks/use-api', () => ({
  useApiQuery: (options: QueryOptions) => {
    query.last = options;
    return { data: query.data, isError: query.isError, isLoading: false };
  },
}));

const topic = (id: string): Topic => ({
  id,
  name: id,
  flashcard_count: 0,
  created_by: 'user-1',
});

const topicA = topic('topic-a');
const topicB = topic('topic-b');

let listed: Topic[] = [];
const rendered: Array<ReturnType<typeof useViewedTopic>> = [];

function Probe() {
  rendered.push(useViewedTopic(listed));
  return null;
}

function render(): ReturnType<typeof useViewedTopic> {
  mount.index = 0;
  mount.effects.length = 0;
  rendered.length = 0;
  renderToStaticMarkup(createElement(Probe));
  const [result] = rendered;
  if (!result) throw new Error('the probe did not render');
  return result;
}

function flushEffects() {
  for (const effect of mount.effects) effect.run();
}

beforeEach(() => {
  nav.topic = null;
  nav.replace.mockReset();
  orgs.pending = false;
  query.data = undefined;
  query.isError = false;
  query.last = undefined;
  mount.slots.length = 0;
  mount.index = 0;
  mount.effects.length = 0;
  listed = [];
});

describe('useViewedTopic', () => {
  it('lets the linked topic win over a stale pick after a same-page navigation', () => {
    listed = [topicA, topicB];

    render().view(topicA.id);
    expect(render().viewedId).toBe(topicA.id);

    nav.topic = topicB.id;
    const linked = render();

    expect(linked.viewedId).toBe(topicB.id);
    expect(linked.viewed).toBe(topicB);
  });

  it('closes a linked topic immediately, before the address updates', () => {
    listed = [topicA];
    nav.topic = topicA.id;
    const first = render();
    expect(first.viewedId).toBe(topicA.id);

    first.close();
    const closed = render();

    expect(closed.viewedId).toBeNull();
    expect(closed.viewed).toBeUndefined();
    expect(nav.replace).toHaveBeenCalledWith('/app/topics');
  });

  it('opens the same link again after the address drops it', () => {
    listed = [topicA];
    nav.topic = topicA.id;
    const first = render();
    first.close();
    render();

    nav.topic = null;
    render();
    flushEffects();
    nav.topic = topicA.id;
    const reopened = render();

    expect(reopened.viewedId).toBe(topicA.id);
  });

  it('fetches a linked topic outside the list by its encoded id', () => {
    listed = [topicA];
    const id = 'topic/with space';
    const offList = { ...topicA, id, name: 'Off list' };
    nav.topic = id;
    query.data = offList;

    const loaded = render();

    expect(loaded.viewedId).toBe(id);
    expect(loaded.viewed).toBe(offList);
    expect(query.last?.url).toBe(`/api/v1/topics/${encodeURIComponent(id)}`);
    expect(query.last?.enabled).toBe(true);
  });

  it('waits for the org state before reading a linked topic outside the list', () => {
    listed = [topicA];
    const id = 'off-list-org-topic';
    const offList = { ...topicA, id, name: 'Off list' };
    nav.topic = id;
    query.data = offList;
    orgs.pending = true;

    const waiting = render();

    expect(waiting.viewedId).toBe(id);
    expect(query.last?.url).toBe(`/api/v1/topics/${encodeURIComponent(id)}`);
    expect(query.last?.enabled).toBe(false);

    orgs.pending = false;
    const loaded = render();

    expect(loaded.viewedId).toBe(id);
    expect(loaded.viewed).toBe(offList);
    expect(query.last?.enabled).toBe(true);
    expect(query.last?.queryKey).toEqual(['topics', 'detail', 'org-1', id]);
  });

  it('clears a linked topic whose detail read fails', () => {
    listed = [];
    nav.topic = 'foreign-topic';
    query.isError = true;

    render();
    flushEffects();
    const closed = render();

    expect(closed.viewedId).toBeNull();
    expect(closed.viewed).toBeUndefined();
    expect(nav.replace).toHaveBeenCalledWith('/app/topics');
  });
});
