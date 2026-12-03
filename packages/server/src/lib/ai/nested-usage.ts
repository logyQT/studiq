import {
  NESTED_OUTPUT_CEILING,
  nestedOutputCap,
  remainingHold,
} from '@studiq/server/ai/token-budget';
import { conversationStorage, type RequestBudget } from '@studiq/server/lib/conversation-context';

/** The token counts a nested `generateText` call reports; either may be missing. */
export interface NestedUsage {
  inputTokens?: number | undefined;
  outputTokens?: number | undefined;
}

/**
 * One admitted nested call. It holds budget until its usage is reported, and it
 * keeps the object it charged: a lost async context must not lose the total.
 */
export interface NestedGrant {
  readonly maxOutputTokens: number;
  /** prompt estimate + output cap: the hold this call takes until it reports. */
  readonly committed: number;
  readonly promptTokens: number;
  readonly budget: RequestBudget | null;
}

function reported(usage: NestedUsage | undefined): boolean {
  return usage?.inputTokens !== undefined || usage?.outputTokens !== undefined;
}

/**
 * Take hold for one nested call, or `null` when the request cannot pay for it.
 * The read and the increment are one synchronous step, so calls in one step see
 * each other's holds in the order they start.
 */
export function admitNestedCall(promptTokens: number): NestedGrant | null {
  const budget = conversationStorage.getStore()?.budget ?? null;
  const ceiling = {
    maxOutputTokens: NESTED_OUTPUT_CEILING,
    committed: 0,
    promptTokens,
    budget,
  };
  if (!budget) return ceiling;
  if (budget.reserved === null) return ceiling;
  const nested = budget.nested.input + budget.nested.output;
  const remaining = remainingHold(
    budget.reserved,
    budget.spent,
    budget.stepPrompt,
    nested,
    budget.committed,
  );
  const maxOutputTokens = nestedOutputCap(remaining, promptTokens);
  if (maxOutputTokens === null) return null;
  const committed = promptTokens + maxOutputTokens;
  budget.committed += committed;
  return { maxOutputTokens, committed, promptTokens, budget };
}

/**
 * Release the grant and add the call's real usage to the request budget. A call
 * that threw reports nothing and costs nothing; a successful call that reports
 * no usage is charged the grant, mirroring the route's fail-closed rule.
 */
export function settleNestedCall(
  grant: NestedGrant,
  usage: NestedUsage | undefined,
): { input: number; output: number } {
  const tokens = reported(usage)
    ? { input: usage?.inputTokens ?? 0, output: usage?.outputTokens ?? 0 }
    : usage === undefined
      ? { input: 0, output: 0 }
      : { input: grant.promptTokens, output: grant.maxOutputTokens };
  const budget = grant.budget;
  if (budget) {
    budget.committed = Math.max(budget.committed - grant.committed, 0);
    budget.nested.input += tokens.input;
    budget.nested.output += tokens.output;
  }
  return tokens;
}
