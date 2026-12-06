import { applyAccessFilter } from '@studiq/server/lib/query-list';
import { describe, expect, it, vi } from 'vitest';

type ChainMock = ReturnType<typeof vi.fn>;

function builder() {
  const query = {
    or: vi.fn(),
    eq: vi.fn(),
    is: vi.fn(),
    neq: vi.fn(),
    not: vi.fn(),
    in: vi.fn(),
    ilike: vi.fn(),
  };
  for (const method of Object.values(query) as ChainMock[]) method.mockReturnValue(query);
  return query;
}

describe('applyAccessFilter NULL-org conjunct', () => {
  it('applies the NULL-org conjunct to a read query', () => {
    const query = builder();

    const filtered = applyAccessFilter(query, {
      created_by: 'user-1',
      organization_id_null: true,
    });

    expect(filtered).toBe(query);
    expect(query.is).toHaveBeenCalledWith('organization_id', null);
  });

  it('does not add the conjunct to an org- or owner-only filter', () => {
    const query = builder();

    applyAccessFilter(query, { created_by: 'user-1', organization_id: 'org-1' });

    expect(query.is).not.toHaveBeenCalled();
  });
});
