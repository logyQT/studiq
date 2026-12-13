import { describe, expect, it, vi } from 'vitest';
import { HttpSpanNameProcessor } from '@/lib/http-span-name-processor';
import { normalizeHttpSpanName } from '@/lib/span-names';

describe('normalizeHttpSpanName', () => {
  it('reduces a Supabase REST select with a UUID and timestamp filter to the table route', () => {
    expect(
      normalizeHttpSpanName(
        'fetch GET https://abcdefghijklmnop.supabase.co/rest/v1/quiz_attempts?select=id%2Cscore&user_id=eq.3f1b2c9d-7a41-4e2f-9c8d-1a2b3c4d5e6f&created_at=gte.2026-12-13T10%3A00%3A00Z',
      ),
    ).toBe('GET /rest/v1/quiz_attempts');
  });

  it('keeps the RPC function name', () => {
    expect(
      normalizeHttpSpanName(
        'fetch POST https://abcdefghijklmnop.supabase.co/rest/v1/rpc/get_student_insights',
      ),
    ).toBe('POST /rest/v1/rpc/get_student_insights');
  });

  it('reduces an auth call to its first segment', () => {
    expect(
      normalizeHttpSpanName('fetch GET https://abcdefghijklmnop.supabase.co/auth/v1/user'),
    ).toBe('GET /auth/v1/user');
  });

  it('reduces a storage object path to the object route', () => {
    expect(
      normalizeHttpSpanName(
        'fetch POST https://abcdefghijklmnop.supabase.co/storage/v1/object/sign/avatars/9c1d/photo.png?token=abc',
      ),
    ).toBe('POST /storage/v1/object');
  });

  it('leaves a non-Supabase host untouched, query string included', () => {
    expect(
      normalizeHttpSpanName(
        'http POST https://api.stripe.com/v1/checkout/sessions?expand[]=line_items',
      ),
    ).toBe('http POST https://api.stripe.com/v1/checkout/sessions?expand[]=line_items');
  });

  it('leaves a name that is not an instrumented request untouched', () => {
    expect(normalizeHttpSpanName('GET /api/v1/questions')).toBe('GET /api/v1/questions');
    expect(normalizeHttpSpanName('prisma:query')).toBe('prisma:query');
  });

  it('leaves a malformed URL untouched instead of throwing', () => {
    expect(normalizeHttpSpanName('fetch GET https://%zz.supabase.co/rest/v1/quiz_attempts')).toBe(
      'fetch GET https://%zz.supabase.co/rest/v1/quiz_attempts',
    );
  });

  it('keeps the first three path segments of an unrecognised Supabase route', () => {
    expect(
      normalizeHttpSpanName(
        'fetch GET https://abcdefghijklmnop.supabase.co/functions/v1/send_mail/retry?attempt=3',
      ),
    ).toBe('GET /functions/v1/send_mail');
  });

  it('still names a route when the Supabase URL has no path', () => {
    expect(normalizeHttpSpanName('fetch GET https://abcdefghijklmnop.supabase.co')).toBe('GET /');
  });

  it('keeps the service root when the route has no table', () => {
    expect(normalizeHttpSpanName('fetch GET https://abcdefghijklmnop.supabase.co/rest/v1')).toBe(
      'GET /rest/v1',
    );
  });

  it('keeps the RPC root when the function name is missing', () => {
    expect(
      normalizeHttpSpanName('fetch GET https://abcdefghijklmnop.supabase.co/rest/v1/rpc'),
    ).toBe('GET /rest/v1/rpc');
  });

  it('keeps the auth root when the endpoint name is missing', () => {
    expect(normalizeHttpSpanName('fetch GET https://abcdefghijklmnop.supabase.co/auth/v1')).toBe(
      'GET /auth/v1',
    );
  });

  it('reduces a storage bucket path to its service route', () => {
    expect(
      normalizeHttpSpanName(
        'fetch GET https://abcdefghijklmnop.supabase.co/storage/v1/bucket/avatars/file.png',
      ),
    ).toBe('GET /storage/v1/bucket');
    expect(
      normalizeHttpSpanName(
        'fetch GET https://abcdefghijklmnop.supabase.co/storage/v1/render/image/public/avatars/a.png',
      ),
    ).toBe('GET /storage/v1/render');
    // No fourth segment: the service route alone.
    expect(
      normalizeHttpSpanName('fetch GET https://abcdefghijklmnop.supabase.co/storage/v1/bucket'),
    ).toBe('GET /storage/v1/bucket');
  });

  it('leaves a lookalike host untouched', () => {
    const name = 'fetch GET https://abcdefghijklmnop.supabase.co.evil.test/rest/v1/t?id=1';

    expect(normalizeHttpSpanName(name)).toBe(name);
  });
});

function fakeSpan(name: string) {
  return { name, updateName: vi.fn() };
}

describe('HttpSpanNameProcessor', () => {
  it('renames a Supabase fetch span to its route', () => {
    const span = fakeSpan(
      'fetch GET https://abcdefghijklmnop.supabase.co/auth/v1/user?redirect_to=%2Fapp',
    );

    new HttpSpanNameProcessor().onStart(span);

    expect(span.updateName).toHaveBeenCalledWith('GET /auth/v1/user');
  });

  it('does not rename a span whose name already is a route', () => {
    const span = fakeSpan('GET /api/v1/questions');

    new HttpSpanNameProcessor().onStart(span);

    expect(span.updateName).not.toHaveBeenCalled();
  });

  it('completes the processor lifecycle with resolved promises', async () => {
    const processor = new HttpSpanNameProcessor();

    await expect(processor.forceFlush()).resolves.toBeUndefined();
    await expect(processor.shutdown()).resolves.toBeUndefined();
  });
});
