import { AccountType, isAccountType } from '@studiq/authz';
import { ApiError } from '@/lib/api';

const PERSONA_OPTIONS: readonly AccountType[] = [
  AccountType.STUDENT,
  AccountType.EDUCATOR,
  AccountType.MANAGER,
];

/** The verified claim outranks the metadata copy; neither is trusted as a raw value. */
export function resolveAccountPersona(claim: unknown, metadata: unknown): AccountType | null {
  if (isAccountType(claim)) return claim;
  return isAccountType(metadata) ? metadata : null;
}

/** The two personas the current one can switch to, in a stable order. */
export function otherPersonas(current: AccountType): AccountType[] {
  return PERSONA_OPTIONS.filter((persona) => persona !== current);
}

export type PersonaChangeError = 'conflict' | 'refresh' | 'generic';

/**
 * `409` is a paid personal plan or an assigned seat; `503` is a write that
 * landed before the session refresh failed. The server sends one `CONFLICT`
 * code for both refusals, so the copy names both.
 */
export function classifyPersonaChangeError(error: unknown): PersonaChangeError {
  if (error instanceof ApiError) {
    if (error.status === 409 || error.code === 'CONFLICT') return 'conflict';
    if (error.status === 503 || error.code === 'SERVICE_UNAVAILABLE') return 'refresh';
  }
  return 'generic';
}
