'use client';

import type {
  ChangePlanPreview,
  ChangePlanResult,
  ChangeQuantityResult,
} from '@studiq/server/lib/payment/payment-gateway';
import {
  AI_TOKENS_LIMIT_KEY,
  LIMIT_WINDOWS,
  type AiWindowKind,
  type AiWindowReadings,
} from '@studiq/server/lib/limit-windows';
import type { PlanInfo } from '@studiq/server/services/subscription-plan.service';
import {
  Alert,
  AlertDescription,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  Input,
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
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@studiq/ui';
import { useQueryClient } from '@tanstack/react-query';
import { Loader2, Plus, Trash2, UserCheck } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useLocale, useTranslations } from 'next-intl';
import { Suspense, useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { ScheduledSeatReductions } from '@/components/manage/scheduled-seat-reductions';
import { SeatPoolsTable } from '@/components/manage/seat-pools-table';
import {
  PlanChangeDialog,
  type PlanChangePreviewState,
} from '@/components/billing/plan-change-dialog';
import { FOCUS_RING } from '@/components/shared/focus-ring';
import { useAuth } from '@/components/providers/AuthProvider';
import { useApiQuery } from '@/hooks/use-api';
import { useOrgScopedLoad } from '@/hooks/use-org-scoped-load';
import { useOrgs } from '@/hooks/use-orgs';
import { usePermission } from '@/hooks/use-permission';
import { ApiError, apiDelete, apiGet, apiPatch, apiPost } from '@/lib/api';
import { formatDate } from '@/lib/datetime';
import { formatPlanPrice } from '@/lib/landing-pricing';
import { formatLimitValue, formatUsageLimit } from '@/lib/pricing-ladders';
import { switchScope } from '@/lib/orgs';
import { invalidateAuthority } from '@/lib/query-cache';
import { seatRefusal, tierCardAction, type SeatRefusal } from '@/lib/seats';

interface Pool {
  id: string;
  planKey: string;
  total: number;
  assigned: number;
  /** What the provider bills today; `total` is the product truth. */
  quantity: number;
  /** F10 refuses a quantity change on a cancelling subscription. */
  cancelAtPeriodEnd: boolean;
  /** The paid count that matches the assignments, or `null` for no change. */
  rightSizeTarget: number | null;
  /** The provider bills fewer seats than are assigned. */
  overAssigned: boolean;
  /** The provider's period end; the boundary a scheduled change names. */
  currentPeriodEnd: string | null;
  /** A reduction scheduled for `pendingQuantityAt`. */
  pendingQuantity: number | null;
  pendingQuantityAt: string | null;
  /** The tier a scheduled move will bill at `currentPeriodEnd`. */
  pendingPlanKey: string | null;
  /** Charged plus held tokens per AI window (#1721). */
  windows: AiWindowReadings;
  /** The window with the least remaining; `null` when every window is unlimited. */
  binding: AiWindowKind | null;
}

interface Member {
  id: string;
  email: string;
  full_name: string | null;
  orgRoleName: string;
}

interface Assignment {
  id: string;
  userId: string;
  poolId: string;
  planKey: string;
  userEmail: string;
  userFullName: string | null;
  assignedAt: string;
  /** The member's AI tokens this billing period, charged plus open holds. */
  tokensThisPeriod: number;
  /** The seat plan's own monthly token quota; `null` when it defines none. */
  quota: number | null;
}

/**
 * The organization's seat licences (ADR-0015 §4.1). The tiers are read-only
 * here: the tier cards describe what a seat gives, and the purchase action
 * arrives with the pool checkout. Assignment and release write through the
 * existing `org.seat.manage` routes.
 */
export default function ManageSeatsPage() {
  return (
    <Suspense
      fallback={
        <div className="flex items-center justify-center py-12">
          <Loader2 className="size-8 animate-spin text-muted-foreground" />
        </div>
      }
    >
      <ManageSeatsContent />
    </Suspense>
  );
}

function ManageSeatsContent() {
  const t = useTranslations('ManageSeatsPage');
  const locale = useLocale();
  const queryClient = useQueryClient();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { user, isLoading: isAuthLoading } = useAuth();
  const { activeOrg } = useOrgs();
  const permission = usePermission();
  // The write gate is `org.seat.manage` (ADR-0015 §4.1). `usePermission()` is a
  // provisional `false` until `/me/permissions` resolves, so a roster-only role
  // never sees a control the API would refuse.
  const canManageSeats = permission('org.seat.manage');
  // Buying seats and changing the paid count both change money, so they are
  // `org.billing.manage` only; `org.seat.manage` assigns and releases.
  const canBillSeats = permission('org.billing.manage');
  const {
    data: licencePlans,
    isLoading: licencePlansLoading,
    isError: licencePlansError,
    refetch: refetchLicencePlans,
  } = useApiQuery<PlanInfo[]>({
    queryKey: ['subscription-plans', 'licence', activeOrg?.id],
    url: '/api/v1/organization/seats/licence-plans',
    enabled: !!activeOrg?.id,
  });
  const planName = (key: string) => licencePlans?.find((plan) => plan.key === key)?.name ?? key;
  const [pools, setPools] = useState<Pool[]>([]);
  const [heldPlanKeys, setHeldPlanKeys] = useState<string[]>([]);
  const [assignments, setAssignments] = useState<Assignment[]>([]);
  const [members, setMembers] = useState<Member[]>([]);
  const [loading, setLoading] = useState(true);
  const [assignDialogOpen, setAssignDialogOpen] = useState(false);
  const [selectedUserId, setSelectedUserId] = useState('');
  const [selectedPoolId, setSelectedPoolId] = useState('');
  const [assigning, setAssigning] = useState(false);
  const [unassigning, setUnassigning] = useState<string | null>(null);
  const [seatsFull, setSeatsFull] = useState<SeatRefusal | null>(null);
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [buyingPlan, setBuyingPlan] = useState<string | null>(null);
  const [purchaseNotice, setPurchaseNotice] = useState<
    'error' | 'pending' | 'refunded' | 'refund_failed' | 'canceled' | null
  >(null);
  const [resizePool, setResizePool] = useState<Pool | null>(null);
  const [resizeTarget, setResizeTarget] = useState(0);
  const [resizePreview, setResizePreview] = useState<PlanChangePreviewState | null>(null);
  const [resizing, setResizing] = useState(false);
  const [tierMove, setTierMove] = useState<{ pool: Pool; plan: PlanInfo } | null>(null);
  const [tierPreview, setTierPreview] = useState<PlanChangePreviewState | null>(null);
  const [movingTier, setMovingTier] = useState(false);
  const [releasingSchedule, setReleasingSchedule] = useState<string | null>(null);

  const loadData = useCallback(() => {
    setLoading(true);
    Promise.all([
      apiGet<{ pools: Pool[]; heldPlanKeys: string[] }>('/api/v1/organization/seats/pools'),
      apiGet<Assignment[]>('/api/v1/organization/seats/assignments'),
      apiGet<Member[]>('/api/v1/organization/members'),
    ])
      .then(([poolList, assignmentRows, memberRows]) => {
        setPools(poolList.pools);
        setHeldPlanKeys(poolList.heldPlanKeys);
        setAssignments(assignmentRows);
        setMembers(memberRows);
        setLoading(false);
        return undefined;
      })
      .catch(() => setLoading(false));
  }, []);

  useOrgScopedLoad(loadData);

  const sessionId = searchParams.get('session_id')?.trim() || null;
  const purchasedOrgId = searchParams.get('org_id')?.trim() || null;
  const purchased = searchParams.get('purchased');
  const checkoutCanceled = searchParams.get('checkout') === 'canceled';

  // A paid hosted Checkout returns here (`session_id`); the mock form returns
  // with `purchased`. The payment completion is reconciled once, re-read, and
  // cleared from the URL so a refresh cannot repeat it.
  useEffect(() => {
    if (
      !sessionId &&
      purchased !== 'pool' &&
      purchased !== 'pool_quantity' &&
      purchased !== 'pool_tier'
    )
      return () => {};
    // The switch below cancels a first-org selection in flight, and that
    // handover needs the signed-in id: wait for `useAuth`, or the effect would
    // post before it can supersede and again when the id arrives.
    if (isAuthLoading) return () => {};

    let cancelled = false;
    const run = async () => {
      // The mock form completes the purchase itself; a hosted session has to be
      // reconciled before this page can claim it.
      let activated = true;
      let refunded = false;
      let refundFailed = false;
      let reconciledKind: 'seat_quantity' | 'pool_tier' | undefined;
      if (sessionId) {
        try {
          // The success URL can name a non-active org. Switch first so the
          // authenticated reconcile sees the org the seats were bought for.
          if (purchasedOrgId) {
            await switchScope(queryClient, user?.id ?? null, { orgId: purchasedOrgId });
          }
          const reconciled = await apiPost<{
            activated: boolean;
            kind?: 'seat_quantity' | 'pool_tier';
            refunded?: boolean;
            refundFailed?: boolean;
          }>('/api/v1/billing/reconcile', { sessionId });
          activated = reconciled.activated;
          refunded = reconciled.refunded === true;
          refundFailed = reconciled.refundFailed === true;
          reconciledKind = reconciled.kind;
        } catch {
          if (!cancelled) setPurchaseNotice('error');
          return;
        }
      }

      if (cancelled) return;
      loadData();
      invalidateAuthority(queryClient);

      if (refundFailed) {
        // The charge stands and the seats were not added: say so plainly; only
        // support can refund it.
        setPurchaseNotice('refund_failed');
        router.replace('/manage/seats');
        return;
      }
      if (refunded) {
        // The money went back and the paid count did not move; say so instead
        // of leaving the manager with an unexplained unchanged number.
        setPurchaseNotice('refunded');
        router.replace('/manage/seats');
        return;
      }
      if (!activated) {
        // Keep `session_id` in the URL: the completion is not written yet, so a
        // reload retries the reconcile. Never toast a purchase that failed.
        setPurchaseNotice('pending');
        return;
      }

      setPurchaseNotice(null);
      if (purchased === 'pool_tier' || reconciledKind === 'pool_tier') {
        toast.success(t('move_tier_success'));
      } else if (purchased === 'pool_quantity' || reconciledKind === 'seat_quantity') {
        toast.success(t('right_size_success'));
      } else {
        toast.success(t('purchase_success'));
      }
      router.replace('/manage/seats');
    };

    void run();
    return () => {
      cancelled = true;
    };
  }, [
    sessionId,
    purchasedOrgId,
    purchased,
    isAuthLoading,
    user?.id,
    loadData,
    queryClient,
    router,
    t,
  ]);

  // A hosted Checkout the manager left without paying changes nothing.
  useEffect(() => {
    if (!checkoutCanceled) return;
    setPurchaseNotice('canceled');
    router.replace('/manage/seats');
  }, [checkoutCanceled, router]);

  const assignedUserIds = new Set(assignments.map((a) => a.userId));
  const unassignedMembers = members.filter((m) => !assignedUserIds.has(m.id));

  async function handleAssign() {
    if (!selectedUserId || !selectedPoolId) return;
    setAssigning(true);
    try {
      await apiPost('/api/v1/organization/seats/assignments', {
        userId: selectedUserId,
        poolId: selectedPoolId,
      });

      toast.success(t('assign_success'));
      setAssignDialogOpen(false);
      setSelectedUserId('');
      setSelectedPoolId('');
      loadData();
      // A seat changes this caller's effective entitlement set and the seat
      // pools; only this client's caches are dropped here. The seated member
      // sees their new set on the next refetch on focus (≤60 s).
      invalidateAuthority(queryClient);
    } catch (error) {
      if (error instanceof ApiError && error.code === 'USAGE_LIMIT_EXCEEDED') {
        // The refusal needs the tier cards, and the modal locks the page scroll,
        // so the alert lives on the page instead of inside the dialog. A pool
        // capped by a scheduled reduction names that reduction.
        setAssignDialogOpen(false);
        setSeatsFull(seatRefusal(pools.find((pool) => pool.id === selectedPoolId)));
        return;
      }
      toast.error(t('assign_failed'));
    } finally {
      setAssigning(false);
    }
  }

  async function handleUnassign(assignmentId: string) {
    setUnassigning(assignmentId);
    try {
      await apiDelete(`/api/v1/organization/seats/assignments/${assignmentId}`);

      toast.success(t('unassign_success'));
      loadData();
      invalidateAuthority(queryClient);
    } catch {
      toast.error(t('unassign_failed'));
    } finally {
      setUnassigning(null);
    }
  }

  // A pool the provider bills fewer seats than are assigned cannot be
  // right-sized: the manager must unassign first, so the mismatch is one
  // blocking notice and no action.
  const overAssignedPools = pools.filter((pool) => pool.overAssigned);
  // A pool whose subscription cancels at the period end cannot be right-sized
  // (the provider refuses it), so the nudge must not offer the action.
  const rightSizePools = canBillSeats
    ? pools.filter(
        (pool) => pool.rightSizeTarget !== null && !pool.overAssigned && !pool.cancelAtPeriodEnd,
      )
    : [];

  function poolFor(planKey: string): Pool | undefined {
    return pools.find((pool) => pool.planKey === planKey);
  }

  function quantityFor(planKey: string): number {
    return quantities[planKey] ?? poolFor(planKey)?.total ?? 1;
  }

  function formatTotal(plan: PlanInfo, quantity: number): string {
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: plan.currency,
    }).format((plan.priceMonthly * quantity) / 100);
  }

  async function handleBuy(plan: PlanInfo) {
    if (buyingPlan) return;
    setBuyingPlan(plan.key);
    try {
      const session = await apiPost<{ url: string; sessionId: string }>(
        '/api/v1/organization/seats/pools/checkout',
        { planKey: plan.key, quantity: quantityFor(plan.key), locale },
      );
      // Hosted Stripe Checkout or the mock form; both are provider-issued URLs.
      window.location.assign(session.url);
    } catch {
      toast.error(t('purchase_failed'));
      setBuyingPlan(null);
    }
  }

  /** The read-only preview; nothing is charged until `confirmResize` runs. */
  async function openResize(pool: Pool, total: number) {
    setResizePool(pool);
    setResizeTarget(total);
    setResizePreview({ status: 'loading' });
    try {
      const preview = await apiPost<ChangePlanPreview>(
        `/api/v1/organization/seats/pools/${pool.id}/quantity/preview`,
        { total, locale },
      );
      setResizePreview({ status: 'ready', preview });
    } catch {
      setResizePreview({ status: 'error' });
    }
  }

  async function confirmResize() {
    if (!resizePool || resizePreview?.status !== 'ready') return;
    setResizing(true);
    try {
      const result = await apiPatch<ChangeQuantityResult>(
        `/api/v1/organization/seats/pools/${resizePool.id}`,
        { total: resizeTarget, locale },
      );
      setResizePool(null);
      setResizePreview(null);

      if (result.status === 'payment_required' && result.checkoutUrl) {
        // Hosted Checkout (or the mock form). The count moves only after the
        // payment completes; the return lands here with `session_id`.
        window.location.assign(result.checkoutUrl);
        return;
      }

      if (result.status === 'scheduled') {
        // The higher count stays to the renewal; the page states the date.
        toast.success(
          t('right_size_scheduled', {
            date: result.effectiveAt ? formatDate(result.effectiveAt, locale) : '',
          }),
        );
      } else {
        toast.success(t('right_size_success'));
      }
      loadData();
      // The paid count is the seat plan's licence: drop the authority caches so
      // the page and every seated member resolve the new quota on the next read.
      invalidateAuthority(queryClient);
    } catch (error) {
      if (error instanceof ApiError && error.code === 'CONFLICT') {
        // CONFLICT means another writer owns the pool now: a webhook settled a
        // newer provider snapshot, or the resolver refused this change
        // (over-assigned, cancelling, no mirror). Never leave stale numbers on
        // screen; reload and say only what is true for every cause.
        setResizePool(null);
        setResizePreview(null);
        loadData();
        invalidateAuthority(queryClient);
        toast.error(t('right_size_conflict'));
      } else {
        toast.error(t('right_size_failed'));
      }
    } finally {
      setResizing(false);
    }
  }

  /** The read-only tier-move preview; nothing is charged until confirm runs. */
  async function openTierMove(pool: Pool, plan: PlanInfo) {
    setTierMove({ pool, plan });
    setTierPreview({ status: 'loading' });
    try {
      const preview = await apiPost<ChangePlanPreview>(
        `/api/v1/organization/seats/pools/${pool.id}/tier/preview`,
        { planKey: plan.key, locale },
      );
      setTierPreview({ status: 'ready', preview });
    } catch {
      setTierPreview({ status: 'error' });
    }
  }

  async function confirmTierMove() {
    if (!tierMove || tierPreview?.status !== 'ready') return;
    setMovingTier(true);
    try {
      const result = await apiPatch<ChangePlanResult>(
        `/api/v1/organization/seats/pools/${tierMove.pool.id}/tier`,
        { planKey: tierMove.plan.key, locale },
      );
      setTierMove(null);
      setTierPreview(null);

      if (result.status === 'payment_required' && result.checkoutUrl) {
        // Hosted Checkout (or the mock form). The pool rekeys only after the
        // payment completes; the return lands here with `session_id`.
        window.location.assign(result.checkoutUrl);
        return;
      }

      if (result.status === 'scheduled') {
        toast.success(
          t('move_tier_scheduled', {
            date: result.effectiveAt ? formatDate(result.effectiveAt, locale) : '',
          }),
        );
      } else {
        toast.success(t('move_tier_success'));
      }
      loadData();
      // The tier is the seat plan's licence: drop the authority caches so every
      // seated member resolves the new daily quota on the next read.
      invalidateAuthority(queryClient);
    } catch (error) {
      if (error instanceof ApiError && error.code === 'CONFLICT') {
        setTierMove(null);
        setTierPreview(null);
        loadData();
        invalidateAuthority(queryClient);
        toast.error(t('move_tier_conflict'));
      } else {
        toast.error(t('move_tier_failed'));
      }
    } finally {
      setMovingTier(false);
    }
  }

  /** "Keep the current seats / tier": detach the provider schedule. */
  async function handleReleaseSchedule(pool: Pool) {
    setReleasingSchedule(pool.id);
    try {
      const result = await apiPost<{ released: boolean }>(
        `/api/v1/organization/seats/pools/${pool.id}/release`,
        {},
      );
      if (result.released) toast.success(t('keep_current_success'));
      else toast.info(t('keep_current_none'));
      loadData();
      invalidateAuthority(queryClient);
    } catch {
      toast.error(t('keep_current_failed'));
    } finally {
      setReleasingSchedule(null);
    }
  }

  // The map names the counted unit; the catalogue names it in the reader's
  // language, so a limit whose unit is not translated still prints its key.
  const aiWindow = LIMIT_WINDOWS[AI_TOKENS_LIMIT_KEY];
  const unitKey = aiWindow ? `unit_${aiWindow.unit}` : null;
  const usageUnit =
    unitKey && t.has(unitKey) ? t(unitKey) : (aiWindow?.unit ?? AI_TOKENS_LIMIT_KEY);

  return (
    <div className="space-y-8">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold">{t('title')}</h1>
          <p className="text-muted-foreground">{t('description')}</p>
        </div>
        <Dialog
          open={assignDialogOpen}
          onOpenChange={(open) => {
            // Reset on open: Anuluj and the success path close the dialog without
            // going through onOpenChange, so resetting on close would be skipped.
            if (open) {
              setSelectedUserId('');
              setSelectedPoolId('');
              setSeatsFull(null);
            }
            setAssignDialogOpen(open);
          }}
        >
          {canManageSeats ? (
            <DialogTrigger asChild>
              <Button>
                <Plus className="size-4 mr-2" />
                {t('assign_seat')}
              </Button>
            </DialogTrigger>
          ) : null}
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t('assign_dialog_title')}</DialogTitle>
              <DialogDescription>{t('assign_dialog_desc')}</DialogDescription>
            </DialogHeader>
            <div className="space-y-4 py-4">
              <div className="space-y-2">
                <label id="seat-member-label" htmlFor="seat-member" className="text-sm font-medium">
                  {t('member_label')}
                </label>
                <Select
                  value={selectedUserId}
                  onValueChange={(v) => {
                    setSelectedUserId(v);
                    setSelectedPoolId('');
                    setSeatsFull(null);
                  }}
                >
                  <SelectTrigger id="seat-member" aria-labelledby="seat-member-label">
                    <SelectValue placeholder={t('member_placeholder')} />
                  </SelectTrigger>
                  <SelectContent>
                    {unassignedMembers.map((m) => (
                      <SelectItem key={m.id} value={m.id}>
                        {m.full_name || m.email}
                        <span className="text-muted-foreground ml-2">({m.orgRoleName})</span>
                      </SelectItem>
                    ))}
                    {unassignedMembers.length === 0 && (
                      <SelectItem value="_none" disabled>
                        {t('no_unassigned')}
                      </SelectItem>
                    )}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <label id="seat-pool-label" htmlFor="seat-pool" className="text-sm font-medium">
                  {t('plan_label')}
                </label>
                <Select
                  value={selectedPoolId}
                  onValueChange={(v) => {
                    setSelectedPoolId(v);
                    setSeatsFull(null);
                  }}
                  disabled={!selectedUserId}
                >
                  <SelectTrigger id="seat-pool" aria-labelledby="seat-pool-label">
                    <SelectValue
                      placeholder={
                        selectedUserId ? t('plan_placeholder') : t('select_member_first')
                      }
                    />
                  </SelectTrigger>
                  <SelectContent>
                    {pools.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        {planName(p.planKey)}
                        <span className="text-muted-foreground ml-2">
                          ({p.assigned}/{p.total})
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setAssignDialogOpen(false)}>
                {t('cancel')}
              </Button>
              <Button
                onClick={handleAssign}
                disabled={!selectedUserId || !selectedPoolId || assigning}
              >
                {assigning && <Loader2 className="size-4 mr-2 animate-spin" />}
                {t('assign')}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>

      {purchaseNotice ? (
        <Alert
          role={
            purchaseNotice === 'error' ||
            purchaseNotice === 'refunded' ||
            purchaseNotice === 'refund_failed'
              ? 'alert'
              : 'status'
          }
          variant={
            purchaseNotice === 'error' ||
            purchaseNotice === 'refunded' ||
            purchaseNotice === 'refund_failed'
              ? 'destructive'
              : 'default'
          }
        >
          <AlertDescription>
            <p>
              {purchaseNotice === 'pending'
                ? t('purchase_pending')
                : purchaseNotice === 'refunded'
                  ? t('reconcile_refunded')
                  : purchaseNotice === 'refund_failed'
                    ? t('reconcile_refund_failed')
                    : purchaseNotice === 'canceled'
                      ? t('checkout_canceled')
                      : t('reconcile_failed')}
            </p>
            {purchaseNotice === 'error' ? (
              <Button variant="outline" size="sm" onClick={() => window.location.reload()}>
                {t('licence_tiers_retry')}
              </Button>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}

      {seatsFull ? (
        <p
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm font-medium text-destructive"
        >
          <a href="#licence-tiers" className="underline">
            {seatsFull.kind === 'scheduled'
              ? t('all_seats_scheduled', {
                  quantity: seatsFull.quantity,
                  date: formatDate(seatsFull.at, locale),
                })
              : t('all_seats_assigned')}
          </a>
        </p>
      ) : null}

      {overAssignedPools.map((pool) => (
        <p
          key={pool.id}
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm font-medium text-destructive"
        >
          {t('over_assigned_notice', {
            plan: planName(pool.planKey),
            quantity: pool.quantity,
            assigned: pool.assigned,
          })}
        </p>
      ))}

      <ScheduledSeatReductions
        reductions={pools.flatMap((pool) =>
          pool.pendingQuantity === null
            ? []
            : [
                {
                  id: pool.id,
                  planLabel: planName(pool.planKey),
                  paid: pool.total,
                  target: pool.pendingQuantity,
                  at: pool.pendingQuantityAt ?? '',
                },
              ],
        )}
      />

      {rightSizePools.map((pool) => (
        <Alert key={pool.id}>
          <AlertDescription>
            <p>
              {t('right_size_nudge', {
                paid: pool.quantity,
                assigned: pool.assigned,
              })}
            </p>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void openResize(pool, pool.rightSizeTarget ?? pool.assigned)}
            >
              {t('right_size_action', { assigned: pool.assigned })}
            </Button>
          </AlertDescription>
        </Alert>
      ))}

      <section id="licence-tiers" aria-label={t('licence_tiers_title')} className="space-y-4">
        {licencePlansLoading ? (
          <output className="flex items-center justify-center py-8">
            <Loader2 className="size-6 animate-spin text-muted-foreground" aria-hidden="true" />
            <span className="sr-only">{t('licence_tiers_loading')}</span>
          </output>
        ) : licencePlansError ? (
          <div
            role="alert"
            className="flex flex-col items-start gap-3 rounded-lg border border-destructive/40 bg-destructive/5 p-4"
          >
            <p className="text-sm font-medium text-destructive">{t('licence_tiers_error')}</p>
            <Button variant="outline" size="sm" onClick={() => void refetchLicencePlans()}>
              {t('licence_tiers_retry')}
            </Button>
          </div>
        ) : (
          <ul className="grid grid-cols-1 gap-4 md:grid-cols-3">
            {(licencePlans ?? []).map((plan) => {
              const pool = poolFor(plan.key);
              const target = quantityFor(plan.key);
              const actions = tierCardAction({
                live: !!pool,
                held: heldPlanKeys.includes(plan.key),
                livePoolCount: pools.length,
              });
              const resizeReason = pool?.overAssigned
                ? t('change_seats_blocked')
                : pool?.cancelAtPeriodEnd
                  ? t('change_seats_cancelling')
                  : pool?.pendingPlanKey
                    ? t('move_tier_blocked_pending_tier', {
                        date: pool.currentPeriodEnd
                          ? formatDate(pool.currentPeriodEnd, locale)
                          : '',
                      })
                    : target < (pool?.assigned ?? 0)
                      ? t('change_seats_below_assigned', { assigned: pool?.assigned ?? 0 })
                      : pool?.total === target
                        ? t('change_seats_current')
                        : null;
              const changeButton = (
                <Button
                  type="button"
                  className="w-full aria-disabled:cursor-not-allowed aria-disabled:opacity-50 aria-disabled:hover:bg-primary"
                  aria-disabled={resizeReason || resizing ? 'true' : undefined}
                  onClick={(event) => {
                    event.preventDefault();
                    if (!pool || resizeReason || resizing) return;
                    void openResize(pool, target);
                  }}
                >
                  {resizing && resizePool?.id === pool?.id ? (
                    <Loader2 className="size-4 mr-2 animate-spin" />
                  ) : null}
                  {t('change_seats')}
                </Button>
              );

              // A tier with no row takes a move from the one live pool, and it is
              // buyable too: a second pool on another tier is allowed. A held
              // tier is a re-buy only, because the server refuses a move onto it.
              const moveSource = actions.move
                ? pools.find((candidate) => candidate.planKey !== plan.key)
                : undefined;
              // The scheduled move that names this tier as its target: the move
              // action is blocked until its source keeps the current tier, and
              // the checkout guard refuses a second pool on the same target.
              const pendingTargetPool = pools.find(
                (candidate) => candidate.pendingPlanKey === plan.key,
              );
              const pendingTarget = pendingTargetPool !== undefined;
              const pendingTierReason = pendingTarget
                ? t('move_tier_blocked_pending_tier', {
                    date: pendingTargetPool.currentPeriodEnd
                      ? formatDate(pendingTargetPool.currentPeriodEnd, locale)
                      : '',
                  })
                : null;
              const moveBlocker = moveSource
                ? moveSource.overAssigned
                  ? t('move_tier_blocked_over_assigned')
                  : moveSource.cancelAtPeriodEnd
                    ? t('move_tier_blocked_cancelling')
                    : moveSource.pendingQuantity != null
                      ? t('move_tier_blocked_pending_seats', {
                          quantity: moveSource.pendingQuantity,
                          date: moveSource.pendingQuantityAt
                            ? formatDate(moveSource.pendingQuantityAt, locale)
                            : '',
                        })
                      : moveSource.pendingPlanKey
                        ? t('move_tier_blocked_pending_tier', {
                            date: moveSource.currentPeriodEnd
                              ? formatDate(moveSource.currentPeriodEnd, locale)
                              : '',
                          })
                        : null
                : null;
              const releaseLabel =
                pool?.pendingQuantity != null ? t('keep_current_seats') : t('keep_current_tier');
              const moveButton = (
                <Button
                  type="button"
                  className="w-full aria-disabled:cursor-not-allowed aria-disabled:opacity-50 aria-disabled:hover:bg-primary"
                  aria-disabled={moveBlocker || movingTier ? 'true' : undefined}
                  onClick={(event) => {
                    event.preventDefault();
                    if (!moveSource || moveBlocker || movingTier) return;
                    void openTierMove(moveSource, plan);
                  }}
                >
                  {movingTier && tierMove?.pool.id === moveSource?.id ? (
                    <Loader2 className="size-4 mr-2 animate-spin" />
                  ) : null}
                  {t('move_seats_here')}
                </Button>
              );
              // Buying a second pool on another tier stays available next to a
              // move. The pending-target checkout guard is the only rule that
              // refuses it, so it is disabled with the same reason instead of a
              // button that fails on the server.
              const buyButton = (
                <Button
                  className="w-full aria-disabled:cursor-not-allowed aria-disabled:opacity-50 aria-disabled:hover:bg-primary"
                  aria-disabled={pendingTarget || buyingPlan !== null ? 'true' : undefined}
                  onClick={(event) => {
                    event.preventDefault();
                    if (pendingTarget || buyingPlan !== null) return;
                    void handleBuy(plan);
                  }}
                  disabled={buyingPlan !== null}
                >
                  {buyingPlan === plan.key && <Loader2 className="size-4 mr-2 animate-spin" />}
                  {t('buy_seats')}
                </Button>
              );

              return (
                <li key={plan.key} className="rounded-lg border border-border p-4">
                  <h3 className="font-semibold">{plan.name}</h3>
                  <dl className="mt-3 space-y-2">
                    <div className="flex items-baseline justify-between gap-4">
                      <dt className="text-sm text-muted-foreground">{t('price_per_seat')}</dt>
                      <dd className="font-mono text-sm tabular-nums">
                        {formatPlanPrice(plan, locale)}
                      </dd>
                    </div>
                    {Object.entries(plan.limits).map(([limitKey, value]) => (
                      <div key={limitKey} className="flex items-baseline justify-between gap-4">
                        <dt className="text-sm text-muted-foreground">
                          {t.has(`quota_${limitKey}`) ? t(`quota_${limitKey}`) : limitKey}
                        </dt>
                        <dd className="font-mono text-sm tabular-nums">
                          {formatLimitValue(value, locale)}
                        </dd>
                      </div>
                    ))}
                  </dl>

                  {canBillSeats ? (
                    <div className="mt-4 space-y-3 border-t border-border pt-4">
                      <div className="flex items-end justify-between gap-3">
                        <div className="flex flex-col gap-1">
                          <label
                            htmlFor={`seat-quantity-${plan.key}`}
                            className="text-xs font-medium"
                          >
                            {t('quantity_label')}
                          </label>
                          <Input
                            id={`seat-quantity-${plan.key}`}
                            type="number"
                            inputMode="numeric"
                            min={1}
                            value={target}
                            onChange={(event) => {
                              const next = Number.parseInt(event.target.value, 10);
                              setQuantities((previous) => ({
                                ...previous,
                                [plan.key]: Number.isFinite(next) && next > 0 ? next : 1,
                              }));
                            }}
                            disabled={buyingPlan !== null || resizing}
                            className="w-20"
                          />
                        </div>
                        <p className="text-sm">
                          <span className="text-muted-foreground">{t('total_label')} </span>
                          <span className="font-medium tabular-nums">
                            {formatTotal(plan, target)}
                          </span>
                        </p>
                      </div>

                      {pool ? (
                        <>
                          <p className="text-xs font-medium text-muted-foreground">
                            {t('current_tier')}
                          </p>
                          <div className="flex items-baseline justify-between gap-4">
                            <span className="text-xs text-muted-foreground">
                              {t('usage_pool_month')}
                            </span>
                            <span className="font-mono text-sm tabular-nums">
                              {new Intl.NumberFormat(locale).format(pool.windows.month.used)} /{' '}
                              {formatUsageLimit(pool.windows.month.limit, locale)}
                            </span>
                          </div>
                          {pool.binding === 'session' || pool.binding === 'week' ? (
                            <div className="flex items-baseline justify-between gap-4">
                              <span className="text-xs text-muted-foreground">
                                {t.has(`usage_pool_${pool.binding}`)
                                  ? t(`usage_pool_${pool.binding}`)
                                  : pool.binding}
                              </span>
                              <span className="font-mono text-sm tabular-nums">
                                {new Intl.NumberFormat(locale).format(
                                  pool.windows[pool.binding].used,
                                )}{' '}
                                / {formatUsageLimit(pool.windows[pool.binding].limit, locale)}
                              </span>
                            </div>
                          ) : null}
                          {resizeReason ? (
                            <Tooltip>
                              <TooltipTrigger asChild>{changeButton}</TooltipTrigger>
                              <TooltipContent>{resizeReason}</TooltipContent>
                            </Tooltip>
                          ) : (
                            changeButton
                          )}
                          {pool.pendingQuantity != null || pool.pendingPlanKey ? (
                            // The release action sits once, on the tier the
                            // manager keeps: the target card only names the date.
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="w-full"
                              disabled={releasingSchedule !== null}
                              onClick={() => void handleReleaseSchedule(pool)}
                            >
                              {releasingSchedule === pool.id && (
                                <Loader2 className="size-4 mr-2 animate-spin" />
                              )}
                              {releaseLabel}
                            </Button>
                          ) : null}
                        </>
                      ) : (
                        <div className="space-y-2">
                          {moveSource ? (
                            moveBlocker ? (
                              <Tooltip>
                                <TooltipTrigger asChild>{moveButton}</TooltipTrigger>
                                <TooltipContent>{moveBlocker}</TooltipContent>
                              </Tooltip>
                            ) : (
                              moveButton
                            )
                          ) : null}
                          {actions.buy ? (
                            pendingTierReason ? (
                              <Tooltip>
                                <TooltipTrigger asChild>{buyButton}</TooltipTrigger>
                                <TooltipContent>{pendingTierReason}</TooltipContent>
                              </Tooltip>
                            ) : (
                              buyButton
                            )
                          ) : null}
                          {pendingTargetPool ? (
                            <p className="text-xs text-muted-foreground">
                              {t('move_tier_scheduled', {
                                date: pendingTargetPool.currentPeriodEnd
                                  ? formatDate(pendingTargetPool.currentPeriodEnd, locale)
                                  : '',
                              })}
                            </p>
                          ) : null}
                        </div>
                      )}
                    </div>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {loading ? (
        <div className="flex items-center justify-center py-12">
          <Loader2 className="size-8 animate-spin text-muted-foreground" />
        </div>
      ) : (
        <>
          <Card>
            <CardHeader>
              <CardTitle>{t('pools_title')}</CardTitle>
              <CardDescription>{t('pools_desc')}</CardDescription>
            </CardHeader>
            <CardContent>
              {pools.length === 0 ? (
                <p className="text-sm text-muted-foreground py-4 text-center">{t('no_pools')}</p>
              ) : (
                <SeatPoolsTable
                  pools={pools.map((pool) => ({
                    ...pool,
                    planLabel: planName(pool.planKey),
                  }))}
                />
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>{t('assignments_title')}</CardTitle>
              <CardDescription>{t('assignments_desc')}</CardDescription>
            </CardHeader>
            <CardContent>
              {assignments.length === 0 ? (
                <p className="text-sm text-muted-foreground py-4 text-center">
                  {t('no_assignments')}
                </p>
              ) : (
                <Table
                  aria-label={t('assignments_title')}
                  containerClassName={FOCUS_RING}
                  containerProps={{
                    tabIndex: 0,
                    role: 'region',
                    'aria-label': t('assignments_title'),
                  }}
                >
                  <TableHeader>
                    <TableRow>
                      <TableHead scope="col">{t('member_column')}</TableHead>
                      <TableHead scope="col">{t('plan_column')}</TableHead>
                      <TableHead scope="col" className="text-right">
                        {t('usage_period_column', { unit: usageUnit })}
                      </TableHead>
                      <TableHead scope="col" className="text-right">
                        {t('usage_quota_column')}
                      </TableHead>
                      <TableHead scope="col">{t('assigned_since_column')}</TableHead>
                      {canManageSeats ? (
                        <TableHead scope="col" className="text-right">
                          {t('actions_column')}
                        </TableHead>
                      ) : null}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {assignments.map((a) => (
                      <TableRow key={a.id}>
                        <TableCell>
                          <div className="flex items-center gap-2">
                            <UserCheck className="size-4 text-muted-foreground" />
                            <span>{a.userFullName || a.userEmail || a.userId}</span>
                          </div>
                        </TableCell>
                        <TableCell>{planName(a.planKey)}</TableCell>
                        <TableCell className="text-right tabular-nums">
                          {new Intl.NumberFormat(locale).format(a.tokensThisPeriod)}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {formatLimitValue(a.quota ?? undefined, locale)}
                        </TableCell>
                        <TableCell className="text-muted-foreground text-sm">
                          {formatDate(a.assignedAt, locale)}
                        </TableCell>
                        {canManageSeats ? (
                          <TableCell className="text-right">
                            <Button
                              variant="ghost"
                              size="icon"
                              aria-label={t('release_seat')}
                              onClick={() => handleUnassign(a.id)}
                              disabled={unassigning === a.id}
                            >
                              {unassigning === a.id ? (
                                <Loader2 className="size-4 animate-spin" />
                              ) : (
                                <Trash2 className="size-4 text-destructive" />
                              )}
                            </Button>
                          </TableCell>
                        ) : null}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </>
      )}

      <PlanChangeDialog
        open={resizePool !== null}
        state={resizePreview}
        title={t('right_size_title')}
        description={t('right_size_desc', {
          plan: resizePool ? planName(resizePool.planKey) : '',
        })}
        rows={[
          {
            label: t('right_size_current'),
            value: String(resizePool?.quantity ?? 0),
          },
          {
            label: t('right_size_target'),
            value: String(resizeTarget),
          },
        ]}
        replacedPlanName=""
        settlement="seats"
        confirmLabel={
          resizeTarget > (resizePool?.quantity ?? 0)
            ? t('right_size_confirm_increase')
            : t('right_size_confirm_decrease')
        }
        applying={resizing}
        onOpenChange={(open) => {
          if (open || resizing) return;
          setResizePool(null);
          setResizePreview(null);
        }}
        onConfirm={() => void confirmResize()}
        onRetry={() => {
          if (resizePool) void openResize(resizePool, resizeTarget);
        }}
        onKeepCurrentPlan={() => {
          setResizePool(null);
          setResizePreview(null);
        }}
      />

      <PlanChangeDialog
        open={tierMove !== null}
        state={tierPreview}
        title={t('move_tier_title')}
        description={t('move_tier_desc')}
        rows={[
          {
            label: t('move_tier_from'),
            value: tierMove ? planName(tierMove.pool.planKey) : '',
          },
          { label: t('move_tier_to'), value: tierMove?.plan.name ?? '' },
          {
            label: t('move_tier_quota'),
            value: formatLimitValue(tierMove?.plan.limits[AI_TOKENS_LIMIT_KEY], locale),
          },
        ]}
        replacedPlanName=""
        keptPlanName={tierMove ? planName(tierMove.pool.planKey) : ''}
        settlement="plan"
        confirmLabel={t('move_tier_confirm')}
        applying={movingTier}
        onOpenChange={(open) => {
          if (open || movingTier) return;
          setTierMove(null);
          setTierPreview(null);
        }}
        onConfirm={() => void confirmTierMove()}
        onRetry={() => {
          if (tierMove) void openTierMove(tierMove.pool, tierMove.plan);
        }}
        onKeepCurrentPlan={() => {
          setTierMove(null);
          setTierPreview(null);
        }}
      />
    </div>
  );
}
