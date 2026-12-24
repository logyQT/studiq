/**
 * The move and copy actions of the deck screen (#1991): one write for a double press, and what
 * a refusal means for the chosen target. The hook only holds refs, so a static render gives an
 * instance that can be called.
 */

import type * as React from 'react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useCardTransfer } from '@/hooks/use-card-transfer';
import { ApiError } from '@/lib/api';
import { deckFixture } from '#test/helpers/deck';

const toastError = vi.hoisted(() => vi.fn());

vi.mock('next-intl', () => ({
  useTranslations: () => Object.assign((key: string) => key, { has: () => true }),
}));
vi.mock('sonner', () => ({ toast: { error: toastError } }));

const refetch = vi.fn<Parameters<typeof useCardTransfer>[0]>();
const onGone = vi.fn();
const target = { id: 'd-1', failed: 'copy_failed', onGone };

function transfer(): ReturnType<typeof useCardTransfer> {
  const captured: { value?: ReturnType<typeof useCardTransfer> } = {};
  function Probe(): React.ReactNode {
    captured.value = useCardTransfer(refetch, 'target_gone');
    return null;
  }
  renderToStaticMarkup(createElement(Probe));
  if (!captured.value) throw new Error('the probe did not render');
  return captured.value;
}

function listOf(...ids: string[]) {
  return { isSuccess: true, data: { items: ids.map((id) => deckFixture({ id })) } };
}

beforeEach(() => {
  toastError.mockReset();
  refetch.mockReset();
  onGone.mockReset();
});

describe('useCardTransfer', () => {
  it('runs one action for a second press while the first is out', async () => {
    const { run } = transfer();
    const answer: { give?: () => void } = {};
    // One promise for every call, so a second action fails the count and does not hang.
    const pending = new Promise<void>((resolve) => {
      answer.give = resolve;
    });
    const action = vi.fn(() => pending);

    const first = run(target, action);
    const second = run(target, action);
    answer.give?.();
    await Promise.all([first, second]);

    expect(action).toHaveBeenCalledOnce();
  });

  it.each([403, 404])('drops a target that a %d names and the list lost', async (status) => {
    refetch.mockResolvedValue(listOf('d-2'));

    await transfer().run(target, () => Promise.reject(new ApiError('FORBIDDEN', status)));

    expect(onGone).toHaveBeenCalledOnce();
    expect(toastError).toHaveBeenCalledWith('target_gone');
  });

  it('keeps a target that the list still has, and gives the reason', async () => {
    refetch.mockResolvedValue(listOf('d-1'));

    await transfer().run(target, () => Promise.reject(new ApiError('FORBIDDEN', 403)));

    expect(onGone).not.toHaveBeenCalled();
    expect(toastError).toHaveBeenCalledWith(expect.stringContaining('copy_failed'));
  });
});
