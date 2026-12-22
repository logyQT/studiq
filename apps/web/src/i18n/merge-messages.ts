import { isRecord } from '@/lib/unknown-value';

export type MessageValue = string | { [key: string]: MessageValue };
export type Messages = Record<string, Record<string, MessageValue>>;

/**
 * Copy `Common` under every other namespace so `useTranslations(namespace)`
 * resolves shared keys. The raw message files carry `Common` once; the RSC
 * payload sends the raw files and the client provider calls this once.
 */
export function mergeCommon(raw: Messages): Messages {
  const common = raw.Common ?? {};
  const merged: Messages = {};
  for (const [ns, keys] of Object.entries(raw)) {
    merged[ns] = ns === 'Common' ? keys : { ...common, ...keys };
  }
  return merged;
}

/** A nested message group, e.g. `Shortcuts.nav.*`, or a concrete message. */
function isMessageValue(value: unknown): value is MessageValue {
  return typeof value === 'string' || isNamespace(value);
}

/** `{ key: message | group }` — the shape of one namespace in a `messages/<locale>.json`. */
function isNamespace(value: unknown): value is Record<string, MessageValue> {
  if (!isRecord(value)) return false;
  for (const message of Object.values(value)) {
    if (!isMessageValue(message)) return false;
  }
  return true;
}

/** `{ namespace: { key: message } }` — the shape of a messages file. */
export function isMessages(value: unknown): value is Messages {
  if (!isRecord(value)) return false;
  for (const namespace of Object.values(value)) {
    if (!isNamespace(namespace)) return false;
  }
  return true;
}
