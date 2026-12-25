import type { AccountType } from '@studiq/authz';
import { isSignupIntent, type SignupIntent } from '@studiq/server/lib/signup-intent';
import { isAccountType } from '@studiq/server/lib/authz';
import type { AppErrorCode } from '@studiq/server/lib/errors';
import { normalizeInviteToken } from '@studiq/server/lib/invite-token';
import { log } from '@studiq/server/lib/log';
import { wrapService } from '@studiq/server/lib/observability';
import { failure, isFailure, type ServiceResult, success } from '@studiq/server/lib/service-result';
import { createServiceClient } from '@studiq/server/lib/supabase/service';
import { toDbFailure } from '@studiq/server/lib/supabase-errors';
import type {
  FinalizeSetupInput,
  FinalizeSetupResult,
  SetupAction,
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

/**
 * The action matrix of ADR-0016 §4.6, mirroring the account types
 * `POST /api/v1/organization` allows (educator and manager). A student's create
 * is not offered, and the API refuses it with the same `FORBIDDEN` the direct
 * route answers. There is no solo-space exception in this slice.
 */
const ALLOWED_ACTIONS: Record<AccountType, readonly SetupAction[]> = {
  student: ['join', 'skip'],
  educator: ['create', 'join'],
  manager: ['create', 'join'],
};

const UNIQUE_VIOLATION = '23505';

/** How long a losing packet waits for the owning request before it answers `409`. */
const CLAIM_WAIT_STEPS = 40;
const CLAIM_WAIT_MS = 50;

/**
 * A `pending` row older than this has no live owner: the request that claimed it
 * died before it could mark the row `complete` or `failed`, and every retry
 * would wait and answer `409` for ever. The lease equals the longest expected
 * request, not the poll window above.
 */
const PENDING_LEASE_MS = 60_000;

const ROW_COLUMNS = 'status, destination, account_type, action, organization_id' as const;

interface FinalizationRow {
  status: string;
  destination: string;
  account_type: string;
  action: string;
  organization_id: string | null;
}

function toDestination(value: string): SetupDestination | null {
  return value === '/app' || value === '/edu' || value === '/manage' ? value : null;
}

function toAction(value: string): SetupAction | null {
  return value === 'join' || value === 'create' || value === 'skip' ? value : null;
}

/**
 * The one writer of a first-run packet (ADR-0016 §4.3, §4.7).
 *
 * The stored row of the key is read **before** anything else: a replayed key
 * returns the answer the first attempt stored and never repeats the action. Only
 * a key with no row resolves the persona and claims the key, and the `pending`
 * row (unique per user and key) decides the winner, so two concurrent packets
 * cannot both create a space. The loser reads the row, waits briefly for the
 * winner, then answers `409` with a retry.
 *
 * A `pending` row carries a lease in `updated_at`. Once the lease expires the
 * owner is dead, so a retry takes the row over and resumes it from the stored
 * state instead of answering `409` for ever. A live owner refreshes the lease
 * as it writes, so the takeover cannot match a request that is still running.
 *
 * The created organization id is stored on the row before provisioning, so a
 * failure is a resume point, not a duplicate: a retry repairs the membership of
 * the space that already exists instead of making a second one.
 *
 * Order is persona → action → completion marker. It is deliberately not one
 * transaction: a failure after the persona write leaves the typed claim, and a
 * failure after `createForUser` leaves a space whose membership the retry
 * repairs. The row and the marker make that state finishable; do not claim
 * atomicity across the three writes.
 */
export class SetupService {
  constructor(
    private accountTypes: Pick<
      AccountTypeService,
      'setAccountType' | 'refreshSession'
    > = accountTypeService,
    private organizations: Pick<
      OrganizationService,
      'createForUser' | 'joinOrganizationForUser'
    > = organizationService,
    private invitations: Pick<
      InvitationService,
      'acceptInvitationForUser' | 'targetAccountTypeForToken'
    > = invitationService,
    private createAdminClient: () => SupabaseClient<Database> = createServiceClient,
    private wait: (ms: number) => Promise<void> = (ms) =>
      new Promise((resolve) => setTimeout(resolve, ms)),
  ) {}

  async finalize(
    userId: string,
    input: FinalizeSetupInput,
  ): Promise<ServiceResult<FinalizeSetupResult>> {
    const admin = this.createAdminClient();

    // The stored answer of a committed key outranks every other read: a retry
    // after a lost response must return what the first attempt stored, and
    // resolving the invitation first turned that retry into `GONE` — a spent
    // token is exactly what a successful accept leaves behind (#1877).
    const stored = await this.readRow(admin, userId, input.idempotencyKey);
    if (isFailure(stored)) return stored;

    if (stored.data) {
      const taken = await this.takeRow(admin, userId, input.idempotencyKey, stored.data);
      if ('result' in taken) return taken.result;
      return this.run(admin, userId, input, taken.row);
    }

    // The first attempt for this key: the persona is decided here, before the
    // claim, so a refused packet writes nothing at all.
    const resolved = await this.accountTypeFor(userId, admin, input);
    if (isFailure(resolved)) return resolved;
    const accountType = resolved.data;

    if (!ALLOWED_ACTIONS[accountType].includes(input.action)) {
      // Same code as the direct `POST /api/v1/organization` gate. Nothing is
      // written: no row, no persona, no marker.
      return failure('FORBIDDEN');
    }

    const claim = await admin
      .from('setup_finalizations')
      .insert({
        user_id: userId,
        idempotency_key: input.idempotencyKey,
        destination: DESTINATION_BY_PERSONA[accountType],
        account_type: accountType,
        action: input.action,
        status: 'pending',
        // The lease compares this value, so the claim sets it on the same clock
        // as every later write instead of leaving the column default to `now()`.
        updated_at: new Date().toISOString(),
      })
      .select(ROW_COLUMNS)
      .maybeSingle();

    if (claim.error) {
      if (claim.error.code !== UNIQUE_VIOLATION) return toDbFailure(claim.error);

      // A racing first attempt wrote the row between the read and the insert.
      const raced = await this.readRow(admin, userId, input.idempotencyKey);
      if (isFailure(raced)) return raced;
      if (!raced.data) return failure('INTERNAL_SERVER');

      const taken = await this.takeRow(admin, userId, input.idempotencyKey, raced.data);
      if ('result' in taken) return taken.result;
      return this.run(admin, userId, input, taken.row);
    }

    if (!claim.data) return failure('INTERNAL_SERVER');
    return this.run(admin, userId, input, claim.data);
  }

  /**
   * The persona the packet acts as (ADR-0016 §4.1, §4.5).
   *
   * With an invitation in play the server decides, never the request body. A
   * typed caller keeps the claim the profile holds — a mismatch with the
   * invitation is ignored, not refused. An untyped caller is typed by the
   * invitation row, and a row that names no persona (a class invitation) is
   * refused before anything is written, so the token stays unspent. Every other
   * action has no row to read: the packet's own choice is the persona.
   */
  private async accountTypeFor(
    userId: string,
    admin: SupabaseClient<Database>,
    input: FinalizeSetupInput,
  ): Promise<ServiceResult<AccountType>> {
    const token = input.join?.token;

    if (input.action === 'join' && token) {
      const claim = await this.profileAccountType(admin, userId);
      if (isFailure(claim)) return claim;
      if (claim.data) return success(claim.data);

      const derived = await this.invitations.targetAccountTypeForToken(token);
      if (isFailure(derived)) return failure(derived.error);
      if (!derived.data) return failure('UNPROCESSABLE_ENTITY');

      return success(derived.data);
    }

    return input.accountType ? success(input.accountType) : failure('UNPROCESSABLE_ENTITY');
  }

  private async profileAccountType(
    admin: SupabaseClient<Database>,
    userId: string,
  ): Promise<ServiceResult<AccountType | null>> {
    const { data, error } = await admin
      .from('profiles')
      .select('account_type')
      .eq('id', userId)
      .maybeSingle();

    if (error) return toDbFailure(error);
    return success(data && isAccountType(data.account_type) ? data.account_type : null);
  }

  /**
   * Take ownership of the row a key already has, or answer from it: a `complete`
   * row replays, a `failed` row resumes, and a `pending` row is taken over only
   * once its lease expired — otherwise the loser waits for the live owner and
   * then answers `409`.
   */
  private async takeRow(
    admin: SupabaseClient<Database>,
    userId: string,
    idempotencyKey: string,
    row: FinalizationRow,
  ): Promise<{ result: ServiceResult<FinalizeSetupResult> } | { row: FinalizationRow }> {
    if (row.status === 'complete') {
      return { result: await this.replay(admin, userId, row) };
    }

    if (row.status === 'failed') {
      const resumed = await this.claimRow(admin, userId, idempotencyKey, { status: 'failed' });
      if (isFailure(resumed)) return { result: resumed };
      if (!resumed.data) return { result: failure('CONFLICT') };
      return { row: resumed.data };
    }

    const reclaimed = await this.claimRow(admin, userId, idempotencyKey, {
      status: 'pending',
      updatedBefore: new Date(Date.now() - PENDING_LEASE_MS).toISOString(),
    });
    if (isFailure(reclaimed)) return { result: reclaimed };
    if (reclaimed.data) return { row: reclaimed.data };

    const waited = await this.waitForCompletion(admin, userId, idempotencyKey);
    if (isFailure(waited)) return { result: waited };
    if (waited.data?.status === 'complete') {
      return { result: await this.replay(admin, userId, waited.data) };
    }
    return { result: failure('CONFLICT') };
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

    const setupCompletedAt = data.setup_completed_at;
    let signupIntent: SignupIntent | null = null;

    // The intent is a first-run hint only: once setup is complete the stored
    // metadata is ignored (ADR-0016 §4.1, #1192). A stored invitation suppresses
    // it: an invited activation is a join, not a shop visit (packet item 10). A
    // failed metadata read is a missing hint, never a failed setup command.
    if (setupCompletedAt === null) {
      const { data: authData, error: authError } = await admin.auth.admin.getUserById(userId);
      const metadata: Record<string, unknown> | null = authError
        ? null
        : authData.user.user_metadata;
      const inviteToken: unknown = metadata?.invite_token;
      const hasInvitation = typeof inviteToken === 'string' && inviteToken.trim() !== '';
      const raw: unknown = metadata?.signup_intent;
      if (!hasInvitation && isSignupIntent(raw)) signupIntent = raw;
    }

    return success({
      accountType: isAccountType(data.account_type) ? data.account_type : null,
      setupCompletedAt,
      signupIntent,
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

  private async run(
    admin: SupabaseClient<Database>,
    userId: string,
    input: FinalizeSetupInput,
    row: FinalizationRow,
  ): Promise<ServiceResult<FinalizeSetupResult>> {
    const destination = toDestination(row.destination);
    const action = toAction(row.action);
    const accountType = isAccountType(row.account_type) ? row.account_type : null;

    if (!destination || !action || !accountType) {
      return this.fail(admin, userId, input.idempotencyKey, 'INTERNAL_SERVER');
    }

    const typed = await this.accountTypes.setAccountType({
      accountType,
      mode: 'complete',
    });
    if (isFailure(typed)) {
      return this.fail(admin, userId, input.idempotencyKey, typed.error);
    }

    let organizationId = row.organization_id;

    if (action === 'join' && !organizationId) {
      const token = input.join?.token;
      if (!token) {
        return this.fail(admin, userId, input.idempotencyKey, 'UNPROCESSABLE_ENTITY');
      }

      const accepted = await this.invitations.acceptInvitationForUser(userId, token);
      if (isFailure(accepted)) {
        // A single-use code answers `GONE` after the accept committed. If the
        // caller already holds the membership, that is the same success, not a
        // reason to spend the code again.
        const recovered =
          accepted.error === 'GONE' ? await this.alreadyJoined(admin, userId, token) : null;
        if (!recovered) {
          return this.fail(admin, userId, input.idempotencyKey, accepted.error);
        }
        organizationId = recovered;
      } else {
        organizationId = accepted.data.id;
      }

      const stored = await this.storeOrganization(
        admin,
        userId,
        input.idempotencyKey,
        organizationId,
      );
      if (isFailure(stored)) {
        return this.fail(admin, userId, input.idempotencyKey, stored.error);
      }
    }

    if (action === 'create') {
      if (!organizationId) {
        const name = input.create?.name;
        if (!name) {
          return this.fail(admin, userId, input.idempotencyKey, 'UNPROCESSABLE_ENTITY');
        }

        const created = await this.organizations.createForUser(userId, { name });
        if (isFailure(created)) {
          return this.fail(admin, userId, input.idempotencyKey, created.error);
        }

        const id: unknown = created.data.id;
        if (typeof id !== 'string') {
          return this.fail(admin, userId, input.idempotencyKey, 'INTERNAL_SERVER');
        }
        organizationId = id;

        const stored = await this.storeOrganization(
          admin,
          userId,
          input.idempotencyKey,
          organizationId,
        );
        if (isFailure(stored)) {
          // Without the stored id a retry would make a second space, so the
          // unwritten space is removed and the packet fails cleanly.
          await admin.from('organizations').delete().eq('id', organizationId);
          return this.fail(admin, userId, input.idempotencyKey, stored.error);
        }
      }

      // Idempotent: adds the admin membership of a space the previous attempt
      // created but could not finish.
      const joined = await this.organizations.joinOrganizationForUser(userId, organizationId);
      if (isFailure(joined)) {
        return this.fail(admin, userId, input.idempotencyKey, joined.error);
      }
    }

    const completed = await admin
      .from('setup_finalizations')
      .update({
        status: 'complete',
        organization_id: organizationId,
        updated_at: new Date().toISOString(),
      })
      .eq('user_id', userId)
      .eq('idempotency_key', input.idempotencyKey)
      .select(ROW_COLUMNS)
      .maybeSingle();

    if (completed.error) return toDbFailure(completed.error);
    if (!completed.data) return failure('INTERNAL_SERVER');

    const marked = await this.markComplete(admin, userId);
    if (isFailure(marked)) return marked;

    return success({ destination, organizationId });
  }

  private async replay(
    admin: SupabaseClient<Database>,
    userId: string,
    row: FinalizationRow,
  ): Promise<ServiceResult<FinalizeSetupResult>> {
    const destination = toDestination(row.destination);
    if (!destination) return failure('INTERNAL_SERVER');

    // A replay still finishes a marker a previous attempt could not write.
    const marked = await this.markComplete(admin, userId);
    if (isFailure(marked)) return marked;

    return success({
      destination,
      organizationId: typeof row.organization_id === 'string' ? row.organization_id : null,
    });
  }

  private async readRow(
    admin: SupabaseClient<Database>,
    userId: string,
    idempotencyKey: string,
  ): Promise<ServiceResult<FinalizationRow | null>> {
    const { data, error } = await admin
      .from('setup_finalizations')
      .select(ROW_COLUMNS)
      .eq('user_id', userId)
      .eq('idempotency_key', idempotencyKey)
      .maybeSingle();

    if (error) return toDbFailure(error);
    return success(data ?? null);
  }

  /**
   * Claim a row for this attempt with one conditional update. A `failed` row is
   * resumed directly; a `pending` row is taken over only when its lease expired,
   * so a live owner keeps the row and the loser waits instead. One of two racing
   * retries wins the update.
   */
  private async claimRow(
    admin: SupabaseClient<Database>,
    userId: string,
    idempotencyKey: string,
    match: { status: 'failed' | 'pending'; updatedBefore?: string },
  ): Promise<ServiceResult<FinalizationRow | null>> {
    let query = admin
      .from('setup_finalizations')
      .update({ status: 'pending', updated_at: new Date().toISOString() })
      .eq('user_id', userId)
      .eq('idempotency_key', idempotencyKey)
      .eq('status', match.status);
    if (match.updatedBefore) query = query.lt('updated_at', match.updatedBefore);

    const { data, error } = await query.select(ROW_COLUMNS).maybeSingle();

    if (error) return toDbFailure(error);
    return success(data ?? null);
  }

  /** A losing packet polls the owning request; it never runs the action itself. */
  private async waitForCompletion(
    admin: SupabaseClient<Database>,
    userId: string,
    idempotencyKey: string,
  ): Promise<ServiceResult<FinalizationRow | null>> {
    let row: FinalizationRow | null = null;

    for (let step = 0; step < CLAIM_WAIT_STEPS; step += 1) {
      await this.wait(CLAIM_WAIT_MS);
      const read = await this.readRow(admin, userId, idempotencyKey);
      if (isFailure(read)) return read;
      row = read.data;
      if (row?.status !== 'pending') return success(row);
    }

    return success(row);
  }

  private async storeOrganization(
    admin: SupabaseClient<Database>,
    userId: string,
    idempotencyKey: string,
    organizationId: string,
  ): Promise<ServiceResult<null>> {
    const { error } = await admin
      .from('setup_finalizations')
      .update({ organization_id: organizationId, updated_at: new Date().toISOString() })
      .eq('user_id', userId)
      .eq('idempotency_key', idempotencyKey);

    if (error) return toDbFailure(error);
    return success(null);
  }

  /**
   * A spent code whose membership already exists: the organization the token
   * points at is one the caller now belongs to. Bounded, service-role reads.
   */
  private async alreadyJoined(
    admin: SupabaseClient<Database>,
    userId: string,
    token: string,
  ): Promise<string | null> {
    const inviteToken = normalizeInviteToken(token);
    if (!inviteToken) return null;

    const { data: invite, error } = await admin
      .from('invitations')
      .select('organization_id')
      .eq('token', inviteToken)
      .maybeSingle();

    if (error) return null;
    const organizationId = invite?.organization_id;
    if (!organizationId) return null;

    const { data: member, error: memberError } = await admin
      .from('org_members')
      .select('organization_id')
      .eq('organization_id', organizationId)
      .eq('user_id', userId)
      .maybeSingle();

    if (memberError || !member) return null;
    return organizationId;
  }

  /** Mark the claimed row failed so the next packet resumes instead of repeating. */
  private async fail(
    admin: SupabaseClient<Database>,
    userId: string,
    idempotencyKey: string,
    error: AppErrorCode,
  ): Promise<ServiceResult<FinalizeSetupResult>> {
    const { error: updateError } = await admin
      .from('setup_finalizations')
      .update({ status: 'failed', updated_at: new Date().toISOString() })
      .eq('user_id', userId)
      .eq('idempotency_key', idempotencyKey)
      .eq('status', 'pending');

    if (updateError) {
      log('setup finalization: could not mark the claim failed', {
        'user.id': userId,
        'error.code': updateError.code,
      });
    }

    return failure(error);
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
