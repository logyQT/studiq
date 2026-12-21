import type { RequestContext } from '@studiq/authz';
import {
  type ControllerResponse,
  controllerResponse,
} from '@studiq/server/lib/controller-response';
import { wrapService } from '@studiq/server/lib/observability';
import { isFailure } from '@studiq/server/lib/service-result';
import {
  BatchPracticeSchema,
  CompleteSessionSchema,
  LogPracticeSchema,
  PracticePrepareQuerySchema,
  ResetProgressSchema,
} from '@studiq/server/models/flashcard-practice.model';
import { UpdateStudySettingsSchema } from '@studiq/server/models/study-settings.model';
import {
  type FlashcardPracticeService,
  flashcardPracticeService,
} from '@studiq/server/services/flashcard-practice.service';

export class FlashcardPracticeController {
  constructor(private service: FlashcardPracticeService) {}

  async log(flashcardId: string, body: unknown, ctx: RequestContext): Promise<ControllerResponse> {
    const parsed = LogPracticeSchema.safeParse(body);

    if (!parsed.success) {
      return controllerResponse.error('UNPROCESSABLE_ENTITY', parsed.error.issues);
    }

    const result = await this.service.log(
      flashcardId,
      parsed.data.wasCorrect,
      ctx,
      parsed.data.responseTimeMs,
      parsed.data.confidenceLevel,
      parsed.data.sessionId,
      parsed.data.mode,
    );

    if (isFailure(result)) {
      return controllerResponse.error(result.error);
    }

    return controllerResponse.created(result.data);
  }

  async batch(body: unknown, ctx: RequestContext): Promise<ControllerResponse> {
    const parsed = BatchPracticeSchema.safeParse(body);

    if (!parsed.success) {
      return controllerResponse.error('UNPROCESSABLE_ENTITY', parsed.error.issues);
    }

    const result = await this.service.batch(parsed.data, ctx);

    if (isFailure(result)) {
      return controllerResponse.error(result.error);
    }

    return controllerResponse.success(result.data);
  }

  async getDueCards(
    ctx: RequestContext,
    filters: { topicIds?: string[]; deckIds?: string[] },
    limit: number = 20,
    newOnly: boolean = false,
  ): Promise<ControllerResponse> {
    const result = await this.service.getDueCards(ctx, filters, limit, newOnly);

    if (isFailure(result)) {
      return controllerResponse.error(result.error);
    }

    return controllerResponse.success(result.data);
  }

  async getDueBreakdown(ctx: RequestContext): Promise<ControllerResponse> {
    const result = await this.service.getDueBreakdown(ctx);

    if (isFailure(result)) {
      return controllerResponse.error(result.error);
    }

    return controllerResponse.success(result.data);
  }

  async getDueCount(
    ctx: RequestContext,
    filters: { topicIds?: string[]; deckIds?: string[] },
  ): Promise<ControllerResponse> {
    const result = await this.service.getDueCount(ctx, filters);

    if (isFailure(result)) {
      return controllerResponse.error(result.error);
    }

    return controllerResponse.success(result.data);
  }

  async getStatsForFlashcard(
    flashcardId: string,
    ctx: RequestContext,
  ): Promise<ControllerResponse> {
    const result = await this.service.getStatsForFlashcard(flashcardId, ctx);

    if (isFailure(result)) {
      return controllerResponse.error(result.error);
    }

    return controllerResponse.success(result.data);
  }

  async getStatsAll(ctx: RequestContext): Promise<ControllerResponse> {
    const result = await this.service.getStatsAll(ctx);

    if (isFailure(result)) {
      return controllerResponse.error(result.error);
    }

    return controllerResponse.success(result.data);
  }

  async getStateBreakdown(ctx: RequestContext): Promise<ControllerResponse> {
    const result = await this.service.getStateBreakdown(ctx);

    if (isFailure(result)) {
      return controllerResponse.error(result.error);
    }

    return controllerResponse.success(result.data);
  }

  async getAllCardStats(
    ctx: RequestContext,
    filters?: {
      deckIds?: string[];
      topicIds?: string[];
      state?: string;
      sortBy?: string;
      order?: string;
      limit?: number;
      cursor?: string;
    },
  ): Promise<ControllerResponse> {
    const result = await this.service.getAllCardStats(ctx, filters);

    if (isFailure(result)) {
      return controllerResponse.error(result.error);
    }

    return controllerResponse.success(result.data);
  }

  async getSettings(ctx: RequestContext): Promise<ControllerResponse> {
    const result = await this.service.getSettings(ctx);

    if (isFailure(result)) {
      return controllerResponse.error(result.error);
    }

    return controllerResponse.success(result.data);
  }

  async updateSettings(body: unknown, ctx: RequestContext): Promise<ControllerResponse> {
    const parsed = UpdateStudySettingsSchema.safeParse(body);

    if (!parsed.success) {
      return controllerResponse.error('UNPROCESSABLE_ENTITY', parsed.error.issues);
    }

    const result = await this.service.updateSettings(ctx, parsed.data);

    if (isFailure(result)) {
      return controllerResponse.error(result.error);
    }

    return controllerResponse.success(result.data);
  }

  async resetProgress(body: unknown, ctx: RequestContext): Promise<ControllerResponse> {
    const parsed = ResetProgressSchema.safeParse(body);

    if (!parsed.success) {
      return controllerResponse.error('UNPROCESSABLE_ENTITY', parsed.error.issues);
    }

    const result = await this.service.resetProgress(parsed.data.deckId, ctx);

    if (isFailure(result)) {
      return controllerResponse.error(result.error);
    }

    return controllerResponse.success(result.data);
  }

  async prepare(
    ctx: RequestContext,
    filters: { deckIds?: string[]; topicIds?: string[]; cursor?: string; limit?: number },
  ): Promise<ControllerResponse> {
    const parsed = PracticePrepareQuerySchema.safeParse(filters);

    if (!parsed.success) {
      return controllerResponse.error('UNPROCESSABLE_ENTITY', parsed.error.issues);
    }

    const result = await this.service.getCardsForPractice(
      ctx,
      { deckIds: parsed.data.deckIds, topicIds: parsed.data.topicIds },
      { cursor: parsed.data.cursor, limit: parsed.data.limit },
    );

    if (isFailure(result)) {
      return controllerResponse.error(result.error);
    }

    return controllerResponse.success(result.data);
  }

  async completeSession(body: unknown, ctx: RequestContext): Promise<ControllerResponse> {
    const parsed = CompleteSessionSchema.safeParse(body);

    if (!parsed.success) {
      return controllerResponse.error('UNPROCESSABLE_ENTITY', parsed.error.issues);
    }

    const result = await this.service.completeSession(parsed.data, ctx);

    if (isFailure(result)) {
      return controllerResponse.error(result.error);
    }

    return controllerResponse.success(result.data);
  }
}
export const flashcardPracticeController = wrapService(
  new FlashcardPracticeController(flashcardPracticeService),
  'flashcard-practice.controller',
);
