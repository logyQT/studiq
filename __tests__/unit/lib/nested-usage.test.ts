import { AccountType, type RequestContext } from '@studiq/authz';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const trackTokenUsageMock = vi.fn<(...args: unknown[]) => Promise<unknown>>();

vi.mock('@studiq/server/services/limits', () => ({
  AI_TOKENS_LIMIT_KEY: 'max_ai_tokens_per_day',
  limitsResolver: {
    trackTokenUsage: (...args: unknown[]) => trackTokenUsageMock(...args),
  },
}));

import { trackNestedUsage } from '@studiq/server/lib/ai/nested-usage';
import { conversationStorage } from '@studiq/server/lib/conversation-context';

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

const inConversation = <T>(run: () => Promise<T>) =>
  conversationStorage.run({ conversationId: 'conv-1', requestContext }, run);

beforeEach(() => {
  trackTokenUsageMock.mockReset().mockResolvedValue(undefined);
});

describe('trackNestedUsage', () => {
  it('records the tokens of a nested call for the caller of the conversation and returns them', async () => {
    const tokens = await inConversation(() =>
      trackNestedUsage({ inputTokens: 200, outputTokens: 45 }, 'fetch_material'),
    );

    expect(trackTokenUsageMock).toHaveBeenCalledExactlyOnceWith(requestContext, 200, 45);
    expect(tokens).toEqual({ input: 200, output: 45 });
  });

  it('counts a missing figure as zero', async () => {
    await inConversation(() => trackNestedUsage({ inputTokens: 80 }, 'fetch_material'));

    expect(trackTokenUsageMock).toHaveBeenCalledExactlyOnceWith(requestContext, 80, 0);
  });

  it('writes nothing for a call that used no tokens, or reported no usage at all', async () => {
    await inConversation(() => trackNestedUsage({ inputTokens: 0, outputTokens: 0 }, 'x'));
    await inConversation(() => trackNestedUsage(undefined, 'x'));

    expect(trackTokenUsageMock).not.toHaveBeenCalled();
  });

  it('has no caller to charge outside a conversation, so it writes nothing', async () => {
    const tokens = await trackNestedUsage({ inputTokens: 10, outputTokens: 5 }, 'x');

    expect(trackTokenUsageMock).not.toHaveBeenCalled();
    expect(tokens).toEqual({ input: 10, output: 5 });
  });

  it('swallows a failed write: the tool result must not become an error', async () => {
    trackTokenUsageMock.mockRejectedValue(new Error('rpc down'));

    await expect(
      inConversation(() => trackNestedUsage({ inputTokens: 10, outputTokens: 5 }, 'x')),
    ).resolves.toEqual({ input: 10, output: 5 });
  });
});
