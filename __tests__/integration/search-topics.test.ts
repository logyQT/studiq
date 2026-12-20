import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type BeforeResult, before } from '#test/helpers/test-user';
import {
  cleanupFlashcardDecks,
  cleanupOrganizationDeep,
  createAnonClient,
  signInClient,
} from '#test/integration/helpers';
import { createTypedServiceClient } from '#test/integration/test-utils';

/** The access rule and the card count of `search_topics` (#1327), against the real database. */
describe('search_topics RPC', () => {
  const db = createTypedServiceClient();
  let owner!: BeforeResult;
  let reader!: BeforeResult;
  let outsider!: BeforeResult;
  const ids: Record<string, string> = {};
  let session!: Awaited<ReturnType<typeof signInClient>>;

  beforeAll(async () => {
    owner = await before({ role: 'educator', org: true });
    reader = await before({ role: 'student' });
    outsider = await before({ role: 'educator', org: true });
    session = await signInClient(reader.user);
    const orgId = owner.orgId ?? '';
    const groupId = owner.defaultGroupId ?? '';
    // A group member is a member of the organisation: the RLS of `topics` requires it.
    const memberRole = await db
      .from('org_roles')
      .select('id')
      .eq('organization_id', orgId)
      .eq('name', 'member')
      .single();
    expect(memberRole.error).toBeNull();
    const employed = await db.from('org_members').insert({
      organization_id: orgId,
      user_id: reader.user.id,
      org_role_id: memberRole.data?.id ?? '',
    });
    expect(employed.error).toBeNull();
    const joined = await db
      .from('group_members')
      .insert({ group_id: groupId, user_id: reader.user.id, role: 'member' });
    expect(joined.error).toBeNull();

    const shared = { created_by: owner.user.id, organization_id: orgId };
    const topics = await db
      .from('topics')
      .insert([
        {
          name: 'Neurologia własna',
          created_by: reader.user.id,
          organization_id: null,
          visibility: 'personal',
        },
        {
          name: 'Neurologia moja w organizacji',
          created_by: reader.user.id,
          organization_id: orgId,
          visibility: 'personal',
        },
        { ...shared, name: 'Neurologia grupy', visibility: 'group' },
        { ...shared, name: 'Neurologia ukryta', visibility: 'personal' },
        { ...shared, name: 'Neurologia innej grupy', visibility: 'group' },
        {
          name: 'Neurologia obcej organizacji',
          created_by: outsider.user.id,
          organization_id: outsider.orgId ?? '',
          visibility: 'group',
        },
      ])
      .select('id, name');
    expect(topics.error).toBeNull();
    for (const topic of topics.data ?? []) ids[topic.name] = topic.id;

    const otherGroup = await db
      .from('groups')
      .insert({ organization_id: orgId, name: 'other', created_by: owner.user.id })
      .select('id')
      .single();
    expect(otherGroup.error).toBeNull();
    const links = await db.from('topic_groups').insert([
      { topic_id: ids['Neurologia grupy'] ?? '', group_id: groupId },
      { topic_id: ids['Neurologia innej grupy'] ?? '', group_id: otherGroup.data?.id ?? '' },
    ]);
    expect(links.error).toBeNull();

    // One card of the organisation and one personal card carry the shared topic.
    const decks = await db
      .from('flashcard_decks')
      .insert([
        { name: 'Neuro', created_by: owner.user.id, organization_id: orgId },
        { name: 'Neuro', created_by: owner.user.id, organization_id: null },
      ])
      .select('id, organization_id');
    expect(decks.error).toBeNull();
    const cards = await db
      .from('flashcards')
      .insert(
        (decks.data ?? []).map((deck) => ({
          front: 'f',
          back: 'b',
          created_by: owner.user.id,
          organization_id: deck.organization_id,
          deck_id: deck.id,
        })),
      )
      .select('id');
    expect(cards.error).toBeNull();
    const tagged = await db.from('flashcard_topic_assignments').insert(
      (cards.data ?? []).map((row) => ({
        flashcard_id: row.id,
        topic_id: ids['Neurologia grupy'] ?? '',
      })),
    );
    expect(tagged.error).toBeNull();
  });

  afterAll(async () => {
    await db.from('flashcards').delete().eq('created_by', owner.user.id);
    await db.from('topics').delete().in('id', Object.values(ids));
    await cleanupFlashcardDecks(owner.user.id);
    await cleanupOrganizationDeep(owner.orgId ?? '');
    await cleanupOrganizationDeep(outsider.orgId ?? '');
  });

  /** The answer for the signed-in reader, in an organisation or in the personal scope. */
  async function found(organizationId?: string | null) {
    const { data, error } = await session.rpc('search_topics', {
      search_query: 'neuro',
      p_organization_id: organizationId ?? undefined,
    });
    expect(error).toBeNull();
    return data ?? [];
  }

  it('finds a topic shared to a group of the caller by a prefix, with the cards of that scope', async () => {
    const rows = await found(owner.orgId);

    expect(rows.map((row) => row.name).toSorted()).toEqual([
      'Neurologia grupy',
      'Neurologia moja w organizacji',
    ]);
    expect(rows.find((row) => row.name === 'Neurologia grupy')?.card_count).toBe(1);
  });

  it('finds nothing of another organisation', async () => {
    expect(await found(outsider.orgId)).toEqual([]);
  });

  it('reads only personal topics without an organisation', async () => {
    const personal = await found();

    expect(personal.map((row) => row.name)).toEqual(['Neurologia własna']);
  });

  it('is closed to a caller without a session', async () => {
    const { error } = await createAnonClient().rpc('search_topics', { search_query: 'neuro' });

    expect(error?.code).toBe('42501');
  });
});
