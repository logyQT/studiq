import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * #1327: the topics screen takes a `?topic=` id, so it encodes it in the card query and
 * opens the detail dialog only once the topic itself exists. The unit environment has no
 * DOM, so this pins the two screen bindings directly.
 */
const SCREEN = path.join(
  process.cwd(),
  'apps/web/src/components/flashcards/screens/topic-management-screen.tsx',
);

describe('topic view screen bindings (#1327)', () => {
  it('encodes the topic id in the card query', () => {
    const screen = readFileSync(SCREEN, 'utf8');

    expect(screen).toContain("topicIds=${encodeURIComponent(viewTopicId ?? '')}");
  });

  it('opens the dialog only when the topic is present', () => {
    const screen = readFileSync(SCREEN, 'utf8');

    expect(screen).toContain('open={!!viewTopic}');
  });
});
