import type { AccountType } from '@studiq/authz';
import { ApiError, apiGet, apiPost } from '@/lib/api';

/** What a persona change in the account settings ended as (ADR-0016 §4.12). */
export type PersonaChange =
  | 'changed'
  | 'paid_plan'
  | 'seat'
  /** Refused, and the reason could not be read. */
  | 'refused'
  /** The write may have landed; the session was not refreshed. Safe to send again. */
  | 'retry'
  | 'failed';

/**
 * The route answers one `409` for both blocks. A paid personal plan is the one the client can
 * read; without it the block is the assigned seat.
 */
async function refusalReason(): Promise<PersonaChange> {
  try {
    const plan = await apiGet<{ priceMonthly: number }>('/api/v1/me/personal-plan');
    return plan.priceMonthly > 0 ? 'paid_plan' : 'seat';
  } catch {
    return 'refused';
  }
}

export async function changePersona(accountType: AccountType): Promise<PersonaChange> {
  try {
    await apiPost('/api/v1/setup/account-type', { accountType, mode: 'change' });
    return 'changed';
  } catch (error) {
    if (!(error instanceof ApiError)) return 'failed';
    if (error.status === 409) return refusalReason();
    return error.status === 503 ? 'retry' : 'failed';
  }
}
