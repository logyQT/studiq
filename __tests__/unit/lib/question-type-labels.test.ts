import { QUESTION_TYPES } from '@studiq/server/lib/question-types';
import { describe, expect, it } from 'vitest';
import { QUESTION_TYPE_LABEL_KEYS, questionTypeLabelKey } from '@/lib/question-type-labels';

describe('question type label keys', () => {
  it('maps every contract type to its translated quiz label', () => {
    for (const type of QUESTION_TYPES) {
      expect(questionTypeLabelKey(type), type).toBe(QUESTION_TYPE_LABEL_KEYS[type]);
      expect(QUESTION_TYPE_LABEL_KEYS[type], type).toBe(`type_${type}`);
    }
  });

  it('returns null for an unknown type so the caller can fall back to the raw value', () => {
    expect(questionTypeLabelKey('matching')).toBeNull();
  });
});
