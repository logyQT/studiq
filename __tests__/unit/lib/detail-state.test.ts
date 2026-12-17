import { ApiError } from '@/lib/api';
import { detailState } from '@/lib/detail-state';
import { describe, expect, it } from 'vitest';

// #1128 — the bank detail screen rendered the authoring empty state for a bank the API rejected
// with 404 (unknown id or another organisation's bank). The query error was never handled, so the
// page looked like an empty bank the educator could fill. Only a 404 is "not found"; a rejected
// request (403/5xx) must stay an error with a retry instead of claiming the bank does not exist.

describe('detailState', () => {
  it('is loading, not not-found, before the first response', () => {
    expect(
      detailState({
        isLoading: true,
        isPending: true,
        isError: false,
        error: null,
        hasData: false,
      }),
    ).toBe('loading');
  });

  it('is not-found for a 404', () => {
    expect(
      detailState({
        isLoading: false,
        isPending: false,
        isError: true,
        error: new ApiError('NOT_FOUND', 404),
        hasData: false,
      }),
    ).toBe('not-found');
  });

  it('stays an error for a 403 instead of claiming the bank does not exist', () => {
    expect(
      detailState({
        isLoading: false,
        isPending: false,
        isError: true,
        error: new ApiError('FORBIDDEN', 403),
        hasData: false,
      }),
    ).toBe('error');
  });

  it('stays an error for a 500', () => {
    expect(
      detailState({
        isLoading: false,
        isPending: false,
        isError: true,
        error: new ApiError('INTERNAL_SERVER', 500),
        hasData: false,
      }),
    ).toBe('error');
  });

  it('stays an error when the request never reached the server', () => {
    expect(
      detailState({
        isLoading: false,
        isPending: false,
        isError: true,
        error: new ApiError('NETWORK_ERROR', 0),
        hasData: false,
      }),
    ).toBe('error');
  });

  it('is ready once the bank arrives', () => {
    expect(
      detailState({
        isLoading: false,
        isPending: false,
        isError: false,
        error: null,
        hasData: true,
      }),
    ).toBe('ready');
  });

  it('keeps the bank on screen when a refetch fails', () => {
    expect(
      detailState({
        isLoading: false,
        isPending: false,
        isError: true,
        error: new ApiError('INTERNAL_SERVER', 500),
        hasData: true,
      }),
    ).toBe('ready');
  });

  // #1948: the quiz page shows a quiz the caller may not open like a missing one.
  it('is not-found for a 403 when the screen counts it as missing', () => {
    const query = {
      isLoading: false,
      isPending: false,
      isError: true,
      error: new ApiError('FORBIDDEN', 403),
      hasData: false,
    };
    expect(detailState(query, [403, 404])).toBe('not-found');
  });

  it('is not-found when the request settled with no item and no error', () => {
    expect(
      detailState({
        isLoading: false,
        isPending: false,
        isError: false,
        error: null,
        hasData: false,
      }),
    ).toBe('not-found');
  });

  // #1965: an offline query pauses with status pending, so isLoading and isError are both false.
  it('stays an error when the query is paused while offline', () => {
    expect(
      detailState({
        isLoading: false,
        isPending: true,
        isError: false,
        error: null,
        hasData: false,
      }),
    ).toBe('error');
  });
});
