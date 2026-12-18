'use client';

import { AccountType, isAccountType } from '@studiq/authz';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@studiq/ui';
import { Copy, Mail, Plus, X } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useCallback, useState } from 'react';
import { toast } from 'sonner';
import { RenewInvitationButton } from '@/components/manage/renew-invitation-button';
import { useRenewalClock } from '@/hooks/use-renewal-clock';
import { useRenewInvitations } from '@/hooks/use-renew-invitations';
import { useOrgScopedLoad } from '@/hooks/use-org-scoped-load';
import { ApiError, apiDelete, apiGet, apiPost, apiPut } from '@/lib/api';
import { formatDate } from '@/lib/datetime';
import {
  defaultAccountTypeForRole,
  emptyInviteRow,
  type InviteRow,
  inviteRoleUpdate,
  inviteRowError,
} from '@/lib/invite-form';
import { isArrayOf } from '@/lib/unknown-value';
import { SrLabel } from '@/components/shared/sr-label';
import { EmptyState, ErrorState, NoResultsState } from '@/components/shared/empty-state';
import { resolveListEmptyView } from '@/lib/list-empty-view';

interface OrgRole {
  id: string;
  name: string;
  displayName?: string;
}

interface InvitationResult {
  /** The address the manager submitted for this row — the only identifier shown. */
  email: string;
  success: boolean;
  data?: { invitationId?: string; inviteLink?: string; inviteCode?: string };
  error?: string;
  /** Set once the invitation is revoked, so the dead link is no longer offered. */
  cancelled?: boolean;
}

interface Invitation {
  id: string;
  email: string;
  targetOrgRoleId: string;
  orgRoleName: string;
  isAccepted: boolean;
  expiresAt: string;
  /** The first instant at which the server accepts a renewal, computed there. */
  renewableAt: string;
  createdAt: string;
}

export default function InvitationsPage() {
  const t = useTranslations('ManageInvitationsPage');
  const tRenew = useTranslations('InvitationRenewal');
  const locale = useLocale();
  const [orgRoles, setOrgRoles] = useState<OrgRole[]>([]);
  const [invites, setInvites] = useState<InviteRow[]>([emptyInviteRow()]);
  const [results, setResults] = useState<InvitationResult[]>([]);
  const [sending, setSending] = useState(false);
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [showAccepted, setShowAccepted] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [roleErrors, setRoleErrors] = useState<Record<string, string>>({});
  // The server sends each row's deadline, so cooling is an absolute comparison and
  // the page re-renders when the nearest one passes (#1322).
  const now = useRenewalClock(invitations.map((inv) => inv.renewableAt));
  const isCoolingDown = (inv: Invitation) => new Date(inv.renewableAt).getTime() > now;

  const loadRoles = useCallback(() => {
    void apiGet<unknown>('/api/v1/organization/roles')
      .then((roles) => setOrgRoles(isArrayOf<OrgRole>(roles) ? roles : []))
      .catch(() => undefined);
  }, []);

  const fetchInvitations = useCallback(() => {
    setLoading(true);
    setLoadError(false);
    apiGet<unknown>(`/api/v1/organization/invites?isAccepted=${showAccepted}`)
      .then((rows) => setInvitations(isArrayOf<Invitation>(rows) ? rows : []))
      .catch(() => setLoadError(true))
      .finally(() => setLoading(false));
  }, [showAccepted]);

  useOrgScopedLoad(loadRoles);
  useOrgScopedLoad(fetchInvitations);

  function updateInvite(index: number, patch: Partial<InviteRow>) {
    setInvites((current) =>
      current.map((row, rowIndex) => (rowIndex === index ? { ...row, ...patch } : row)),
    );
  }

  function selectInviteRole(index: number, orgRoleId: string) {
    const role = orgRoles.find((candidate) => candidate.id === orgRoleId);
    updateInvite(index, {
      orgRoleId,
      targetAccountType: defaultAccountTypeForRole(role?.name) ?? '',
    });
  }

  function addInviteRow() {
    setInvites((current) => [...current, emptyInviteRow()]);
  }

  function removeInviteRow(index: number) {
    if (invites.length <= 1) return;
    setInvites(invites.filter((_, i) => i !== index));
  }

  // Derived, no extra state: a partially filled row is visible as an inline
  // error the moment it becomes incomplete, and blocks the send.
  const rowErrors = invites.map(inviteRowError);
  const incompleteRowNumbers = rowErrors
    .map((error, index) => (error ? index + 1 : null))
    .filter((row): row is number => row !== null);
  const hasIncompleteRows = incompleteRowNumbers.length > 0;

  async function handleSend() {
    // Defensive guard: the button is disabled while a row is incomplete, but a
    // direct submit (Enter key) must not send a batch that skips a row.
    if (hasIncompleteRows) {
      toast.error(t('incomplete_rows', { rows: incompleteRowNumbers.join(', ') }));
      return;
    }

    const payload = invites
      .filter(
        (i): i is InviteRow & { targetAccountType: AccountType } =>
          i.email.trim() !== '' && i.orgRoleId !== '' && i.targetAccountType !== '',
      )
      .map((i) => ({
        email: i.email.trim(),
        targetOrgRoleId: i.orgRoleId,
        targetAccountType: i.targetAccountType,
        // Language of the invitation e-mail, once one is delivered (#604).
        locale: locale === 'en' ? 'en' : 'pl',
      }));
    if (payload.length === 0) {
      toast.error(t('no_invites'));
      return;
    }

    setSending(true);
    try {
      const body = await apiPost<{ results?: InvitationResult[] }>(
        '/api/v1/organization/invites/bulk',
        { invitations: payload },
      );
      const bulkResults = Array.isArray(body.results) ? body.results : [];

      // The endpoint is all-or-nothing: anything short of a 2xx carrying one
      // result per entry is a failure. Never report a partial send as success,
      // and keep the rows so the manager can retry.
      if (bulkResults.length !== payload.length) {
        toast.error(t('send_failed'));
        return;
      }

      setResults([...bulkResults, ...results]);
      toast.success(t('invitations_sent', { count: bulkResults.length }));
      setInvites([emptyInviteRow()]);
      fetchInvitations();
    } catch {
      toast.error(t('send_failed'));
    } finally {
      setSending(false);
    }
  }

  async function handleRoleChange(invitationId: string, orgRoleId: string) {
    const role = orgRoles.find((candidate) => candidate.id === orgRoleId);
    setRoleErrors((current) => {
      const next = { ...current };
      delete next[invitationId];
      return next;
    });
    try {
      await apiPut(
        `/api/v1/organization/invites/${invitationId}`,
        inviteRoleUpdate(orgRoleId, role?.name),
      );
      toast.success(t('update_success'));
      fetchInvitations();
    } catch (error) {
      if (error instanceof ApiError && error.code === 'UNPROCESSABLE_ENTITY') {
        setRoleErrors((current) => ({
          ...current,
          [invitationId]: t('role_edit_needs_account_type'),
        }));
        return;
      }
      toast.error(t('role_update_failed'));
    }
  }

  async function handleRevoke(invitationId: string) {
    setRevokingId(invitationId);
    try {
      await apiDelete(`/api/v1/organization/invites/${invitationId}`);
      toast.success(t('revoke_success'));
      // Mark the send result of exactly this invitation as cancelled (#258).
      setResults((prev) =>
        prev.map((r) => (r.data?.invitationId === invitationId ? { ...r, cancelled: true } : r)),
      );
      fetchInvitations();
    } catch {
      toast.error(t('send_failed'));
    } finally {
      setRevokingId(null);
    }
  }

  function getStatus(inv: Invitation): {
    label: string;
    variant: 'default' | 'secondary' | 'destructive' | 'outline';
  } {
    if (inv.isAccepted) return { label: t('status_accepted'), variant: 'default' };
    if (new Date(inv.expiresAt) < new Date())
      return { label: t('status_expired'), variant: 'destructive' };
    return { label: t('status_pending'), variant: 'secondary' };
  }

  const filteredInvitations = invitations.filter((inv) =>
    inv.email.toLowerCase().includes(searchQuery.toLowerCase()),
  );
  const renewal = useRenewInvitations(
    filteredInvitations
      .filter((inv) => !inv.isAccepted && !isCoolingDown(inv))
      .map((inv) => inv.id),
    fetchInvitations,
  );
  const emptyView = resolveListEmptyView({
    visibleCount: filteredInvitations.length,
    query: searchQuery,
  });

  return (
    <div className="space-y-6">
      <h2 className="text-2xl font-bold">{t('title')}</h2>

      <Card>
        <CardHeader>
          <CardTitle>{t('card_title')}</CardTitle>
          <CardDescription>{t('card_desc')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {invites.map((invite, i) => {
            const error = rowErrors[i];
            const errorId = `row-error-${i}`;
            const errorKey =
              error === 'missing_email'
                ? 'row_error_missing_email'
                : error === 'missing_role'
                  ? 'row_error_missing_role'
                  : 'row_error_missing_account_type';
            return (
              <div key={i} className="space-y-1">
                <div className="flex items-start gap-2">
                  <div className="flex-1">
                    <Label className="sr-only" htmlFor={`email-${i}`}>
                      {t('email_label')}
                    </Label>
                    <Input
                      id={`email-${i}`}
                      type="email"
                      value={invite.email}
                      onChange={(e) => updateInvite(i, { email: e.target.value })}
                      placeholder={t('email_placeholder')}
                      aria-invalid={error === 'missing_email'}
                      aria-describedby={error === 'missing_email' ? errorId : undefined}
                    />
                  </div>
                  <div className="w-40">
                    <Label className="sr-only" htmlFor={`role-${i}`}>
                      {t('role_label')}
                    </Label>
                    <Select
                      value={invite.orgRoleId}
                      onValueChange={(value) => selectInviteRole(i, value)}
                    >
                      <SelectTrigger
                        id={`role-${i}`}
                        aria-invalid={error === 'missing_role'}
                        aria-describedby={error === 'missing_role' ? errorId : undefined}
                      >
                        <SelectValue placeholder={t('role_label')} />
                      </SelectTrigger>
                      <SelectContent>
                        {orgRoles.map((role) => (
                          <SelectItem key={role.id} value={role.id}>
                            {role.displayName ?? role.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="w-40">
                    <Label className="sr-only" htmlFor={`account-type-${i}`}>
                      {t('account_type_label')}
                    </Label>
                    <Select
                      value={invite.targetAccountType}
                      onValueChange={(value) => {
                        if (isAccountType(value)) {
                          updateInvite(i, { targetAccountType: value });
                        }
                      }}
                    >
                      <SelectTrigger
                        id={`account-type-${i}`}
                        aria-invalid={error === 'missing_account_type'}
                        aria-describedby={error === 'missing_account_type' ? errorId : undefined}
                      >
                        <SelectValue placeholder={t('account_type_label')} />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={AccountType.STUDENT}>
                          {t('account_type_student')}
                        </SelectItem>
                        <SelectItem value={AccountType.EDUCATOR}>
                          {t('account_type_educator')}
                        </SelectItem>
                        <SelectItem value={AccountType.MANAGER}>
                          {t('account_type_manager')}
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  {invites.length > 1 && (
                    <Button
                      variant="ghost"
                      size="icon"
                      className="mt-0"
                      onClick={() => removeInviteRow(i)}
                    >
                      <X className="size-4" />
                      <SrLabel k="remove_row" values={{ number: i + 1 }} />
                    </Button>
                  )}
                </div>
                {error && (
                  <p id={errorId} className="text-xs text-destructive">
                    {t(errorKey, { row: i + 1 })}
                  </p>
                )}
              </div>
            );
          })}

          <Button variant="outline" size="sm" onClick={addInviteRow}>
            <Plus className="size-4 mr-1" />
            {t('add_member')}
          </Button>

          <Button onClick={handleSend} className="w-full" disabled={sending || hasIncompleteRows}>
            {t('send_invitations')}
          </Button>
        </CardContent>
      </Card>

      {results.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle>{t('results_title')}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2">
            {results.map((result, index) => (
              <div
                key={`${index}-${result.email}`}
                data-testid="invite-result-row"
                className="flex flex-wrap items-center justify-between gap-2 p-3 bg-muted rounded-lg"
              >
                <div className="space-y-1">
                  <span className="text-sm font-medium break-all">{result.email}</span>
                  {!result.cancelled && result.data?.inviteCode && (
                    <p className="font-mono text-xs break-all text-muted-foreground">
                      {t('code_label')}: {result.data.inviteCode}
                    </p>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <Badge
                    variant={
                      result.cancelled ? 'outline' : result.success ? 'default' : 'destructive'
                    }
                  >
                    {result.cancelled
                      ? t('result_cancelled')
                      : result.success
                        ? t('success')
                        : t('failed')}
                  </Badge>
                  {!result.cancelled && result.data?.inviteCode && (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        void navigator.clipboard.writeText(result.data!.inviteCode!);
                        toast.success(t('link_copied'));
                      }}
                    >
                      <Copy className="h-3 w-3 mr-1" />
                      {t('copy_code')}
                    </Button>
                  )}
                  {!result.cancelled && result.data?.inviteLink && (
                    // TODO(#604): keep this copy button as the fallback once
                    // e-mail delivery lands. Decided future shape: Mailer port +
                    // SMTP/log adapters, copy-link fallback, per-org rate limit,
                    // PL/EN templates.
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        void navigator.clipboard.writeText(result.data!.inviteLink!);
                        toast.success(t('link_copied'));
                      }}
                    >
                      <Copy className="h-3 w-3 mr-1" />
                      {t('copy_link')}
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <div>
            <CardTitle>{t('table_title')}</CardTitle>
          </div>
          <div className="flex items-center gap-4">
            {renewal.selected.length > 0 && (
              <Button size="sm" onClick={renewal.renewSelected} disabled={renewal.renewing}>
                {tRenew('selected', { count: renewal.selected.length })}
              </Button>
            )}
            <Input
              placeholder={t('email_label')}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="max-w-60"
            />
            <label className="flex items-center gap-2 text-sm cursor-pointer">
              <input
                type="checkbox"
                checked={showAccepted}
                onChange={(e) => setShowAccepted(e.target.checked)}
                className="rounded"
              />
              {t('show_accepted')}
            </label>
          </div>
        </CardHeader>
        <CardContent>
          {loading ? (
            <div className="text-center text-muted-foreground py-8">
              <div className="animate-spin size-6 border-2 border-primary border-t-transparent rounded-full mx-auto mb-2" />
            </div>
          ) : loadError ? (
            <ErrorState compact onRetry={fetchInvitations} />
          ) : filteredInvitations.length === 0 ? (
            emptyView.kind === 'no-results' ? (
              <NoResultsState
                compact
                query={emptyView.query}
                subject={t('no_results_subject')}
                onClear={() => setSearchQuery('')}
              />
            ) : (
              <EmptyState compact icon={Mail} title={t('no_invitations')} />
            )
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-8" />
                  <TableHead>{t('col_email')}</TableHead>
                  <TableHead>{t('col_role')}</TableHead>
                  <TableHead>{t('col_status')}</TableHead>
                  <TableHead>{t('col_sent')}</TableHead>
                  <TableHead className="text-right">{t('col_actions')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredInvitations.map((inv) => {
                  const status = getStatus(inv);
                  return (
                    <TableRow key={inv.id}>
                      <TableCell>
                        {!inv.isAccepted && (
                          <input
                            type="checkbox"
                            className="rounded"
                            disabled={isCoolingDown(inv)}
                            aria-label={tRenew('select', { email: inv.email })}
                            checked={renewal.selected.includes(inv.id)}
                            onChange={() => renewal.toggle(inv.id)}
                          />
                        )}
                      </TableCell>
                      <TableCell className="font-medium">{inv.email}</TableCell>
                      <TableCell>
                        {inv.isAccepted ? (
                          <span className="text-sm">
                            {orgRoles.find((r) => r.name === inv.orgRoleName)?.displayName ??
                              inv.orgRoleName}
                          </span>
                        ) : (
                          <>
                            <Select
                              value={inv.targetOrgRoleId}
                              onValueChange={(v) => handleRoleChange(inv.id, v)}
                            >
                              <SelectTrigger
                                className="w-40"
                                aria-invalid={Boolean(roleErrors[inv.id])}
                                aria-describedby={
                                  roleErrors[inv.id] ? `role-error-${inv.id}` : undefined
                                }
                              >
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                {orgRoles.map((role) => (
                                  <SelectItem key={role.id} value={role.id}>
                                    {role.displayName ?? role.name}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                            {roleErrors[inv.id] ? (
                              <p
                                id={`role-error-${inv.id}`}
                                role="alert"
                                className="mt-1 max-w-52 text-xs text-destructive"
                              >
                                {roleErrors[inv.id]}
                              </p>
                            ) : null}
                          </>
                        )}
                      </TableCell>
                      <TableCell>
                        <Badge variant={status.variant}>{status.label}</Badge>
                        {!inv.isAccepted && new Date(inv.expiresAt) >= new Date() && (
                          <p className="text-xs text-muted-foreground">
                            {tRenew('expires_on', { date: formatDate(inv.expiresAt, locale) })}
                          </p>
                        )}
                      </TableCell>
                      <TableCell className="text-sm text-muted-foreground">
                        {formatDate(inv.createdAt, locale)}
                      </TableCell>
                      <TableCell className="text-right">
                        {!inv.isAccepted && (
                          <RenewInvitationButton
                            renewableAt={inv.renewableAt}
                            coolingDown={isCoolingDown(inv)}
                            busy={renewal.renewing}
                            onRenew={() => renewal.renewOne(inv.id)}
                          />
                        )}
                        {!inv.isAccepted && (
                          <AlertDialog>
                            <AlertDialogTrigger asChild>
                              <Button variant="ghost" size="sm" className="text-destructive">
                                {t('revoke')}
                              </Button>
                            </AlertDialogTrigger>
                            <AlertDialogContent>
                              <AlertDialogHeader>
                                <AlertDialogTitle>{t('revoke_title')}</AlertDialogTitle>
                                <AlertDialogDescription>{t('revoke_desc')}</AlertDialogDescription>
                              </AlertDialogHeader>
                              <AlertDialogFooter>
                                <AlertDialogCancel>{t('common_close')}</AlertDialogCancel>
                                <AlertDialogAction
                                  className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                                  onClick={() => handleRevoke(inv.id)}
                                  disabled={revokingId === inv.id}
                                >
                                  {t('revoke')}
                                </AlertDialogAction>
                              </AlertDialogFooter>
                            </AlertDialogContent>
                          </AlertDialog>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
