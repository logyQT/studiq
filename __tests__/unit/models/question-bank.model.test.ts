import { ValidationErrorCode } from '@studiq/server/lib/validation-errors';
import {
  CreateQuestionBankSchema,
  QUESTION_BANK_NAME_MAX_LENGTH,
  UpdateQuestionBankSchema,
} from '@studiq/server/models/question-bank.model';
import { describe, expect, it } from 'vitest';

const schemas = [
  ['CreateQuestionBankSchema', CreateQuestionBankSchema],
  ['UpdateQuestionBankSchema', UpdateQuestionBankSchema],
] as const;

describe.each(schemas)('%s name', (_label, schema) => {
  it('accepts a one-character name', () => {
    expect(schema.safeParse({ name: 'A' }).success).toBe(true);
  });

  it('accepts the maximum length name', () => {
    const name = 'a'.repeat(QUESTION_BANK_NAME_MAX_LENGTH);
    expect(schema.safeParse({ name }).success).toBe(true);
  });

  it('rejects a name one character over the limit', () => {
    const result = schema.safeParse({ name: 'a'.repeat(QUESTION_BANK_NAME_MAX_LENGTH + 1) });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.message).toBe(ValidationErrorCode.TOO_LONG);
    }
  });

  it('rejects an empty name', () => {
    const result = schema.safeParse({ name: '' });

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.message).toBe(ValidationErrorCode.REQUIRED);
    }
  });
});
