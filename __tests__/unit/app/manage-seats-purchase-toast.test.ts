import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The reconcile answer decides whether the seats page may claim a purchase
 * (#1511 PR3). A pending reconcile must not toast, must keep the page query so
 * a reload retries, and must not navigate.
 *
 * This is a source check, not a render test: the page needs the router, the
 * auth provider and a query client, which the unit environment cannot render it
 * under.
 */
const PAGE = path.join(process.cwd(), 'apps/web/src/app/(frontend)/manage/seats/page.tsx');

describe('manage seats purchase toast', () => {
  it('keeps a pending reconcile pending instead of suggesting a purchase', () => {
    const source = readFileSync(PAGE, 'utf8');

    expect(source).toContain('activated = reconciled.activated;');

    const guard = source.indexOf('if (!activated) {');
    const toastAt = source.indexOf("toast.success(t('purchase_success'))");
    // The refund branch also clears the query; the successful branch is last.
    const replaceAt = source.lastIndexOf("router.replace('/manage/seats')");

    expect(guard, 'the page branches on the reconcile answer').toBeGreaterThan(-1);
    expect(toastAt, 'the success toast follows the branch').toBeGreaterThan(guard);
    expect(replaceAt, 'the query clears only after a confirmed purchase').toBeGreaterThan(toastAt);

    const branch = source.slice(guard, toastAt);
    expect(branch).toContain("setPurchaseNotice('pending')");
    expect(branch).toContain('return;');
  });

  it('names a paid seat change from the reconcile answer, not a generic purchase', () => {
    const source = readFileSync(PAGE, 'utf8');

    // The hosted return has no `purchased` query; the reconcile response says
    // what the session paid for (#1511 PR4).
    expect(source).toContain('reconciledKind = reconciled.kind;');
    expect(source).toContain("reconciledKind === 'seat_quantity'");
    expect(source).toContain("toast.success(t('right_size_success'))");
  });

  it('keeps a refunded-but-not-refundable charge out of the success path', () => {
    const source = readFileSync(PAGE, 'utf8');

    expect(source).toContain('refundFailed = reconciled.refundFailed === true;');
    const failedBranch = source.indexOf('if (refundFailed) {');
    const pendingBranch = source.indexOf('if (!activated) {');
    expect(failedBranch).toBeGreaterThan(-1);
    expect(failedBranch).toBeLessThan(pendingBranch);
    expect(source).toContain("setPurchaseNotice('refund_failed')");
  });
});
