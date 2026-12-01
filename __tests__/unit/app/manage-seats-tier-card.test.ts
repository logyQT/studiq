import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import en from '@/i18n/messages/en.json';
import pl from '@/i18n/messages/pl.json';

/**
 * The tier cards on `/manage/seats` (#1511 PR5). A scheduled tier move blocks
 * the seat-count control, so its reason must reach that control; the release
 * action appears once, on the tier the manager keeps; and the target tier is
 * read from the held set, so a cancelled row is a re-buy and not a move the API
 * refuses.
 *
 * This is a source check, not a render test: the page needs the router, the auth
 * provider and a query client, which the unit environment cannot render it under
 * (the same reason `manage-seats-purchase-toast.test.ts` reads the source).
 */
const PAGE = path.join(process.cwd(), 'apps/web/src/app/(frontend)/manage/seats/page.tsx');

function pageSource(): string {
  return readFileSync(PAGE, 'utf8');
}

describe('manage seats tier cards', () => {
  it('states the scheduled tier move as the reason the seat count cannot change', () => {
    const source = pageSource();
    const start = source.indexOf('const resizeReason =');
    const end = source.indexOf('const changeButton =');
    expect(start, 'the resize reason is computed').toBeGreaterThan(-1);
    expect(end, 'the reason precedes the change button').toBeGreaterThan(start);

    const reason = source.slice(start, end);
    // Without this arm the control stays enabled, the preview API answers
    // CONFLICT, and the dialog opens into "preview failed".
    expect(reason).toContain('pool?.pendingPlanKey');
    expect(reason).toContain("t('move_tier_blocked_pending_tier'");
    expect(reason).toContain('pool.currentPeriodEnd');
  });

  it('renders the release action once, on the tier the manager keeps', () => {
    const source = pageSource();

    expect(source.match(/handleReleaseSchedule\(pool\)/g)).toHaveLength(1);
    expect(source).not.toContain('handleReleaseSchedule(moveSource)');
    // The target card keeps the date note; a second identical button there would
    // name the same release twice.
    expect(source.match(/\{releaseLabel\}/g)).toHaveLength(1);
  });

  it('offers the move and the buy from the held set, not from a live pool alone', () => {
    const source = pageSource();

    expect(source).toContain('const actions = tierCardAction({');
    expect(source).toContain('held: heldPlanKeys.includes(plan.key)');
    expect(source).toContain('livePoolCount: pools.length');
    expect(source).toContain('const moveSource = actions.move');
    expect(source).toContain('{actions.buy ?');
  });

  it('disables the buy on a pending target instead of letting the guard refuse it', () => {
    const source = pageSource();

    expect(source).toContain('candidate.pendingPlanKey === plan.key');
    expect(source).toContain('aria-disabled={pendingTarget || buyingPlan !== null');
    expect(source).toContain('if (pendingTarget || buyingPlan !== null) return;');
    expect(source).toMatch(/pendingTierReason \? \(\s*<Tooltip>/);
  });

  it('keeps the from/to rows and drops their restatement from the dialog description', () => {
    const source = pageSource();

    expect(source).toContain("label: t('move_tier_from')");
    expect(source).toContain("label: t('move_tier_to')");
    expect(source).not.toContain("description={t('move_tier_desc', {");
    for (const locale of [en, pl]) {
      const copy = locale.ManageSeatsPage.move_tier_desc;
      expect(copy).not.toContain('{from}');
      expect(copy).not.toContain('{to}');
    }
  });
});
