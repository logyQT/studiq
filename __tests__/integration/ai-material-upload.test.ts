import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { type BeforeResult, before } from '#test/helpers/test-user';
import { cleanupOrganizationDeep, createServiceClient, mockUser } from '#test/integration/helpers';
import { createNextRequest } from '#test/integration/test-utils';
import { POST as upload } from '@/app/(backend)/api/v1/ai/material/upload/route';

/**
 * The material upload route (#1153) against the real stack: what an attached file becomes, and
 * what is refused and why. The type of a file is decided by its bytes, never by the declared
 * `Content-Type`, which is attacker-controlled.
 */

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const encode = (text: string) => new TextEncoder().encode(text);

const okSchema = z.object({
  success: z.literal(true),
  data: z.object({ name: z.string(), content: z.string(), length: z.number() }),
});
const refusedSchema = z.object({
  success: z.literal(false),
  error: z.string(),
  issues: z
    .object({ properties: z.object({ file: z.object({ errors: z.array(z.string()) }) }).partial() })
    .partial()
    .optional(),
});

let seated!: BeforeResult;
let unseated!: BeforeResult;

/** Posts one multipart request as the given user and returns the status and the parsed body. */
async function send(user: BeforeResult, form: FormData) {
  mockUser(user.user);
  const response = await upload(
    createNextRequest(
      'http://localhost/api/v1/ai/material/upload',
      { method: 'POST', body: form },
      { active_org_id: user.orgId ?? '' },
    ),
  );
  const body: unknown = await response.json();
  return { status: response.status, body };
}

function formWith(bytes: Uint8Array, name: string, type = 'text/plain') {
  const form = new FormData();
  form.set('file', new File([bytes], name, { type }));
  return form;
}

/** The validation codes a refusal names for the `file` field. */
function fileCodes(body: unknown): string[] {
  return refusedSchema.parse(body).issues?.properties?.file?.errors ?? [];
}

describe('POST /api/v1/ai/material/upload (#1153)', () => {
  beforeAll(async () => {
    seated = await before({ role: 'educator', org: `ai-material-org-${Date.now()}` });
    unseated = await before({ role: 'educator', org: `ai-material-none-${Date.now()}` });

    // AI is a per-member licence (#1511): the seat assignment is what grants `ai.chat`.
    const service = createServiceClient();
    const orgId = seated.orgId ?? '';
    const { data: pool, error: poolError } = await service
      .from('org_seat_pools')
      .insert({ organization_id: orgId, plan_key: 'ai_lite', total: 1 })
      .select('id')
      .single();
    if (poolError) throw new Error(`[setup] seat pool failed: ${poolError.message}`);
    const { error: seatError } = await service
      .from('org_seat_assignments')
      .insert({ organization_id: orgId, pool_id: pool.id, user_id: seated.user.id });
    if (seatError) throw new Error(`[setup] seat assignment failed: ${seatError.message}`);
  });

  afterAll(async () => {
    for (const user of [seated, unseated]) {
      if (user.orgId) await cleanupOrganizationDeep(user.orgId);
    }
  });

  it('answers the text of a plain text file, and keeps nothing', async () => {
    const { status, body } = await send(
      seated,
      formWith(encode('  Mitosis has four phases.\n'), 'notes.txt'),
    );

    expect(status).toBe(200);
    expect(okSchema.parse(body).data).toEqual({
      name: 'notes.txt',
      content: 'Mitosis has four phases.',
      length: 24,
    });
  });

  it('reads Markdown, and ignores a declared type that says otherwise', async () => {
    const { status, body } = await send(
      seated,
      formWith(encode('# Osmosis\nWater moves.'), 'osmosis.MD', 'image/png'),
    );

    expect(status).toBe(200);
    expect(okSchema.parse(body).data.content).toBe('# Osmosis\nWater moves.');
  });

  it('refuses a file over the cap with 413', async () => {
    const { status } = await send(seated, formWith(new Uint8Array(129 * 1024).fill(97), 'big.txt'));

    expect(status).toBe(413);
  });

  it('refuses an image: its signature is recognised and nothing reads it yet', async () => {
    const { status, body } = await send(seated, formWith(PNG, 'photo.png', 'image/png'));

    expect(status).toBe(422);
    expect(fileCodes(body)).toEqual(['MATERIAL_UNSUPPORTED_TYPE']);
  });

  it('is not fooled by a spoofed name or type: an image named .txt is still an image', async () => {
    const { status, body } = await send(seated, formWith(PNG, 'notes.txt', 'text/plain'));

    expect(status).toBe(422);
    expect(fileCodes(body)).toEqual(['MATERIAL_UNSUPPORTED_TYPE']);
  });

  it('refuses a type the picker does not offer, even when it holds text', async () => {
    const { status, body } = await send(seated, formWith(encode('<html></html>'), 'page.html'));

    expect(status).toBe(422);
    expect(fileCodes(body)).toEqual(['MATERIAL_UNSUPPORTED_TYPE']);
  });

  it.each([
    ['binary data named .txt', Uint8Array.from([0x41, 0x00, 0x42, 0x01]), 'MATERIAL_NOT_TEXT'],
    ['bytes that are not UTF-8', Uint8Array.from([0xc3, 0x28, 0xa0, 0xa1]), 'MATERIAL_NOT_TEXT'],
    ['an empty file', new Uint8Array(0), 'MATERIAL_EMPTY'],
    ['a file of white space', encode('  \n\t '), 'MATERIAL_EMPTY'],
  ])('refuses %s with 422', async (_label, bytes, code) => {
    const { status, body } = await send(seated, formWith(bytes, 'notes.txt'));

    expect(status).toBe(422);
    expect(fileCodes(body)).toEqual([code]);
  });

  it('answers 400 when there is no file in the form', async () => {
    const { status } = await send(seated, new FormData());

    expect(status).toBe(400);
  });

  it('is closed to a caller without the AI entitlement', async () => {
    const { status } = await send(unseated, formWith(encode('Mitosis'), 'notes.txt'));

    expect(status).toBe(403);
  });
});
