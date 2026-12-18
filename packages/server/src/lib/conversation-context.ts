import { AsyncLocalStorage } from 'node:async_hooks';
import type { RequestContext } from '@studiq/authz';

/**
 * Per-request context available to agent tools via AsyncLocalStorage — set
 * once in the route handler, read anywhere down the tool-call stack without
 * threading it through every function signature. requestContext carries the
 * same org/permission-scope data withAuth() builds for regular routes, so a
 * future tool that needs to touch the database has authorization context to
 * scope its queries by, instead of having to invent its own.
 */
/** The request's hold and the spend tools add to it. One object per stream. */
export interface RequestBudget {
  /** The hold; `null` when neither bound exists, so no hold caps the request. */
  reserved: number | null;
  /** The estimate of the running step's prompt, set in `prepareStep` before that step. */
  stepPrompt: number;
  /** Usage of the finished steps, added in `onStepFinish`. A tool has no `steps` array. */
  spent: number;
  /** Nested calls the tools made; the settle charges these with the outer usage. */
  nested: { input: number; output: number };
  /** Nested calls admitted whose usage is not reported yet: their prompt estimate plus cap. */
  committed: number;
}

export const BYOK_REASONING_EFFORTS = ['low', 'medium', 'high'] as const;
export type ByokReasoningEffort = (typeof BYOK_REASONING_EFFORTS)[number];

/**
 * A caller-supplied provider credential for this request only (staging BYOK).
 * The key, endpoint, model and effort are never persisted and never logged;
 * `resolveChatModel()` reads them here and the route reads the effort for its
 * provider options.
 */
export interface ByokCredential {
  apiKey: string;
  /** OpenAI-compatible endpoint; the deployment default when absent. */
  baseUrl?: string;
  /** Model identifier; the deployment default when absent. */
  model?: string;
  /** Reasoning effort; the provider default when absent. */
  reasoningEffort?: ByokReasoningEffort;
}

export const conversationStorage = new AsyncLocalStorage<{
  conversationId: string;
  requestContext: RequestContext;
  /** Present inside the chat route. Tools read it; nothing else does. */
  budget?: RequestBudget;
  /** Present inside a staging BYOK chat request. */
  byok?: ByokCredential;
}>();
