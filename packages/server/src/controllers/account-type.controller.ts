import {
  type ControllerResponse,
  controllerResponse,
} from '@studiq/server/lib/controller-response';
import { wrapService } from '@studiq/server/lib/observability';
import { isFailure } from '@studiq/server/lib/service-result';
import { SetAccountTypeSchema } from '@studiq/server/models/account-type.model';
import {
  type AccountTypeService,
  accountTypeService,
} from '@studiq/server/services/account-type.service';

/**
 * `POST /api/v1/setup/account-type` — the session-only write of the first
 * persona (ADR-0016 §4.3). It validates the body, lets the RPC move the three
 * values together, then refreshes the session so the next request carries the
 * new claim. A refresh failure answers `503` after the write, which is safe to
 * retry: `complete` with the same value is idempotent.
 *
 * The caller's id is never an argument: `set_account_type_self` binds it to
 * `auth.uid()` inside the database, so there is nothing here to point at
 * another account.
 */
export class AccountTypeController {
  constructor(private service: AccountTypeService) {}

  async setAccountType(body: unknown): Promise<ControllerResponse> {
    const parsed = SetAccountTypeSchema.safeParse(body);

    if (!parsed.success) {
      return controllerResponse.error('UNPROCESSABLE_ENTITY', parsed.error.issues);
    }

    const result = await this.service.setAccountType(parsed.data);

    if (isFailure(result)) {
      return controllerResponse.error(result.error);
    }

    const refreshed = await this.service.refreshSession();

    if (isFailure(refreshed)) {
      return controllerResponse.error(refreshed.error);
    }

    return controllerResponse.success(result.data);
  }
}

export const accountTypeController = wrapService(
  new AccountTypeController(accountTypeService),
  'account-type.controller',
);
