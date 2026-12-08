import { ValidationErrorCode } from '@studiq/server/lib/validation-errors';
import { registry, z } from '@studiq/server/lib/zod';

export const QuestionUsageSchema = registry.register(
  'QuestionUsageRequest',
  z.object({
    ids: z
      .array(z.uuid({ error: ValidationErrorCode.UUID_INVALID }))
      .min(1, { error: ValidationErrorCode.TOO_FEW })
      .max(200, { error: ValidationErrorCode.TOO_LONG }),
  }),
);

export interface QuestionUsage {
  quizzes: Array<{ id: string; name: string }>;
  assignments: Array<{ id: string; title: string; status: 'draft' | 'published' | 'closed' }>;
  /** References the caller may not open: counted, never named. */
  hiddenQuizzes: number;
  hiddenAssignments: number;
}
