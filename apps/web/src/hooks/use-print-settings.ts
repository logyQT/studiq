'use client';

import { useEffect, useState } from 'react';

export interface PrintSettings {
  showNameField: boolean;
  showClassField: boolean;
  showDateField: boolean;
  showPoints: boolean;
  includeAnswerKey: boolean;
}

interface PrintSettingsStore {
  lastUsed: PrintSettings | null;
  byQuiz: Record<string, PrintSettings>;
}

const STORAGE_KEY = 'quiz-print-settings';

const SETTING_KEYS = [
  'showNameField',
  'showClassField',
  'showDateField',
  'showPoints',
  'includeAnswerKey',
] as const;

const DEFAULT_SETTINGS: PrintSettings = {
  showNameField: true,
  showClassField: true,
  showDateField: true,
  showPoints: true,
  includeAnswerKey: true,
};

const EMPTY_STORE: PrintSettingsStore = { lastUsed: null, byQuiz: {} };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Only a boolean value of a known setting comes from a saved entry. */
function knownSettings(entry: Record<string, unknown>): Partial<PrintSettings> {
  const known: Partial<PrintSettings> = {};
  for (const key of SETTING_KEYS) {
    const value = entry[key];
    if (typeof value === 'boolean') known[key] = value;
  }
  return known;
}

function sanitizeSettings(value: unknown): Partial<PrintSettings> | null {
  if (!isRecord(value)) return null;
  return knownSettings(value);
}

function sanitizeStore(value: unknown): PrintSettingsStore {
  if (!isRecord(value)) return EMPTY_STORE;

  const lastUsed = sanitizeSettings(value.lastUsed);
  const byQuiz: Record<string, PrintSettings> = {};

  if (isRecord(value.byQuiz)) {
    for (const [quizId, entry] of Object.entries(value.byQuiz)) {
      const settings = sanitizeSettings(entry);
      if (settings) byQuiz[quizId] = { ...DEFAULT_SETTINGS, ...settings };
    }
  }

  return {
    lastUsed: lastUsed ? { ...DEFAULT_SETTINGS, ...lastUsed } : null,
    byQuiz,
  };
}

function readStore(): PrintSettingsStore {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) return sanitizeStore(JSON.parse(saved));
  } catch {
    /* unavailable storage or malformed JSON: the defaults apply */
  }
  return EMPTY_STORE;
}

function writeStore(store: PrintSettingsStore): boolean {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
    return true;
  } catch {
    return false;
  }
}

function settingsFor(store: PrintSettingsStore, quizId: string): PrintSettings {
  return store.byQuiz[quizId] ?? store.lastUsed ?? DEFAULT_SETTINGS;
}

/**
 * The device-side print settings of one quiz. A quiz with saved settings keeps its own; a quiz
 * without them starts from the last settings used anywhere. Every change is saved immediately.
 *
 * The first render does not read `localStorage`, because the server has none and React does not
 * patch attributes that differ at hydration (#852). An effect reads it. Until then, `ready` is
 * false and `settings` holds the defaults. The page must not show or save them then.
 */
export function usePrintSettings(quizId: string) {
  const [state, setState] = useState<{ store: PrintSettingsStore | null; saveFailed: boolean }>({
    store: null,
    saveFailed: false,
  });

  useEffect(() => {
    setState({ store: readStore(), saveFailed: false });
  }, []);

  const updateSetting = (key: keyof PrintSettings, value: boolean) => {
    if (!state.store) return;
    const next = { ...settingsFor(state.store, quizId), [key]: value };
    const nextStore = {
      lastUsed: next,
      byQuiz: { ...state.store.byQuiz, [quizId]: next },
    };
    const saved = writeStore(nextStore);
    setState({ store: nextStore, saveFailed: !saved });
  };

  /** False when nothing was saved: the settings are not read yet, or storage refused them. */
  const saveSettings = (): boolean => {
    if (!state.store) return false;
    const current = settingsFor(state.store, quizId);
    const nextStore = {
      lastUsed: current,
      byQuiz: { ...state.store.byQuiz, [quizId]: current },
    };
    const saved = writeStore(nextStore);
    setState({ store: nextStore, saveFailed: !saved });
    return saved;
  };

  return {
    settings: state.store ? settingsFor(state.store, quizId) : DEFAULT_SETTINGS,
    ready: state.store !== null,
    saveFailed: state.saveFailed,
    updateSetting,
    saveSettings,
  };
}
