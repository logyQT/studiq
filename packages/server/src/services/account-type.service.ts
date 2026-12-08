import type { AccountType } from '@studiq/authz';
import { wrapService } from '@studiq/server/lib/observability';
import { failure, success, type ServiceResult } from '@studiq/server/lib/service-result';
import { createClient } from '@studiq/server/lib/supabase/server';
import { toDbFailure } from '@studiq/server/lib/supabase-errors';
import type { SetAccountTypeInput } from '@studiq/server/models/account-type.model';

/** The RPC answers one of these; the two that wrote nothing are not success. */
const WROTE: ReadonlySet<string> = new Set(['applied', 'unchanged']);

/**
 * The one writer of the first persona (ADR-0016 §4.3).
 *
 * `set_account_type_self` is bound to `auth.uid()` and moves
 * `profiles.account_type`, `profiles.personal_plan_key` and
 * `auth.users.raw_app_meta_data` in one transaction, so the row and the claim
 * cannot diverge. The service never names a user id: the database takes it from
 * the session, which is what stops a caller typing another account.
 */
export class AccountTypeService {
  async setAccountType(
    input: SetAccountTypeInput,
  ): Promise<ServiceResult<{ accountType: AccountType }>> {
    const supabase = await createClient();

    const { data, error } = await supabase.rpc('set_account_type_self', {
      p_type: input.accountType,
      p_mode: input.mode,
    });

    if (error) {
      // The RPC raises 22023 for a type or plan key it cannot resolve.
      if (error.code === '22023') return failure('BAD_REQUEST');
      return toDbFailure(error);
    }

    if (data === 'missing') return failure('NOT_FOUND');
    if (!WROTE.has(data)) return failure('CONFLICT');

    return success({ accountType: input.accountType });
  }

  /**
   * Mints a token that carries the new claim and writes the new cookies through
   * the request client's `setAll`. RLS reads the token, so without this refresh
   * the next request still answers `401` even though the row moved. A failure is
   * `503`, never swallowed: the client must retry rather than advance.
   */
  async refreshSession(): Promise<ServiceResult<null>> {
    const supabase = await createClient();
    const { error } = await supabase.auth.refreshSession();

    if (error) return failure('SERVICE_UNAVAILABLE');

    return success(null);
  }
}

export const accountTypeService = wrapService(new AccountTypeService(), 'account-type.service');
