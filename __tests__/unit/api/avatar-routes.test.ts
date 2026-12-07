import { describe, expect, it } from 'vitest';

import { GET as getUserAvatar } from '@/app/(backend)/api/v1/avatar/user/[seed]/route';
import { GET as getOrgAvatar } from '@/app/(backend)/api/v1/avatar/org/[seed]/route';

/**
 * Pins the rendered picture, not just the status code: a DiceBear upgrade that
 * loads its style definition from the wrong shape (or stops applying the seed)
 * still answers 200 with an `<svg>`, so the assertions below read the drawing
 * itself. `initials` draws the seed's letters; `shape-grid` draws no text.
 */
async function render(
  handler: (request: Request, context: { params: Promise<{ seed: string }> }) => Promise<Response>,
  seed: string,
) {
  const response = await handler(new Request('http://localhost/api/v1/avatar'), {
    params: Promise.resolve({ seed }),
  });
  return { response, body: await response.text() };
}

function assertSvgEnvelope(response: Response, body: string) {
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toBe('image/svg+xml');
  expect(response.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
  expect(body.startsWith('<svg')).toBe(true);
  expect(body).toContain('viewBox="0 0 100 100"');
  expect(body).toContain('width="128"');
  expect(body).toContain('height="128"');
  // `borderRadius: 6` lands on the clip path rectangle. Without it the avatar
  // is square-cornered and clashes with the rounded UI it sits in.
  expect(body).toContain('rx="6"');
}

describe('GET /api/v1/avatar/user/[seed]', () => {
  it('returns an SVG avatar with the shared cache headers', async () => {
    const { response, body } = await render(getUserAvatar, 'Alice');

    assertSvgEnvelope(response, body);
  });

  it('renders the initials of its seed', async () => {
    const alice = await render(getUserAvatar, 'Alice');
    const john = await render(getUserAvatar, 'John Doe');

    expect(alice.body).toContain('>AL<');
    expect(john.body).toContain('>JD<');
  });

  it('draws a different picture for a different seed', async () => {
    const alice = await render(getUserAvatar, 'Alice');
    const john = await render(getUserAvatar, 'John Doe');

    expect(alice.body).not.toBe(john.body);
  });

  it('draws the same picture for the same seed', async () => {
    const first = await render(getUserAvatar, 'Alice');
    const second = await render(getUserAvatar, 'Alice');

    expect(second.body).toBe(first.body);
  });
});

describe('GET /api/v1/avatar/org/[seed]', () => {
  it('returns an SVG avatar with the shared cache headers', async () => {
    const { response, body } = await render(getOrgAvatar, 'acme-corp');

    assertSvgEnvelope(response, body);
  });

  it('renders the shape-grid style, not the initials one', async () => {
    const { body } = await render(getOrgAvatar, 'Alice');

    // Shape-grid draws seeded shapes from its definition; initials draws the
    // seed's letters. Neither should leak into the other route.
    expect(body).toContain('href="#shape-');
    expect(body).not.toContain('>AL<');
  });

  it('draws a different picture for a different seed', async () => {
    const first = await render(getOrgAvatar, 'acme-corp');
    const second = await render(getOrgAvatar, '123e4567-e89b-12d3-a456-426614174000');

    expect(first.body).not.toBe(second.body);
  });

  it('draws the same picture for the same seed', async () => {
    const first = await render(getOrgAvatar, 'acme-corp');
    const second = await render(getOrgAvatar, 'acme-corp');

    expect(second.body).toBe(first.body);
  });
});

describe('the avatar routes', () => {
  it('use different styles for the same seed', async () => {
    const user = await render(getUserAvatar, 'Alice');
    const org = await render(getOrgAvatar, 'Alice');

    expect(user.body).not.toBe(org.body);
  });
});
