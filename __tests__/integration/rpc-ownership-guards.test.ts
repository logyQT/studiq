import type { Database, Json } from '@studiq/server/types/database';
import { dbRows } from '@studiq/server/lib/supabase/rows';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createSeedDb, seedTenantGraph } from '#test/helpers/tenant-seed';
import { type BeforeResult, before } from '#test/helpers/test-user';

// #1629: import_flashcards and bulk_create_flashcards are callable with the
// public anon key, so their arguments cannot be trusted. A signed-in caller
// must not reach another user's deck, tag rows with a foreign organization, or
// write rows owned by somebody else. The app path (own deck, own org, own id)
// must keep working.

const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!;
const suiteId = crypto.randomUUID().slice(0, 8);

const FORBIDDEN = '42501';

/** Cards that also name a topic and a deck, so every write path is exercised. */
const importCards = (tag: string): Json => [
  { front: `${tag}-front`, back: 'a', topic: `${tag}-topic`, deck: `${tag}-deck` },
];

const bulkCards = (tag: string): Json => [{ front: `${tag}-front`, back: 'a' }];

describe('flashcard RPC ownership guards (#1629)', () => {
  let db!: SupabaseClient<Database>;
  let student!: BeforeResult;
  let otherStudent!: BeforeResult;
  let studentClient!: SupabaseClient<Database>;
  let orgId!: string;
  let foreignOrgId!: string;
  let ownDeckId!: string;
  let foreignDeckId!: string;

  /** Cards, decks and topics this user owns — every table the RPCs can write. */
  async function ownedCounts(userId = student.user.id) {
    const [cards, decks, topics] = await Promise.all([
      db.from('flashcards').select('id').eq('created_by', userId),
      db.from('flashcard_decks').select('id').eq('created_by', userId),
      db.from('topics').select('id').eq('created_by', userId),
    ]);
    return {
      cards: dbRows(cards.data).length,
      decks: dbRows(decks.data).length,
      topics: dbRows(topics.data).length,
    };
  }

  async function insertDeck(name: string, createdBy: string, organizationId: string | null) {
    const { data, error } = await db
      .from('flashcard_decks')
      .insert({ name, created_by: createdBy, organization_id: organizationId })
      .select('id')
      .single();
    if (error) throw new Error(`[guards] deck ${name} failed: ${error.message}`);
    return data.id;
  }

  beforeAll(async () => {
    db = createSeedDb();
    student = await before({ role: 'student' });
    otherStudent = await before({ role: 'student' });

    const ownOrg = await seedTenantGraph(db, {
      key: `guards-own-${suiteId}`,
      org: { id: crypto.randomUUID(), name: `guards-org-${suiteId}` },
      defaultGroup: { id: crypto.randomUUID(), name: `guards-group-${suiteId}`, isDefault: true },
      extraGroups: [],
      owner: {
        id: student.user.id,
        email: student.email,
        password: student.user.password ?? '',
        role: 'student',
        accountType: 'student',
        name: student.email,
      },
      members: [],
      ownerOrgRole: 'admin',
    });
    orgId = ownOrg.orgId!;

    const foreignOrg = await seedTenantGraph(db, {
      key: `guards-foreign-${suiteId}`,
      org: { id: crypto.randomUUID(), name: `guards-foreign-org-${suiteId}` },
      defaultGroup: null,
      extraGroups: [],
      owner: {
        id: otherStudent.user.id,
        email: otherStudent.email,
        password: otherStudent.user.password ?? '',
        role: 'student',
        accountType: 'student',
        name: otherStudent.email,
      },
      members: [],
      ownerOrgRole: 'admin',
    });
    foreignOrgId = foreignOrg.orgId!;

    ownDeckId = await insertDeck(`guards-own-deck-${suiteId}`, student.user.id, orgId);
    foreignDeckId = await insertDeck(`guards-foreign-deck-${suiteId}`, otherStudent.user.id, null);

    studentClient = createClient<Database>(url, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const { error } = await studentClient.auth.signInWithPassword({
      email: student.email,
      password: student.user.password ?? '',
    });
    if (error) throw new Error(`[guards] sign-in failed: ${error.message}`);
  });

  afterAll(async () => {
    const userIds = [student.user.id, otherStudent.user.id];
    await db.from('flashcards').delete().in('created_by', userIds);
    await db.from('flashcard_decks').delete().in('created_by', userIds);
    await db.from('topics').delete().in('created_by', userIds);
    await db.from('organizations').delete().in('id', [orgId, foreignOrgId]);
  });

  describe('import_flashcards', () => {
    it("refuses another user's deck and writes nothing", async () => {
      const callerBefore = await ownedCounts();

      const { data, error } = await studentClient.rpc('import_flashcards', {
        p_cards: importCards(`attack-deck-${suiteId}`),
        p_deck_id: foreignDeckId,
      });

      expect(error?.code).toBe(FORBIDDEN);
      expect(data).toBeNull();
      expect(await ownedCounts()).toEqual(callerBefore);
      const foreignCards = await db.from('flashcards').select('id').eq('deck_id', foreignDeckId);
      expect(dbRows(foreignCards.data)).toHaveLength(0);
    });

    it('refuses a non-member organization and writes nothing', async () => {
      const callerBefore = await ownedCounts();

      const { data, error } = await studentClient.rpc('import_flashcards', {
        p_cards: importCards(`attack-org-${suiteId}`),
        p_deck_id: ownDeckId,
        p_organization_id: foreignOrgId,
      });

      expect(error?.code).toBe(FORBIDDEN);
      expect(data).toBeNull();
      expect(await ownedCounts()).toEqual(callerBefore);
      const tagged = await db.from('flashcards').select('id').eq('organization_id', foreignOrgId);
      expect(dbRows(tagged.data)).toHaveLength(0);
    });

    it("imports into the caller's own deck and organization", async () => {
      const { data, error } = await studentClient.rpc('import_flashcards', {
        p_cards: importCards(`control-${suiteId}`),
        p_deck_id: ownDeckId,
        p_organization_id: orgId,
        p_default_deck_name: 'ignored default',
      });

      expect(error).toBeNull();
      expect(data).toBe(1);

      const { data: written } = await db
        .from('flashcards')
        .select('front, created_by, organization_id, deck_id')
        .eq('deck_id', ownDeckId)
        .eq('front', `control-${suiteId}-front`);
      expect(dbRows(written)).toEqual([
        {
          front: `control-${suiteId}-front`,
          created_by: student.user.id,
          organization_id: orgId,
          deck_id: ownDeckId,
        },
      ]);
    });
  });

  describe('bulk_create_flashcards', () => {
    it("refuses another user's deck and writes nothing", async () => {
      const callerBefore = await ownedCounts();

      const { data, error } = await studentClient.rpc('bulk_create_flashcards', {
        p_cards: bulkCards(`bulk-deck-${suiteId}`),
        p_user_id: student.user.id,
        p_deck_ids: [foreignDeckId],
      });

      expect(error?.code).toBe(FORBIDDEN);
      expect(data).toBeNull();
      expect(await ownedCounts()).toEqual(callerBefore);
      const foreignCards = await db.from('flashcards').select('id').eq('deck_id', foreignDeckId);
      expect(dbRows(foreignCards.data)).toHaveLength(0);
    });

    it('refuses a non-member organization and writes nothing', async () => {
      const callerBefore = await ownedCounts();

      const { data, error } = await studentClient.rpc('bulk_create_flashcards', {
        p_cards: bulkCards(`bulk-org-${suiteId}`),
        p_user_id: student.user.id,
        p_organization_id: foreignOrgId,
        p_deck_ids: [ownDeckId],
      });

      expect(error?.code).toBe(FORBIDDEN);
      expect(data).toBeNull();
      expect(await ownedCounts()).toEqual(callerBefore);
      const tagged = await db.from('flashcards').select('id').eq('organization_id', foreignOrgId);
      expect(dbRows(tagged.data)).toHaveLength(0);
    });

    it('refuses to write rows owned by another user and writes nothing', async () => {
      const callerBefore = await ownedCounts();
      const victimBefore = await ownedCounts(otherStudent.user.id);

      const { data, error } = await studentClient.rpc('bulk_create_flashcards', {
        p_cards: bulkCards(`bulk-owner-${suiteId}`),
        p_user_id: otherStudent.user.id,
        p_organization_id: orgId,
        p_deck_ids: [ownDeckId],
      });

      expect(error?.code).toBe(FORBIDDEN);
      expect(data).toBeNull();
      expect(await ownedCounts()).toEqual(callerBefore);
      expect(await ownedCounts(otherStudent.user.id)).toEqual(victimBefore);
      const stolen = await db
        .from('flashcards')
        .select('id')
        .eq('created_by', otherStudent.user.id);
      expect(dbRows(stolen.data)).toHaveLength(0);
    });

    it("creates cards for the caller's own deck, organization and id", async () => {
      const { data, error } = await studentClient.rpc('bulk_create_flashcards', {
        p_cards: bulkCards(`bulk-control-${suiteId}`),
        p_user_id: student.user.id,
        p_organization_id: orgId,
        p_visibility: 'personal',
        p_deck_ids: [ownDeckId],
      });

      expect(error).toBeNull();
      expect(data).toHaveLength(1);
      expect(data?.[0]).toMatchObject({
        front: `bulk-control-${suiteId}-front`,
        created_by: student.user.id,
        organization_id: orgId,
        deck_id: ownDeckId,
      });
    });
  });
});
