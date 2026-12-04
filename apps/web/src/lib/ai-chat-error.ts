import type { AiScopeKind, AiWindowKind } from '@studiq/server/lib/limit-windows';
import { isRecord } from '@/lib/unknown-value';

/**
 * The refusal detail the AI chat route sends with `USAGE_LIMIT_EXCEEDED` (#1721):
 * which scope and which window ran out. `scope` and `window` are `null` when the
 * refusal names neither (the 3-open-hold cap, or a body without a detail).
 */
export interface AiChatError {
  code: string;
  scope: AiScopeKind | null;
  window: AiWindowKind | null;
}

const AI_SCOPES: ReadonlySet<string> = new Set(['member', 'pool']);
const AI_WINDOWS: ReadonlySet<string> = new Set(['session', 'week', 'month']);

function isScopeKind(value: unknown): value is AiScopeKind {
  return typeof value === 'string' && AI_SCOPES.has(value);
}

function isWindowKind(value: unknown): value is AiWindowKind {
  return typeof value === 'string' && AI_WINDOWS.has(value);
}

/**
 * `DefaultChatTransport` turns a non-2xx reply into `new Error(await response.text())`,
 * so the raw API body — `{"success":false,"error":"USAGE_LIMIT_EXCEEDED","detail":{"scope":"member","window":"session"}}`
 * — ends up in `error.message`. This maps that transport error back to the app
 * error code and its refusal detail so the chat can show a specific message.
 *
 * An unknown `scope` or `window` is dropped, never rendered: the copy is chosen
 * from a closed set, so a malformed body falls back to the generic sentence.
 * Returns `null` for plain-text/network errors and a JSON body without a string
 * `error`, which render the generic chat error.
 */
export function parseAiChatError(error: Error | undefined): AiChatError | null {
  if (!error) return null;

  try {
    const body: unknown = JSON.parse(error.message);
    if (!isRecord(body) || typeof body.error !== 'string') return null;

    const detail = body.detail;
    return {
      code: body.error,
      scope: isRecord(detail) && isScopeKind(detail.scope) ? detail.scope : null,
      window: isRecord(detail) && isWindowKind(detail.window) ? detail.window : null,
    };
  } catch {
    return null;
  }
}
