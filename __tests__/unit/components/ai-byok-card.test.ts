import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { StoredAiKey } from '@/lib/ai-byok';
import en from '@/i18n/messages/en.json';

let capability: { enabled: boolean } | undefined;
let stored: StoredAiKey | null = null;

vi.mock('@/hooks/use-ai-access', () => ({
  useAiByokCapability: () => ({ data: capability }),
  useStoredAiKey: () => stored,
}));

vi.mock('@/components/providers/AuthProvider', () => ({
  useAuth: () => ({ user: { id: 'u1' } }),
}));

import { AiByokCard } from '@/components/account/ai-byok-card';

function render(): string {
  return renderToStaticMarkup(
    createElement(
      NextIntlClientProvider,
      { locale: 'en', messages: en, timeZone: 'UTC' },
      createElement(AiByokCard),
    ),
  );
}

describe('AiByokCard', () => {
  beforeEach(() => {
    capability = { enabled: false };
    stored = null;
  });

  it('renders nothing when the capability is disabled', () => {
    expect(render()).toBe('');
  });

  it('renders nothing while the capability is unknown', () => {
    capability = undefined;
    expect(render()).toBe('');
  });

  it('renders the save fields and the staging badge when enabled', () => {
    capability = { enabled: true };
    const html = render();

    expect(html).toContain('Own AI model key');
    expect(html).toContain('Staging');
    expect(html).toContain('Paste the API key');
    expect(html).toContain('Endpoint URL (optional)');
    expect(html).toContain('Model (optional)');
    expect(html).toContain('Reasoning effort');
    expect(html).toContain('Provider default');
    expect(html).toContain('https://api.openai.com/v1');
  });

  it('shows Replace and Remove after a save and never the stored key', () => {
    capability = { enabled: true };
    stored = {
      apiKey: 'sk-super-secret',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      reasoningEffort: 'high',
      savedAt: '2026-12-01T10:00:00.000Z',
    };
    const html = render();

    expect(html).toContain('Replace');
    expect(html).toContain('Remove');
    expect(html).toContain('Leave blank to keep the saved key');
    expect(html).toContain('stored on this device only');
    expect(html).not.toContain('sk-super-secret');
  });
});
