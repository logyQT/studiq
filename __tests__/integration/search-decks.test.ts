import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type BeforeResult, before } from '#test/helpers/test-user';
import { cleanupFlashcardDecks, cleanupOrganizationDeep } from '#test/integration/helpers';
import { createTypedServiceClient } from '#test/integration/test-utils';

/** The access rule of `search_decks` (#1327), against the real database. */
describe('search_decks RPC', () => {
  const db = createTypedServiceClient();
  let owner!: BeforeResult;
  let reader!: BeforeResult;
  let own!: string;
  let shared!: string;
  let other!: BeforeResult;

  beforeAll(async () => {
    owner = await before({ role: 'educator', org: true });
    reader = await before({ role: 'student' });
    other = await before({ role: 'educator', org: true });
    const orgId = owner.orgId ?? '';
    const groupId = owner.defaultGroupId ?? '';
    const joined = await db
      .from('group_members')
      .insert({ group_id: groupId, user_id: reader.user.id, role: 'member' });
    expect(joined.error).toBeNull();

    const decks = await db
      .from('flashcard_decks')
      .insert([
        {
          name: 'Anatomia kości',
          created_by: reader.user.id,
          organization_id: null,
          visibility: 'personal',
        },
        {
          name: 'Anatomia mięśni',
          created_by: owner.user.id,
          organization_id: orgId,
          visibility: 'group',
        },
        {
          name: 'Anatomia nerwów',
          created_by: owner.user.id,
          organization_id: orgId,
          visibility: 'personal',
        },
      ])
      .select('id, name');
    expect(decks.error).toBeNull();
    own = decks.data?.find((d) => d.name === 'Anatomia kości')?.id ?? '';
    shared = decks.data?.find((d) => d.name === 'Anatomia mięśni')?.id ?? '';
    const link = await db.from('deck_groups').insert({ deck_id: shared, group_id: groupId });
    expect(link.error).toBeNull();
    const outsiderDeck = await db.from('flashcard_decks').insert({
      name: 'Anatomia obcej organizacji',
      created_by: other.user.id,
      organization_id: other.orgId ?? '',
      visibility: 'group',
    });
    expect(outsiderDeck.error).toBeNull();
  });

  it('finds no shared deck of a group the caller is not in, or of another organisation', async () => {
    const otherOrg = { p_user_id: reader.user.id, p_organization_id: other.orgId ?? '' };
    expect(await found(otherOrg)).toEqual([]);
    expect(await found({ p_user_id: other.user.id, p_organization_id: owner.orgId ?? '' })).toEqual(
      [],
    );
  });

  afterAll(async () => {
    await cleanupFlashcardDecks(reader.user.id);
    await cleanupFlashcardDecks(owner.user.id);
    await cleanupFlashcardDecks(other.user.id);
    await cleanupOrganizationDeep(other.orgId ?? '');
    await cleanupOrganizationDeep(owner.orgId ?? '');
  });

  async function found(args: { p_user_id?: string; p_organization_id?: string }) {
    const { data, error } = await db.rpc('search_decks', { search_query: 'anat', ...args });
    expect(error).toBeNull();
    return (data ?? []).map((row) => row.id);
  }

  it('finds a shared deck by a prefix, and not an unshared one', async () => {
    const ids = await found({ p_user_id: reader.user.id, p_organization_id: owner.orgId ?? '' });

    expect(ids).toEqual([shared]);
  });

  it('reads only personal decks without an organisation, and nothing without a caller', async () => {
    expect(await found({ p_user_id: reader.user.id })).toEqual([own]);
    expect(await found({})).toEqual([]);
  });
});
