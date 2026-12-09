import { normalizeInviteToken } from '@studiq/server/lib/invite-token';
import { ApiError } from '@/lib/api';

export type SetupSubmitErrorKind = 'invalid-code' | 'org-full' | 'server';

export interface SetupSubmitError {
  kind: SetupSubmitErrorKind;
  code: string | null;
}

/** The server's create-name limit; the field enforces the same value. */
export const SETUP_CREATE_NAME_MAX = 64;

/**
 * A local create-name problem, decided before anything is sent. `null` means the
 * name may travel; the server checks again.
 */
export function validateCreateName(name: string): 'empty' | null {
  return name.trim().length === 0 ? 'empty' : null;
}

/**
 * Maps an API failure to the one inline block the form shows. An invitation
 * failure is a field problem; a seat or server failure is a retry above the
 * primary; neither may be reported as a toast.
 */
export function classifySetupError(error: unknown): SetupSubmitError {
  if (error instanceof ApiError) {
    if (error.code === 'NOT_FOUND' || error.code === 'GONE') {
      return { kind: 'invalid-code', code: error.code };
    }
    if (error.code === 'USAGE_LIMIT_EXCEEDED' || error.code === 'ERROR_USAGE_LIMIT_EXCEEDED') {
      return { kind: 'org-full', code: error.code };
    }
    return { kind: 'server', code: error.code };
  }
  return { kind: 'server', code: null };
}

/**
 * A pasted invitation link is read for its code and replaced in place. Any
 * other value — a code, or text the database may still recognise — is kept
 * exactly as typed.
 */
export function normaliseInviteInput(raw: string): { value: string; changed: boolean } {
  const normalized = normalizeInviteToken(raw);
  if (normalized !== null && normalized !== raw.trim()) {
    return { value: normalized, changed: true };
  }
  return { value: raw, changed: false };
}
