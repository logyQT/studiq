import { ValidationErrorCode } from '@studiq/server/lib/validation-errors';
import { registry, z } from '@studiq/server/lib/zod';

export const UserStudySettingsSchema = registry.register(
  'UserStudySettings',
  z.object({
    userId: z.string().uuid({ error: ValidationErrorCode.UUID_INVALID }),
    learningSteps: z.array(
      z.number().int().positive({ error: ValidationErrorCode.POSITIVE_NUMBER }),
    ),
    newCardsPerDay: z.number().int().nonnegative({ error: ValidationErrorCode.TOO_SMALL }),
    leechThreshold: z.number().int().positive({ error: ValidationErrorCode.POSITIVE_NUMBER }),
    newCardsIntroduced: z.number().int().nonnegative({ error: ValidationErrorCode.TOO_SMALL }),
    dailyResetDate: z.string({ error: ValidationErrorCode.REQUIRED }),
    dailyReviewGoal: z
      .number()
      .int()
      .nonnegative({ error: ValidationErrorCode.TOO_SMALL })
      .optional()
      .default(0),
  }),
);

/** Most reviews a day the goal may ask for; 0 turns the goal off. */
export const MAX_DAILY_REVIEW_GOAL = 1000;

/** Most new cards a day a student may ask for; 0 pauses new cards (#1352). */
export const MAX_NEW_CARDS_PER_DAY = 500;

/** A whole number from 0 to `max`: the shape of every setting a student may change. */
const boundedCount = (max: number) =>
  z
    .number({ error: ValidationErrorCode.NUMBER })
    .int({ error: ValidationErrorCode.INTEGER })
    .min(0, { error: ValidationErrorCode.TOO_SMALL })
    .max(max, { error: ValidationErrorCode.TOO_BIG });

/**
 * Body of `PUT /api/v1/flashcards/practice/settings`: what a student may change themselves.
 * Each field is optional, so a body with one field leaves the other as it is; a body with none
 * is refused.
 */
export const UpdateStudySettingsSchema = registry.register(
  'UpdateStudySettings',
  z
    .object({
      dailyReviewGoal: boundedCount(MAX_DAILY_REVIEW_GOAL).optional(),
      newCardsPerDay: boundedCount(MAX_NEW_CARDS_PER_DAY).optional(),
      /** Next intervals under the rating buttons (#1336). */
      showRatingHints: z.boolean({ error: ValidationErrorCode.BOOL }).optional(),
    })
    .refine(
      (body) =>
        body.dailyReviewGoal !== undefined ||
        body.newCardsPerDay !== undefined ||
        body.showRatingHints !== undefined,
      { error: ValidationErrorCode.REQUIRED },
    ),
);

export type UserStudySettings = z.infer<typeof UserStudySettingsSchema>;
export type UpdateStudySettingsInput = z.infer<typeof UpdateStudySettingsSchema>;
