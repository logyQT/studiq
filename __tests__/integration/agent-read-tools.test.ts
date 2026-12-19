import {
  AccountType,
  type GroupRole,
  type PermissionScope,
  type RequestContext,
  isGroupRole,
} from '@studiq/authz';
import { getDeckTool } from '@studiq/server/agents/tools/read/get-deck.tool';
import { getFlashcardTool } from '@studiq/server/agents/tools/read/get-flashcard.tool';
import { getQuestionTool } from '@studiq/server/agents/tools/read/get-question.tool';
import { listDecksTool } from '@studiq/server/agents/tools/read/list-decks.tool';
import { listFlashcardsTool } from '@studiq/server/agents/tools/read/list-flashcards.tool';
import { listQuestionBanksTool } from '@studiq/server/agents/tools/read/list-question-banks.tool';
import { listQuestionsTool } from '@studiq/server/agents/tools/read/list-questions.tool';
import { revealQuestionTool } from '@studiq/server/agents/tools/read/reveal-question.tool';
import { conversationStorage } from '@studiq/server/lib/conversation-context';
import { isPermissionScope } from '@studiq/server/lib/authz';
import type { ToolExecutionOptions } from 'ai';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { asJson, json } from '#test/helpers/json';
import { createTestUser, randomTag, type TestUserFixture } from '#test/helpers/test-user';
import {
  cleanupOrganizationDeep,
  mockUser,
  seedGroupMembership,
  seedOrganization,
  seedOrgMembership,
} from '#test/integration/helpers';
import {
  createNextRequestWithParams,
  createTypedServiceClient,
} from '#test/integration/test-utils';
import { POST as revealPost } from '@/app/(backend)/api/v1/questions/[id]/reveal/route';
import { isRecord } from '@/lib/unknown-value';

// #1998 acceptance: read tools and the study-reveal path apply the caller's own
// readable scope, org and privacy boundaries, assessment seal and answer-key rules.
// The app-facing tools run with the service-role client (`mockUser`), so the
// accessible scope filters themselves are what this suite proves.

const tag = randomTag(8);
const service = createTypedServiceClient();

interface SeededOrganization {
  org: { id: string };
  adminRoleId: string;
  teacherRoleId: string;
  memberRoleId: string;
  defaultGroupId: string;
}

function toolOptions(callId: string): ToolExecutionOptions<Record<string, unknown>> {
  return { toolCallId: callId, messages: [], context: {} };
}

function withContext<T>(ctx: RequestContext, run: () => Promise<T>): Promise<T> {
  return conversationStorage.run({ conversationId: `agent-read-${tag}`, requestContext: ctx }, run);
}

function toolError(result: unknown): string | null {
  return isRecord(result) && result.type === 'error' && typeof result.error === 'string'
    ? result.error
    : null;
}

function collectionIds(result: unknown, key: string): string[] {
  if (!isRecord(result) || !Array.isArray(result[key])) return [];
  return (result[key] as unknown[]).flatMap((item) =>
    isRecord(item) && typeof item.id === 'string' ? [item.id] : [],
  );
}

function field(result: unknown, key: string): unknown {
  return isRecord(result) ? result[key] : undefined;
}

function accountTypeOf(role: TestUserFixture['role']): AccountType {
  if (role === 'educator') return AccountType.EDUCATOR;
  if (role === 'manager') return AccountType.MANAGER;
  return AccountType.STUDENT;
}

async function contextFor(
  user: TestUserFixture,
  activeOrgId: string | null,
): Promise<RequestContext> {
  let orgRoleId: string | null = null;
  const permissionScopes: Partial<Record<string, PermissionScope>> = {};
  const groupIds: string[] = [];
  const groupRoles: Record<string, GroupRole> = {};

  if (activeOrgId) {
    const { data: membership, error: membershipError } = await service
      .from('org_members')
      .select('org_role_id')
      .eq('organization_id', activeOrgId)
      .eq('user_id', user.id)
      .maybeSingle();
    if (membershipError) throw new Error(`membership: ${membershipError.message}`);
    if (membership) {
      orgRoleId = membership.org_role_id;
      const { data: permissions, error: permissionError } = await service
        .from('org_role_permissions')
        .select('permission_key, scope')
        .eq('org_role_id', membership.org_role_id);
      if (permissionError) throw new Error(`permissions: ${permissionError.message}`);
      for (const row of permissions) {
        if (isPermissionScope(row.scope)) permissionScopes[row.permission_key] = row.scope;
      }
    }

    const { data: groups, error: groupError } = await service
      .from('group_members')
      .select('group_id, role')
      .eq('user_id', user.id);
    if (groupError) throw new Error(`groups: ${groupError.message}`);
    for (const row of groups) {
      if (!isGroupRole(row.role)) continue;
      groupIds.push(row.group_id);
      groupRoles[row.group_id] = row.role;
    }
  }

  return {
    traceId: `agent-read-${tag}`,
    userId: user.id,
    accountType: accountTypeOf(user.role),
    orgRoleId,
    activeOrgId,
    url: 'http://localhost/api/v1/ai/chat',
    method: 'POST',
    groupIds,
    groupRoles,
    permissionScopes,
  };
}

describe('Agent Q read tools and reveal isolation (#1998)', () => {
  let orgA!: SeededOrganization;
  let orgB!: SeededOrganization;
  let teacherA!: TestUserFixture;
  let learner!: TestUserFixture;
  let peer!: TestUserFixture;
  let managerB!: TestUserFixture;

  let ownerCtx!: RequestContext;
  let learnerCtx!: RequestContext;
  let peerCtx!: RequestContext;
  let managerBCtx!: RequestContext;

  let privateDeckId!: string;
  let privateCardId!: string;
  let privateBankId!: string;
  let privateQuestionId!: string;
  let privateCorrectId!: string;

  let sharedBankId!: string;
  let sharedQuestionId!: string;
  let sharedCorrectId!: string;
  let sealedQuestionId!: string;

  let assignmentId!: string;
  const userIds: string[] = [];

  beforeAll(async () => {
    orgA = asJson<SeededOrganization>(await seedOrganization(`agent-read-a-${tag}`));
    orgB = asJson<SeededOrganization>(await seedOrganization(`agent-read-b-${tag}`));

    teacherA = await createTestUser({ role: 'educator' });
    learner = await createTestUser({ role: 'student' });
    peer = await createTestUser({ role: 'student' });
    managerB = await createTestUser({ role: 'manager' });
    userIds.push(teacherA.id, learner.id, peer.id, managerB.id);

    await seedOrgMembership({
      organizationId: orgA.org.id,
      userId: teacherA.id,
      orgRoleId: orgA.teacherRoleId,
    });
    await seedOrgMembership({
      organizationId: orgA.org.id,
      userId: learner.id,
      orgRoleId: orgA.memberRoleId,
    });
    await seedOrgMembership({
      organizationId: orgA.org.id,
      userId: peer.id,
      orgRoleId: orgA.memberRoleId,
    });
    await seedOrgMembership({
      organizationId: orgB.org.id,
      userId: managerB.id,
      orgRoleId: orgB.adminRoleId,
    });
    await seedGroupMembership({
      groupId: orgA.defaultGroupId,
      userId: learner.id,
      role: 'member',
    });
    await seedGroupMembership({
      groupId: orgA.defaultGroupId,
      userId: peer.id,
      role: 'member',
    });

    ownerCtx = await contextFor(teacherA, orgA.org.id);
    learnerCtx = await contextFor(learner, orgA.org.id);
    peerCtx = await contextFor(peer, orgA.org.id);
    managerBCtx = await contextFor(managerB, orgB.org.id);

    const { data: privateDeck, error: privateDeckError } = await service
      .from('flashcard_decks')
      .insert({
        name: `private-deck-${tag}`,
        created_by: teacherA.id,
        organization_id: orgA.org.id,
        visibility: 'personal',
      })
      .select('id')
      .single();
    if (privateDeckError) throw new Error(`private deck: ${privateDeckError.message}`);
    privateDeckId = privateDeck.id;

    const { data: privateCard, error: privateCardError } = await service
      .from('flashcards')
      .insert({
        front: `private-front-${tag}`,
        back: `private-back-${tag}`,
        deck_id: privateDeckId,
        created_by: teacherA.id,
        organization_id: orgA.org.id,
        visibility: 'personal',
      })
      .select('id')
      .single();
    if (privateCardError) throw new Error(`private card: ${privateCardError.message}`);
    privateCardId = privateCard.id;

    const { data: privateBank, error: privateBankError } = await service
      .from('question_banks')
      .insert({
        name: `private-bank-${tag}`,
        created_by: teacherA.id,
        organization_id: orgA.org.id,
        visibility: 'personal',
      })
      .select('id')
      .single();
    if (privateBankError) throw new Error(`private bank: ${privateBankError.message}`);
    privateBankId = privateBank.id;

    const privateQuestion = await insertQuestion({
      bankId: privateBankId,
      content: `private-question-${tag}`,
      explanation: 'PRIVATE EXPLANATION',
    });
    privateQuestionId = privateQuestion.id;
    privateCorrectId = privateQuestion.correctId;

    const { data: sharedBank, error: sharedBankError } = await service
      .from('question_banks')
      .insert({
        name: `shared-bank-${tag}`,
        created_by: teacherA.id,
        organization_id: orgA.org.id,
        visibility: 'group',
      })
      .select('id')
      .single();
    if (sharedBankError) throw new Error(`shared bank: ${sharedBankError.message}`);
    sharedBankId = sharedBank.id;
    const { error: shareError } = await service
      .from('bank_groups')
      .insert({ bank_id: sharedBankId, group_id: orgA.defaultGroupId });
    if (shareError) throw new Error(`bank share: ${shareError.message}`);

    const sharedQuestion = await insertQuestion({
      bankId: sharedBankId,
      content: `shared-question-${tag}`,
      explanation: 'SHARED EXPLANATION',
    });
    sharedQuestionId = sharedQuestion.id;
    sharedCorrectId = sharedQuestion.correctId;

    const sealedQuestion = await insertQuestion({
      bankId: sharedBankId,
      content: `sealed-question-${tag}`,
      explanation: 'SEALED EXPLANATION',
    });
    sealedQuestionId = sealedQuestion.id;

    const { data: assignment, error: assignmentError } = await service
      .from('teacher_assignments')
      .insert({
        organization_id: orgA.org.id,
        created_by: teacherA.id,
        title: `agent-read-assignment-${tag}`,
        status: 'published',
        start_time: null,
        deadline: new Date(Date.now() + 86_400_000).toISOString(),
        question_count: 1,
        total_points: 1,
      })
      .select('id')
      .single();
    if (assignmentError) throw new Error(`assignment: ${assignmentError.message}`);
    assignmentId = assignment.id;

    const { error: boundError } = await service.from('assignment_questions').insert({
      assignment_id: assignmentId,
      question_id: sealedQuestionId,
      order_index: 0,
      points: 1,
    });
    if (boundError) throw new Error(`assignment question: ${boundError.message}`);
    const { error: targetError } = await service.from('assignment_targets').insert({
      assignment_id: assignmentId,
      student_id: learner.id,
    });
    if (targetError) throw new Error(`assignment target: ${targetError.message}`);
  });

  async function insertQuestion(data: {
    bankId: string;
    content: string;
    explanation: string;
  }): Promise<{ id: string; correctId: string }> {
    const { data: question, error: questionError } = await service
      .from('questions')
      .insert({
        bank_id: data.bankId,
        content: data.content,
        explanation: data.explanation,
        created_by: teacherA.id,
        organization_id: orgA.org.id,
        type: 'mcq',
        visibility: 'group',
      })
      .select('id')
      .single();
    if (questionError) throw new Error(`question: ${questionError.message}`);
    const { data: options, error: optionError } = await service
      .from('question_options')
      .insert([
        { question_id: question.id, content: 'correct option', is_correct: true, order_index: 0 },
        { question_id: question.id, content: 'wrong option', is_correct: false, order_index: 1 },
      ])
      .select('id, is_correct');
    if (optionError) throw new Error(`options: ${optionError.message}`);
    const correct = options.find((option) => option.is_correct);
    if (!correct) throw new Error('mcq has no correct option');
    return { id: question.id, correctId: correct.id };
  }

  afterAll(async () => {
    await service.from('exposure_events').delete().in('student_id', userIds);
    await service.from('teacher_assignments').delete().eq('id', assignmentId);
    await service
      .from('question_options')
      .delete()
      .in('question_id', [privateQuestionId, sharedQuestionId, sealedQuestionId]);
    await service
      .from('questions')
      .delete()
      .in('id', [privateQuestionId, sharedQuestionId, sealedQuestionId]);
    await service.from('bank_groups').delete().in('bank_id', [privateBankId, sharedBankId]);
    await service.from('question_banks').delete().in('id', [privateBankId, sharedBankId]);
    await service.from('flashcards').delete().eq('id', privateCardId);
    await service.from('flashcard_decks').delete().eq('id', privateDeckId);
    await cleanupOrganizationDeep(orgA.org.id);
    await cleanupOrganizationDeep(orgB.org.id);
    for (const userId of userIds) {
      await service.auth.admin.deleteUser(userId).catch(() => undefined);
    }
  });

  it('lets the owner list and read their deck, cards, bank and question through the tools', async () => {
    mockUser(teacherA);
    const deckList = await withContext(ownerCtx, () =>
      listDecksTool.execute({}, toolOptions('l1')),
    );
    expect(collectionIds(deckList, 'decks')).toContain(privateDeckId);
    const deck = await withContext(ownerCtx, () =>
      getDeckTool.execute({ deckId: privateDeckId }, toolOptions('l2')),
    );
    expect(toolError(deck)).toBeNull();
    expect(field(field(deck, 'deck'), 'id')).toBe(privateDeckId);

    const cardList = await withContext(ownerCtx, () =>
      listFlashcardsTool.execute({}, toolOptions('l3')),
    );
    expect(collectionIds(cardList, 'flashcards')).toContain(privateCardId);
    const card = await withContext(ownerCtx, () =>
      getFlashcardTool.execute({ flashcardId: privateCardId }, toolOptions('l4')),
    );
    expect(toolError(card)).toBeNull();
    expect(field(field(card, 'flashcard'), 'id')).toBe(privateCardId);

    const bankList = await withContext(ownerCtx, () =>
      listQuestionBanksTool.execute({}, toolOptions('l5')),
    );
    expect(collectionIds(bankList, 'questionBanks')).toEqual(
      expect.arrayContaining([privateBankId, sharedBankId]),
    );
    const questionList = await withContext(ownerCtx, () =>
      listQuestionsTool.execute({}, toolOptions('l6')),
    );
    expect(collectionIds(questionList, 'questions')).toEqual(
      expect.arrayContaining([privateQuestionId, sharedQuestionId, sealedQuestionId]),
    );
    const question = await withContext(ownerCtx, () =>
      getQuestionTool.execute({ questionId: privateQuestionId }, toolOptions('l7')),
    );
    expect(toolError(question)).toBeNull();
    const stored = field(question, 'question');
    expect(field(stored, 'id')).toBe(privateQuestionId);
    expect(field(stored, 'explanation')).toBe('PRIVATE EXPLANATION');
    const options = isRecord(stored) && Array.isArray(stored.options) ? stored.options : [];
    expect(options).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: privateCorrectId, isCorrect: true })]),
    );
  });

  it('hides private and foreign rows from a second user and another organisation on every read path', async () => {
    mockUser(peer);
    for (const ctx of [peerCtx, managerBCtx]) {
      const deckList = await withContext(ctx, () => listDecksTool.execute({}, toolOptions('h1')));
      expect(collectionIds(deckList, 'decks')).not.toContain(privateDeckId);
      const cardList = await withContext(ctx, () =>
        listFlashcardsTool.execute({}, toolOptions('h2')),
      );
      expect(collectionIds(cardList, 'flashcards')).not.toContain(privateCardId);
      const bankList = await withContext(ctx, () =>
        listQuestionBanksTool.execute({}, toolOptions('h3')),
      );
      expect(collectionIds(bankList, 'questionBanks')).not.toContain(privateBankId);
      const questionList = await withContext(ctx, () =>
        listQuestionsTool.execute({}, toolOptions('h4')),
      );
      expect(collectionIds(questionList, 'questions')).not.toContain(privateQuestionId);

      expect(
        toolError(
          await withContext(ctx, () =>
            getDeckTool.execute({ deckId: privateDeckId }, toolOptions('h5')),
          ),
        ),
      ).toBe('NOT_FOUND');
      expect(
        toolError(
          await withContext(ctx, () =>
            getFlashcardTool.execute({ flashcardId: privateCardId }, toolOptions('h6')),
          ),
        ),
      ).toBe('NOT_FOUND');
      expect(
        toolError(
          await withContext(ctx, () =>
            getQuestionTool.execute({ questionId: privateQuestionId }, toolOptions('h7')),
          ),
        ),
      ).toBe('NOT_FOUND');
      const reveal = await withContext(ctx, () =>
        revealQuestionTool.execute(
          { questionId: privateQuestionId, includeCorrectOptions: true },
          toolOptions('h8'),
        ),
      );
      expect(toolError(reveal)).toBe('NOT_FOUND');
      expect(JSON.stringify(reveal)).not.toContain('PRIVATE EXPLANATION');
    }

    const personalCtx = await contextFor(peer, null);
    const personalRead = await withContext(personalCtx, () =>
      getQuestionTool.execute({ questionId: privateQuestionId }, toolOptions('h9')),
    );
    expect(toolError(personalRead)).toBe('NOT_FOUND');
    const personalReveal = await withContext(personalCtx, () =>
      revealQuestionTool.execute(
        { questionId: privateQuestionId, includeCorrectOptions: true },
        toolOptions('h10'),
      ),
    );
    expect(toolError(personalReveal)).toBe('NOT_FOUND');
    expect(JSON.stringify(personalReveal)).not.toContain('PRIVATE EXPLANATION');

    const peerBanks = await withContext(peerCtx, () =>
      listQuestionBanksTool.execute({}, toolOptions('p1')),
    );
    expect(collectionIds(peerBanks, 'questionBanks')).toContain(sharedBankId);
    const peerQuestions = await withContext(peerCtx, () =>
      listQuestionsTool.execute({}, toolOptions('p2')),
    );
    expect(collectionIds(peerQuestions, 'questions')).toContain(sharedQuestionId);

    const foreignBanks = await withContext(managerBCtx, () =>
      listQuestionBanksTool.execute({}, toolOptions('p3')),
    );
    expect(collectionIds(foreignBanks, 'questionBanks')).not.toContain(sharedBankId);
    const foreignQuestions = await withContext(managerBCtx, () =>
      listQuestionsTool.execute({}, toolOptions('p4')),
    );
    expect(collectionIds(foreignQuestions, 'questions')).not.toContain(sharedQuestionId);

    mockUser(peer);
    const { request, params } = createNextRequestWithParams(
      `http://localhost/api/v1/questions/${privateQuestionId}/reveal`,
      { id: privateQuestionId },
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ includeKey: true }),
      },
      { active_org_id: orgA.org.id },
    );
    const routeResponse = await revealPost(request, { params });
    expect(routeResponse.status).toBe(404);
    const routeBody = await json<{ error?: string }>(routeResponse);
    expect(routeBody.error).toBe('NOT_FOUND');
  });

  it('keeps a question held by an open assessment absent from list, get and reveal for the learner', async () => {
    mockUser(learner);
    const list = await withContext(learnerCtx, () =>
      listQuestionsTool.execute({ bankId: sharedBankId }, toolOptions('s1')),
    );
    expect(collectionIds(list, 'questions')).toContain(sharedQuestionId);
    expect(collectionIds(list, 'questions')).not.toContain(sealedQuestionId);
    expect(collectionIds(list, 'questions')).not.toContain(privateQuestionId);

    expect(
      toolError(
        await withContext(learnerCtx, () =>
          getQuestionTool.execute({ questionId: sealedQuestionId }, toolOptions('s2')),
        ),
      ),
    ).toBe('NOT_FOUND');
    const reveal = await withContext(learnerCtx, () =>
      revealQuestionTool.execute(
        { questionId: sealedQuestionId, includeCorrectOptions: true },
        toolOptions('s3'),
      ),
    );
    expect(toolError(reveal)).toBe('NOT_FOUND');
    expect(JSON.stringify(reveal)).not.toContain('SEALED EXPLANATION');

    const { data: exposures, error } = await service
      .from('exposure_events')
      .select('id')
      .eq('student_id', learner.id)
      .eq('question_id', sealedQuestionId);
    if (error) throw new Error(`exposure events: ${error.message}`);
    expect(exposures).toHaveLength(0);
  });

  it('omits the answer key from a learner question read', async () => {
    mockUser(learner);
    const result = await withContext(learnerCtx, () =>
      getQuestionTool.execute({ questionId: sharedQuestionId }, toolOptions('k1')),
    );
    expect(toolError(result)).toBeNull();
    const question = field(result, 'question');
    expect(isRecord(question)).toBe(true);
    if (!isRecord(question)) return;
    expect(Object.hasOwn(question, 'explanation')).toBe(false);
    expect(Object.hasOwn(question, 'modelAnswer')).toBe(false);
    const options = Array.isArray(question.options) ? question.options : [];
    expect(options.length).toBeGreaterThan(0);
    expect(options.every((option) => isRecord(option) && !('isCorrect' in option))).toBe(true);
  });

  it('records an exposure for a learner reveal and none for a staff key holder', async () => {
    mockUser(learner);
    const learnerReveal = await withContext(learnerCtx, () =>
      revealQuestionTool.execute(
        { questionId: sharedQuestionId, includeCorrectOptions: true },
        toolOptions('e1'),
      ),
    );
    expect(toolError(learnerReveal)).toBeNull();
    expect(field(learnerReveal, 'explanation')).toBe('SHARED EXPLANATION');
    expect(field(learnerReveal, 'correctOptionIds')).toEqual([sharedCorrectId]);

    const { data: learnerExposures, error: learnerError } = await service
      .from('exposure_events')
      .select('question_id, student_id')
      .eq('student_id', learner.id)
      .eq('question_id', sharedQuestionId);
    if (learnerError) throw new Error(`learner exposures: ${learnerError.message}`);
    expect(learnerExposures).toEqual([{ question_id: sharedQuestionId, student_id: learner.id }]);

    mockUser(teacherA);
    const ownerReveal = await withContext(ownerCtx, () =>
      revealQuestionTool.execute(
        { questionId: privateQuestionId, includeCorrectOptions: true },
        toolOptions('e2'),
      ),
    );
    expect(toolError(ownerReveal)).toBeNull();
    expect(field(ownerReveal, 'explanation')).toBe('PRIVATE EXPLANATION');
    expect(field(ownerReveal, 'correctOptionIds')).toEqual([privateCorrectId]);

    const { data: staffExposures, error: staffError } = await service
      .from('exposure_events')
      .select('id')
      .eq('student_id', teacherA.id);
    if (staffError) throw new Error(`staff exposures: ${staffError.message}`);
    expect(staffExposures).toHaveLength(0);
  });
});
