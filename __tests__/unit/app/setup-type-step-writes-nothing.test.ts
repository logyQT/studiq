import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Criterion 3 (ADR-0016 §4.6, amended): Next on the type step writes nothing.
 * The component may only set local state; the one write lives behind the confirm
 * in the action form. A second write path added here would spend the packet
 * before the person confirmed it.
 */
function source(relative: string): string {
  return fs.readFileSync(path.join(process.cwd(), relative), 'utf8');
}

describe('the type step writes nothing', () => {
  it('does not import or call an API writer', () => {
    const typeStep = source('apps/web/src/components/setup/setup-type-step.tsx');

    expect(typeStep).not.toMatch(/\bapi(Post|Put|Delete|UploadFile)\b/);
    expect(typeStep).not.toMatch(/\buseApiMutation\b/);
    expect(typeStep).not.toMatch(/\bfetch\(/);
  });
});
