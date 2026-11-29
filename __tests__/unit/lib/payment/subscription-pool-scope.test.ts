import { AccountType } from '@studiq/authz';
import { SupabaseStripeBillingRepository } from '@studiq/server/lib/payment/stripe-repository';
import { SupabaseStripeWebhookRepository } from '@studiq/server/lib/payment/stripe-webhook.repository';
import type { Database } from '@studiq/server/types/database';
import type { SupabaseClient } from '@supabase/supabase-js';
import { asJson } from '#test/helpers/json';
import { describe, expect, it, vi } from 'vitest';

/**
 * #1511 §4.2: a licence pool has its own live `billing_subscriptions` row. The
 * organization plan read must add `.is('licence_pool_id', null)`; without it a
 * pool row satisfies `findActiveSubscription` and, for example, reports the
 * wrong billed plan or blocks a legitimate plan purchase with `CONFLICT`.
 */
interface QueryDouble {
  select: ReturnType<typeof vi.fn>;
  eq: ReturnType<typeof vi.fn>;
  in: ReturnType<typeof vi.fn>;
  is: ReturnType<typeof vi.fn>;
  match: ReturnType<typeof vi.fn>;
  not: ReturnType<typeof vi.fn>;
  order: ReturnType<typeof vi.fn>;
  limit: ReturnType<typeof vi.fn>;
  maybeSingle: ReturnType<typeof vi.fn>;
}

function createQuery(): QueryDouble {
  const query: QueryDouble = {
    select: vi.fn(),
    eq: vi.fn(),
    in: vi.fn(),
    is: vi.fn(),
    match: vi.fn(),
    not: vi.fn(),
    order: vi.fn(),
    limit: vi.fn(),
    maybeSingle: vi.fn(),
  };
  for (const method of ['select', 'eq', 'in', 'is', 'match', 'not', 'order', 'limit'] as const) {
    query[method].mockReturnValue(query);
  }
  return query;
}

function createClient(query: QueryDouble) {
  return asJson<SupabaseClient<Database>>({ from: vi.fn().mockReturnValue(query) });
}

const orgOwner = {
  type: 'org' as const,
  orgId: 'org-1',
  userId: 'u-9',
  accountType: AccountType.MANAGER,
};

describe('findActiveSubscription ignores a licence pool row (#1511)', () => {
  it('rejects a pool row in the checkout repository', async () => {
    const query = createQuery();
    query.maybeSingle.mockResolvedValueOnce({ data: null, error: null });
    const repository = new SupabaseStripeBillingRepository(() => createClient(query));

    await repository.findActiveSubscription(orgOwner, false);

    expect(query.is).toHaveBeenCalledWith('licence_pool_id', null);
  });

  it('rejects a pool row in the webhook repository', async () => {
    const query = createQuery();
    query.maybeSingle.mockResolvedValueOnce({ data: null, error: null });
    const repository = new SupabaseStripeWebhookRepository(() => createClient(query));

    await repository.findActiveSubscription({ type: 'org', orgId: 'org-1' }, false);

    expect(query.is).toHaveBeenCalledWith('licence_pool_id', null);
  });
});
