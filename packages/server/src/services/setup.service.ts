import type { AccountType } from '@studiq/authz';
import { isAccountType } from '@studiq/server/lib/authz';
import { log } from '@studiq/server/lib/log';
import { wrapService } from '@studiq/server/lib/observability';
import { failure, isFailure, type ServiceResult, success } from '@studiq/server/lib/service-result';
import { createServiceClient } from '@studiq/server/lib/supabase/service';
import { toDbFailure } from '@studiq/server/lib/supabase-errors';
import type {
  FinalizeSetupInput,
  FinalizeSetupResult,
  SetupDestination,
  SetupEventInput,
  SetupStateResult,
} from '@studiq/server/models/setup.model';
import {
  type AccountTypeService,
  accountTypeService,
} from '@studiq/server/services/account-type.service';
import {
  type InvitationService,
  invitationService,
} from '@studiq/server/services/invitation.service';
import {
  type OrganizationService,
  organizationService,
} from '@studiq/server/services/organization.service';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database } from '../types/database';

const DESTINATION_BY_PERSONA: Record<AccountType, SetupDestination> = {
  student: '/app',
  educator: '/edu',
  manager: '/manage',
};

const UNIQUE_VIOLATION = '23505';

interface StoredFinalization {
  destination: string;
  organization_id: string | null;
}

function toDestination(value: string): SetupDestination | null {
  return value === '/app' || value === '/edu' || value === '/manage' ? value : null;
}

/**
 * The one writer of a first-run packet (ADR-0016 §4.3, §4.7).
 *
 * Order is persona → action → completion marker: the action needs the claim
 * the persona write mints, and the marker is the last fact. The stored
 * idempotency row is what makes a retry safe — it is written after the action
 * and read before anything is written, so a replay returns the first answer and
 * creates no second space or membership.
 *
 * This is deliberately not one transaction across the three writes. Only the
 * persona write can be left behind by a later failure, and a retry finishes the
 * packet from there (`complete` with the same value is `unchanged`). The PR
 * body says the same thing; do not claim atomicity.
 */
export class SetupService {
  constructor(
    private accountTypes: Pick<
      AccountTypeService,
      'setAccountType' | 'refreshSession'
    > = accountTypeService,
    private organizations: Pick<OrganizationService, 'createAndJoinForUser'> = organizationService,
    private invitations: Pick<InvitationService, 'acceptInvitationForUser'> = invitationService,
    private createAdminClient: () => SupabaseClient<Database> = createServiceClient,
  ) {}

  async finalize(
    userId: string,
    input: FinalizeSetupInput,
  ): Promise<ServiceResult<FinalizeSetupResult>> {
    const admin = this.createAdminClient();

    const stored = await this.readFinalization(admin, userId, input.idempotencyKey);
    if (isFailure(stored)) return stored;

    if (stored.data) {
      // A replay still finishes a marker a previous attempt could not write.
      const marked = await this.markComplete(admin, userId);
      if (isFailure(marked)) return marked;
      return success(stored.data);
    }

    const typed = await this.accountTypes.setAccountType({
      accountType: input.accountType,
      mode: 'complete',
    });
    if (isFailure(typed)) return typed;

    let organizationId: string | null = null;

    if (input.action === 'join') {
      const token = input.join?.token;
      if (!token) return failure('UNPROCESSABLE_ENTITY');

      const accepted = await this.invitations.acceptInvitationForUser(userId, token);
      if (isFailure(accepted)) return accepted;
      organizationId = accepted.data.id;
    } else if (input.action === 'create') {
      const name = input.create?.name;
      if (!name) return failure('UNPROCESSABLE_ENTITY');

      const created = await this.organizations.createAndJoinForUser(userId, { name });
      if (isFailure(created)) return created;
      const id: unknown = created.data.id;
      if (typeof id !== 'string') return failure('INTERNAL_SERVER');
      organizationId = id;
    }

    const destination = DESTINATION_BY_PERSONA[input.accountType];

    const insert = await admin
      .from('setup_finalizations')
      .insert({
        user_id: userId,
        idempotency_key: input.idempotencyKey,
        destination,
        organization_id: organizationId,
      })
      .select('destination, organization_id')
      .maybeSingle();

    if (insert.error) {
      // A concurrent packet with the same key won the insert. Its answer is the
      // first answer; do not repeat the action.
      if (insert.error.code === UNIQUE_VIOLATION) {
        const winner = await this.readFinalization(admin, userId, input.idempotencyKey);
        if (isFailure(winner)) return winner;
        if (!winner.data) return failure('INTERNAL_SERVER');
        const marked = await this.markComplete(admin, userId);
        if (isFailure(marked)) return marked;
        return success(winner.data);
      }
      return toDbFailure(insert.error);
    }

    const marked = await this.markComplete(admin, userId);
    if (isFailure(marked)) return marked;

    return success({
      destination,
      organizationId:
        typeof insert.data?.organization_id === 'string'
          ? insert.data.organization_id
          : organizationId,
    });
  }

  /** The done screen's bootstrap: the row's persona and the completion fact. */
  async getState(userId: string): Promise<ServiceResult<SetupStateResult>> {
    const admin = this.createAdminClient();
    const { data, error } = await admin
      .from('profiles')
      .select('account_type, setup_completed_at')
      .eq('id', userId)
      .maybeSingle();

    if (error) return toDbFailure(error);
    if (!data) return failure('NOT_FOUND');

    return success({
      accountType: isAccountType(data.account_type) ? data.account_type : null,
      setupCompletedAt: data.setup_completed_at ?? null,
    });
  }

  /** One bounded log record per transition; no free text and no token. */
  recordEvent(userId: string, input: SetupEventInput): Promise<void> {
    log('setup event', {
      'user.id': userId,
      'setup.event': input.event,
      ...(input.persona ? { 'setup.persona': input.persona } : {}),
      ...(input.action ? { 'setup.action': input.action } : {}),
      ...(input.reason ? { 'setup.reason': input.reason } : {}),
    });

    return Promise.resolve();
  }

  /** The refreshed cookies are the only proof RLS sees; `503` means retry. */
  async refreshSession(): Promise<ServiceResult<null>> {
    return this.accountTypes.refreshSession();
  }

  private async readFinalization(
    admin: SupabaseClient<Database>,
    userId: string,
    idempotencyKey: string,
  ): Promise<ServiceResult<FinalizeSetupResult | null>> {
    const { data, error } = await admin
      .from('setup_finalizations')
      .select('destination, organization_id')
      .eq('user_id', userId)
      .eq('idempotency_key', idempotencyKey)
      .maybeSingle();

    if (error) return toDbFailure(error);
    if (!data) return success(null);

    return this.storedToResult(data);
  }

  private storedToResult(row: StoredFinalization): ServiceResult<FinalizeSetupResult> {
    const destination = toDestination(row.destination);
    if (!destination) return failure('INTERNAL_SERVER');

    return success({
      destination,
      organizationId: typeof row.organization_id === 'string' ? row.organization_id : null,
    });
  }

  private async markComplete(
    admin: SupabaseClient<Database>,
    userId: string,
  ): Promise<ServiceResult<null>> {
    const { error } = await admin
      .from('profiles')
      .update({ setup_completed_at: new Date().toISOString() })
      .eq('id', userId)
      .is('setup_completed_at', null);

    if (error) return toDbFailure(error);

    return success(null);
  }
}

export const setupService = wrapService(new SetupService(), 'setup.service');
