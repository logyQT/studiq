import type { SessionContext } from '@studiq/authz';
import {
  type ControllerResponse,
  controllerResponse,
} from '@studiq/server/lib/controller-response';
import { wrapService } from '@studiq/server/lib/observability';
import { withSessionRefresh } from '@studiq/server/lib/session-write';
import { isFailure, success } from '@studiq/server/lib/service-result';
import { FinalizeSetupSchema, SetupEventSchema } from '@studiq/server/models/setup.model';
import { type SetupService, setupService } from '@studiq/server/services/setup.service';

/**
 * `POST /api/v1/setup/finalize` and `POST /api/v1/setup/events`.
 *
 * Both take a `SessionContext`, never `RequestContext`: the first call happens
 * before the account has a persona, and the events route serves the type step
 * that mints it. The finalize route performs every write in one request and
 * refreshes the session once at the end; a refresh failure is `503` and the
 * client keeps the entered values, because the stored key makes the retry safe.
 */
export class SetupController {
  constructor(private service: SetupService) {}

  async finalize(ctx: SessionContext, body: unknown): Promise<ControllerResponse> {
    const parsed = FinalizeSetupSchema.safeParse(body);

    if (!parsed.success) {
      return controllerResponse.error('UNPROCESSABLE_ENTITY', parsed.error.issues);
    }

    const result = await this.service.finalize(ctx.userId, parsed.data);

    return withSessionRefresh(result, () => this.service.refreshSession());
  }

  async getState(ctx: SessionContext): Promise<ControllerResponse> {
    const result = await this.service.getState(ctx.userId);

    if (isFailure(result)) {
      return controllerResponse.error(result.error);
    }

    return controllerResponse.success(result.data);
  }

  async recordEvent(ctx: SessionContext, body: unknown): Promise<ControllerResponse> {
    const parsed = SetupEventSchema.safeParse(body);

    if (!parsed.success) {
      return controllerResponse.error('UNPROCESSABLE_ENTITY', parsed.error.issues);
    }

    await this.service.recordEvent(ctx.userId, parsed.data);

    return controllerResponse.success({ recorded: true });
  }

  /**
   * `POST /api/v1/setup/session/refresh` — the shell's repair for a row/claim
   * mismatch (ADR-0016 §4.3). The session-only guard proves the caller; the
   * refresh mints a token that carries the persona the row already holds and
   * writes the new cookie through the request client. Nothing is written to the
   * profile, and a failed refresh is `503` so the client retries or signs out.
   */
  async refreshSession(): Promise<ControllerResponse> {
    return withSessionRefresh(success(null), () => this.service.refreshSession());
  }
}

export const setupController = wrapService(new SetupController(setupService), 'setup.controller');
