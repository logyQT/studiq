import type { RequestContext } from '@studiq/authz';
import { readTargetedStudents } from '@studiq/server/lib/assignment-recipients';
import { reservationNotices } from '@studiq/server/lib/reservation-notices';
import { error as logError } from '@studiq/server/lib/log';
import { wrapService } from '@studiq/server/lib/observability';
import { isRecord } from '@studiq/server/lib/record';
import { failure, type ServiceResult, success } from '@studiq/server/lib/service-result';
import { createClient } from '@studiq/server/lib/supabase/server';
import { dbRows } from '@studiq/server/lib/supabase/rows';
import { createServiceClient } from '@studiq/server/lib/supabase/service';
import { toDbFailure } from '@studiq/server/lib/supabase-errors';
import type {
  NotificationItem,
  NotificationList,
  NotificationType,
} from '@studiq/server/models/notification.model';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Database, Json } from '../types/database';

/**
 * What the rest of the server tells the notification centre. Every method is best effort and
 * never throws: a notification is a courtesy on top of the action that caused it, so it must not
 * be able to fail it. Producers depend on this interface (default: `noopNotifier`), which keeps
 * their own tests free of a database.
 */
export interface Notifier {
  /** A teacher published an assignment: every targeted student is told. */
  assignmentPublished(input: { assignmentId: string; teacherId: string }): Promise<void>;
  /** A published assessment reserves items: each other owner of an item is told. */
  bankItemsReserved(input: { assignmentId: string; publisherId: string }): Promise<void>;
  /** The first time a teacher grades a student's submission. */
  assignmentGraded(input: { assignmentId: string; studentId: string }): Promise<void>;
  /** A new message in a question report: the other participant is told. */
  reportMessage(input: {
    reportId: string;
    recipientId: string;
    senderId: string;
    organizationId: string | null;
  }): Promise<void>;
  /** Someone accepted an invitation: the person who sent it is told. */
  invitationAccepted(input: {
    inviterId: string;
    memberId: string;
    organizationId: string;
  }): Promise<void>;
}

export const noopNotifier: Notifier = {
  assignmentPublished: async () => {},
  bankItemsReserved: async () => {},
  assignmentGraded: async () => {},
  reportMessage: async () => {},
  invitationAccepted: async () => {},
};

interface NewNotification {
  userId: string;
  organizationId: string | null;
  type: NotificationType;
  /** Rendered by the client; the `jsonb` column accepts exactly this shape. */
  payload: NonNullable<Json>;
}

/** The `notifications` row `list()` projects; `type` is narrowed by `toItem`. */
type NotificationRow = Pick<
  Database['public']['Tables']['notifications']['Row'],
  'id' | 'type' | 'payload' | 'organization_id' | 'read_at' | 'created_at'
>;

/** Inserts are sent in batches so one big class does not become one huge statement. */
const INSERT_BATCH = 500;

/** Only a code or a class name is logged: database messages can quote ids and names. */
function errorCode(err: unknown): string {
  if (err && typeof err === 'object') {
    const code = (err as { code?: unknown }).code;
    if (typeof code === 'string') return code;
    const name = (err as { name?: unknown }).name;
    if (typeof name === 'string') return name;
  }
  return 'UNKNOWN';
}

const NOTIFICATION_TYPES: readonly NotificationType[] = [
  'assignment_published',
  'assignment_graded',
  'report_message',
  'invitation_accepted',
  'bank_items_reserved',
];

function isNotificationType(value: unknown): value is NotificationType {
  return typeof value === 'string' && (NOTIFICATION_TYPES as readonly string[]).includes(value);
}

function toItem(row: NotificationRow): NotificationItem {
  return {
    id: row.id,
    // The column is a checked `text`; an unknown value is skipped by the reader below.
    type: isNotificationType(row.type) ? row.type : 'report_message',
    payload: isRecord(row.payload) ? row.payload : {},
    organizationId: row.organization_id,
    readAt: row.read_at,
    createdAt: row.created_at,
  };
}

export class NotificationService implements Notifier {
  constructor(
    private clientFactory: () => Promise<SupabaseClient<Database>>,
    /** Writes and the lookups of recipients: a user can read only their own rows. */
    private createAdminClient: () => SupabaseClient<Database> = createServiceClient,
  ) {}

  // ---- reading and marking, for the signed-in user

  async list(
    ctx: RequestContext,
    options: { limit: number; unread: boolean },
  ): Promise<ServiceResult<NotificationList>> {
    const supabase = await this.clientFactory();

    let items = supabase
      .from('notifications')
      .select('id, type, payload, organization_id, read_at, created_at')
      .eq('user_id', ctx.userId)
      .order('created_at', { ascending: false })
      // Equal timestamps (a fan-out inserts many rows at once) keep a stable order.
      .order('id', { ascending: false })
      .limit(options.limit);
    if (options.unread) items = items.is('read_at', null);

    const [list, unread] = await Promise.all([
      items,
      supabase
        .from('notifications')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', ctx.userId)
        .is('read_at', null),
    ]);

    if (list.error) return toDbFailure(list.error);
    if (unread.error) return toDbFailure(unread.error);

    return success({
      items: dbRows(list.data).map(toItem),
      unreadCount: unread.count ?? 0,
    });
  }

  /** Marks one of the caller's notifications read; reading it again is not an error. */
  async markRead(ctx: RequestContext, id: string): Promise<ServiceResult<null>> {
    const supabase = await this.clientFactory();
    const { data: own, error } = await supabase
      .from('notifications')
      .select('id')
      .eq('id', id)
      .eq('user_id', ctx.userId)
      .maybeSingle();

    if (error) return toDbFailure(error);
    // Someone else's notification is indistinguishable from one that does not exist.
    if (!own) return failure('NOT_FOUND');

    const { error: updateError } = await this.createAdminClient()
      .from('notifications')
      .update({ read_at: new Date().toISOString() })
      .eq('id', id)
      .eq('user_id', ctx.userId)
      .is('read_at', null);

    if (updateError) return toDbFailure(updateError);
    return success(null);
  }

  async markAllRead(ctx: RequestContext): Promise<ServiceResult<null>> {
    const { error } = await this.createAdminClient()
      .from('notifications')
      .update({ read_at: new Date().toISOString() })
      .eq('user_id', ctx.userId)
      .is('read_at', null);

    if (error) return toDbFailure(error);
    return success(null);
  }

  // ---- producers (best effort)

  async assignmentPublished(input: { assignmentId: string; teacherId: string }): Promise<void> {
    await this.safely('assignment_published', async () => {
      const admin = this.createAdminClient();
      const assignment = await this.assignment(input.assignmentId);
      if (!assignment?.organizationId) return;

      const recipients = await readTargetedStudents(admin, {
        assignmentId: input.assignmentId,
        organizationId: assignment.organizationId,
        teacherId: input.teacherId,
      });

      await this.insert(
        [...recipients.keys()].map((userId) => ({
          userId,
          organizationId: assignment.organizationId,
          type: 'assignment_published' as const,
          payload: { assignmentId: input.assignmentId, title: assignment.title },
        })),
      );
    });
  }

  async bankItemsReserved(input: { assignmentId: string; publisherId: string }): Promise<void> {
    await this.safely('bank_items_reserved', async () => {
      const notices = await reservationNotices(this.createAdminClient(), input);
      if (notices.length === 0) return;
      const publisherName = await this.displayName(input.publisherId);
      await this.insert(
        notices.map((notice) => ({
          ...notice,
          type: 'bank_items_reserved' as const,
          payload: { ...notice.payload, publisherName },
        })),
      );
    });
  }

  async assignmentGraded(input: { assignmentId: string; studentId: string }): Promise<void> {
    await this.safely('assignment_graded', async () => {
      const assignment = await this.assignment(input.assignmentId);
      if (!assignment) return;
      await this.insert([
        {
          userId: input.studentId,
          organizationId: assignment.organizationId,
          type: 'assignment_graded',
          payload: { assignmentId: input.assignmentId, title: assignment.title },
        },
      ]);
    });
  }

  async reportMessage(input: {
    reportId: string;
    recipientId: string;
    senderId: string;
    organizationId: string | null;
  }): Promise<void> {
    await this.safely('report_message', async () => {
      if (input.recipientId === input.senderId) return;
      await this.insert([
        {
          userId: input.recipientId,
          organizationId: input.organizationId,
          type: 'report_message',
          payload: {
            reportId: input.reportId,
            senderName: await this.displayName(input.senderId),
          },
        },
      ]);
    });
  }

  async invitationAccepted(input: {
    inviterId: string;
    memberId: string;
    organizationId: string;
  }): Promise<void> {
    await this.safely('invitation_accepted', async () => {
      if (input.inviterId === input.memberId) return;
      await this.insert([
        {
          userId: input.inviterId,
          organizationId: input.organizationId,
          type: 'invitation_accepted',
          payload: { memberName: await this.displayName(input.memberId) },
        },
      ]);
    });
  }

  // ---- internals

  private async insert(entries: NewNotification[]): Promise<void> {
    if (entries.length === 0) return;
    const admin = this.createAdminClient();

    for (let i = 0; i < entries.length; i += INSERT_BATCH) {
      const { error } = await admin.from('notifications').insert(
        entries.slice(i, i + INSERT_BATCH).map((entry) => ({
          user_id: entry.userId,
          organization_id: entry.organizationId,
          type: entry.type,
          payload: entry.payload,
        })),
      );
      if (error) throw error;
    }
  }

  private async assignment(
    id: string,
  ): Promise<{ title: string; organizationId: string | null } | null> {
    const { data } = await this.createAdminClient()
      .from('teacher_assignments')
      .select('title, organization_id')
      .eq('id', id)
      .maybeSingle();
    if (!data) return null;
    return {
      title: data.title,
      organizationId: data.organization_id,
    };
  }

  /** Name shown to the recipient: the profile name, else the part of the address before the @. */
  private async displayName(userId: string): Promise<string | null> {
    const { data } = await this.createAdminClient()
      .from('profiles')
      .select('full_name, email')
      .eq('id', userId)
      .maybeSingle();
    if (!data) return null;
    const fullName = data.full_name?.trim();
    return fullName || data.email.split('@')[0] || null;
  }

  private async safely(type: NotificationType, run: () => Promise<void>): Promise<void> {
    try {
      await run();
    } catch (err) {
      logError('notification.failed', { type, errorCode: errorCode(err) });
    }
  }
}

export const notificationService = wrapService(
  new NotificationService(createClient),
  'notification.service',
);
