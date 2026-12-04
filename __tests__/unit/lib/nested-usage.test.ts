import { AccountType, type RequestContext } from '@studiq/authz';
import { NESTED_OUTPUT_CEILING } from '@studiq/server/ai/token-budget';
import { admitNestedCall, settleNestedCall } from '@studiq/server/lib/ai/nested-usage';
import { conversationStorage, type RequestBudget } from '@studiq/server/lib/conversation-context';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const trackTokenUsageMock = vi.fn<(...args: unknown[]) => Promise<unknown>>();

vi.mock('@studiq/server/services/limits', () => ({
  AI_TOKENS_LIMIT_KEY: 'max_ai_tokens_per_month',
  limitsResolver: {
    trackTokenUsage: (...args: unknown[]) => trackTokenUsageMock(...args),
  },
}));

const requestContext: RequestContext = {
  traceId: 'test',
  userId: 'u-1',
  accountType: AccountType.STUDENT,
  orgRoleId: null,
  activeOrgId: null,
  url: '',
  method: 'POST',
  groupIds: [],
  groupRoles: {},
  permissionScopes: {},
};

function budget(overrides: Partial<RequestBudget> = {}): RequestBudget {
  return {
    reserved: 32_768,
    stepPrompt: 8_193,
    spent: 0,
    nested: { input: 0, output: 0 },
    committed: 0,
    ...overrides,
  };
}

const inConversation = <T>(requestBudget: RequestBudget | undefined, run: () => T) =>
  conversationStorage.run(
    {
      conversationId: 'conv-1',
      requestContext,
      ...(requestBudget ? { budget: requestBudget } : {}),
    },
    run,
  );

beforeEach(() => {
  trackTokenUsageMock.mockReset().mockResolvedValue(undefined);
});

describe('admitNestedCall and settleNestedCall', () => {
  it('adds a nested call’s usage to the request budget instead of charging the ledger', () => {
    const requestBudget = budget();

    const tokens = inConversation(requestBudget, () => {
      const grant = admitNestedCall(250);
      if (!grant) throw new Error('the hold could pay for the call');
      // The grant takes prompt + cap from the hold before the call runs.
      expect(requestBudget.committed).toBe(250 + grant.maxOutputTokens);

      const settled = settleNestedCall(grant, { inputTokens: 200, outputTokens: 45 });
      expect(requestBudget.committed).toBe(0);
      return settled;
    });

    expect(tokens).toEqual({ input: 200, output: 45 });
    expect(requestBudget.nested).toEqual({ input: 200, output: 45 });
    expect(trackTokenUsageMock).not.toHaveBeenCalled();
  });

  it('caps the call at the hold and refuses one the hold cannot pay for', () => {
    const requestBudget = budget({ reserved: 12_000 });
    const held: number[] = [];

    inConversation(requestBudget, () => {
      const first = admitNestedCall(250);
      if (!first) throw new Error('the first call fits');
      held.push(requestBudget.committed);

      // The first grant took the whole remaining hold: nothing is left.
      expect(admitNestedCall(250)).toBeNull();
      expect(requestBudget.committed).toBe(held[0]);
    });
  });

  it('answers the ceiling and takes no hold when the request has none', () => {
    const requestBudget = budget({ reserved: null });

    inConversation(requestBudget, () => {
      const grant = admitNestedCall(250);
      expect(grant).toMatchObject({
        maxOutputTokens: NESTED_OUTPUT_CEILING,
        committed: 0,
      });
      expect(requestBudget.committed).toBe(0);
    });
  });

  it('releases the hold and charges nothing when the call threw', () => {
    const requestBudget = budget();

    inConversation(requestBudget, () => {
      const grant = admitNestedCall(250);
      if (!grant) throw new Error('the hold could pay for the call');
      expect(requestBudget.committed).toBeGreaterThan(0);

      expect(settleNestedCall(grant, undefined)).toEqual({ input: 0, output: 0 });
      expect(requestBudget.committed).toBe(0);
      expect(requestBudget.nested).toEqual({ input: 0, output: 0 });
    });
  });

  it('charges the grant when a successful call reports no usage', () => {
    const requestBudget = budget();

    inConversation(requestBudget, () => {
      const grant = admitNestedCall(250);
      if (!grant) throw new Error('the hold could pay for the call');
      const tokens = settleNestedCall(grant, {});

      expect(tokens).toEqual({ input: 250, output: grant.maxOutputTokens });
      expect(requestBudget.nested).toEqual(tokens);
    });
  });

  it('writes nothing outside a request', () => {
    const grant = admitNestedCall(250);

    if (!grant) throw new Error('no hold means no refusal');
    expect(grant).toMatchObject({ maxOutputTokens: NESTED_OUTPUT_CEILING, budget: null });
    expect(settleNestedCall(grant, { inputTokens: 10, outputTokens: 5 })).toEqual({
      input: 10,
      output: 5,
    });
    expect(trackTokenUsageMock).not.toHaveBeenCalled();
  });
});
