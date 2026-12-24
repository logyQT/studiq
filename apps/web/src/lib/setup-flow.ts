import { normalizeInviteToken } from '@studiq/server/lib/invite-token';
import type { InviteTokenState, SetupAction } from '@/lib/setup';
import { ApiError } from '@/lib/api';

export type SetupSubmitErrorKind =
  'invalid-code' | 'already-used' | 'class-invite' | 'org-full' | 'server';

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
 *
 * `GONE` is its own answer: the server has seen this token and it is spent or
 * expired, which is a different instruction from "the code is wrong". Collapsing
 * the two sent a retry after a successful accept back to the same field with a
 * message that said nothing about the token being used up (#1877).
 *
 * `UNPROCESSABLE_ENTITY` on a join is the class-invitation refusal: the token is
 * valid and no retry will help, so it must not read as a transient fault. Every
 * other 422 is a malformed packet the shell does not build.
 */
export function classifySetupError(error: unknown): SetupSubmitError {
  if (error instanceof ApiError) {
    if (error.code === 'GONE') {
      return { kind: 'already-used', code: error.code };
    }
    if (error.code === 'NOT_FOUND') {
      return { kind: 'invalid-code', code: error.code };
    }
    if (error.code === 'UNPROCESSABLE_ENTITY') {
      return { kind: 'class-invite', code: error.code };
    }
    if (error.code === 'USAGE_LIMIT_EXCEEDED') {
      return { kind: 'org-full', code: error.code };
    }
    return { kind: 'server', code: error.code };
  }
  return { kind: 'server', code: null };
}

/**
 * Whether a finished packet leaves the invite handoff that opened the form.
 *
 * A successful accept spends the token, so the URL must stop describing a
 * pending join: `?intent=join` outranks the completion fact by design (ADR-0016
 * §4.1 keeps it above `done` for the opt-in "join another space" surface), and
 * left in place it reopens the join form on a spent token (#1877). A failed
 * packet keeps the handoff so the token and the reason stay visible.
 */
export function clearsInviteHandoff(input: {
  action: SetupAction;
  intent: 'join' | null;
  token: string | null;
}): boolean {
  return (
    input.action === 'join' &&
    input.intent === 'join' &&
    typeof input.token === 'string' &&
    input.token.length > 0
  );
}

/**
 * Bounded reason for a failed join or create event (ADR-0016 §4.11). The
 * class-invitation refusal is not a wrong code and gets its own reason; a
 * transport failure maps to `network`, and every other server failure to
 * `server`. Every kind is mapped so the event schema can never receive a raw
 * server code or free text.
 */
export type SetupEventFailureReason =
  'invalid-code' | 'expired-code' | 'class-invite' | 'org-full' | 'server' | 'network';

export function setupFailureReason(error: SetupSubmitError): SetupEventFailureReason {
  if (error.kind === 'server') {
    return error.code === 'NETWORK_ERROR' ? 'network' : 'server';
  }
  if (error.kind === 'already-used') return 'expired-code';
  if (error.kind === 'class-invite') return 'class-invite';
  if (error.kind === 'org-full') return 'org-full';
  return 'invalid-code';
}

/**
 * The completion fact, server first. `profiles.setup_completed_at` is written by
 * the finalize packet and reported by `/setup/state`; the local value only
 * covers a read that has not landed yet, so a remount or a reload keeps the
 * answer the profile already holds (ADR-0016 §4.6).
 */
export function resolveCompletionFact(input: {
  serverCompletedAt: string | null;
  localCompletedAt: string | null;
}): string | null {
  return input.serverCompletedAt === null ? input.localCompletedAt : input.serverCompletedAt;
}

/**
 * What the handoff's token can still do, from the public preview's outcome.
 *
 * The preview answers `200` for a usable invitation and `GONE` for a spent or
 * expired one, so a successful read is the only `usable`. Everything else — a
 * `GONE`, a `NOT_FOUND` for a code no row carries, or a read that failed — is
 * `spent`: the token cannot be accepted, whatever the reason, and a completed
 * account has nothing left to do with it. Only a read with no answer yet is
 * `null`, because there both branches are still open (#1877, R3-B1).
 */
export function resolveInviteTokenState(input: {
  isSuccess: boolean;
  error: unknown;
}): InviteTokenState {
  if (input.isSuccess) return 'usable';
  return input.error ? 'spent' : null;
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
