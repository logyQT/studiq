import { describe, expect, it, vi } from 'vitest';
import { clearRatingsUnsaved, warnRatingsUnsaved } from '@/lib/practice-save-warning';

const toast = vi.hoisted(() => ({ error: vi.fn(), dismiss: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

describe('the unsaved ratings warning (#1910)', () => {
  it('stays until it is dismissed, can be closed, and is dismissed by the same id', () => {
    warnRatingsUnsaved('not saved');
    clearRatingsUnsaved();

    expect(toast.error).toHaveBeenCalledWith('not saved', {
      id: 'practice-save-failed',
      duration: Number.POSITIVE_INFINITY,
      closeButton: true,
    });
    expect(toast.dismiss).toHaveBeenCalledWith('practice-save-failed');
  });
});
