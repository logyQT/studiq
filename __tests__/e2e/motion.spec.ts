import { expect, type Locator, test } from '@playwright/test';

/**
 * DESIGN.md §Motion: "Everything respects `prefers-reduced-motion: reduce`, which
 * drops decorative movement and keeps changes instant. A transform that carries
 * state, such as the burger's X, snaps to its final form; dropping it would hide
 * the state."
 *
 * Radix, vaul and sonner own the entry animations of their layers, so the app can
 * only override them from CSS (`globals.css`, the reduced-motion block). This spec
 * measures a real Radix layer twice: once with the preference, where its animation
 * must be effectively zero and its transform final, and once without, where the
 * same layer must still carry a visible animation. Without the guard the reduced
 * run reports the same non-zero duration as the control; without the control the
 * first assertion would pass on an app that no longer animates anything.
 */

const SELECT = /Język: Polski/;

/** The layer Radix animates in: `SelectContent` slides and zooms on open. */
const LAYER = '[data-slot="select-content"]';

function seconds(value: string): number {
  return value.endsWith('ms') ? Number.parseFloat(value) / 1000 : Number.parseFloat(value);
}

/** The layer's declared animation is a style, so it stays readable after the run. */
async function measure(layer: Locator) {
  return layer.evaluate((el) => {
    const style = getComputedStyle(el);
    return {
      duration: style.animationDuration,
      timing: style.animationTimingFunction,
      transform: style.transform,
      opacity: style.opacity,
    };
  });
}

test.describe('reduced motion', () => {
  test.use({ reducedMotion: 'reduce' });

  test('a Radix layer opens with no animation and its final transform', async ({ page }) => {
    await page.goto('/pricing');
    await page.locator('footer').getByRole('combobox', { name: SELECT }).click();
    const layer = page.locator(LAYER);
    await expect(layer).toBeVisible();

    const motion = await measure(layer);
    expect(seconds(motion.duration), `animation-duration was ${motion.duration}`).toBeLessThan(
      0.001,
    );
    // Final state: no scale, no offset, fully opaque.
    expect(['none', 'matrix(1, 0, 0, 1, 0, 0)'], `transform was ${motion.transform}`).toContain(
      motion.transform,
    );
    expect(motion.opacity).toBe('1');
  });
});

test.describe('normal motion', () => {
  test('the same layer still animates in', async ({ page }) => {
    await page.goto('/pricing');
    await page.locator('footer').getByRole('combobox', { name: SELECT }).click();
    const layer = page.locator(LAYER);
    await expect(layer).toBeVisible();

    const motion = await measure(layer);
    expect(seconds(motion.duration), `animation-duration was ${motion.duration}`).toBeGreaterThan(
      0,
    );
    // DESIGN.md §Motion: one curve for everything, the entry layers included.
    expect(motion.timing).toBe('cubic-bezier(0.2, 0, 0, 1)');
  });
});

/**
 * The burger is the one control whose open state is a transform: its outer bars
 * travel to the middle and cross into an X. DESIGN.md §Motion drops decorative
 * movement under the preference, but this transform carries the state the
 * visitor needs to see — the control is "close" now — so it must land on the X.
 * A reduced run that resets the travel instead leaves two horizontal bars, and
 * the visitor gets a dead-looking burger where the close control should be.
 */
test.describe('reduced motion: the burger opens into its X', () => {
  test.use({ reducedMotion: 'reduce', viewport: { width: 390, height: 844 } });

  test('the open trigger renders a diagonal bar, not a horizontal one', async ({ page }) => {
    await page.goto('/');
    const trigger = page.locator('header[data-top-bar="marketing"] button[aria-expanded]');
    await trigger.click();
    await expect(page.locator('#mobile-nav-panel')).toBeVisible();
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');

    // A bar is `w-5` (20px) by `h-0.5` (2px). Horizontal, its box is 20×2; at 45°
    // it is about 15.6×15.6, so a height above the bar's own 2px proves the cross.
    const topBar = trigger.locator('span[aria-hidden="true"] > span').first();
    const top = await topBar.boundingBox();
    expect(top, 'the top bar has a layout box').not.toBeNull();
    expect(top?.height, 'the top bar renders diagonally').toBeGreaterThan(10);
    expect(top?.width, 'the top bar turned off the horizontal').toBeLessThan(20);

    // The other half of the fix: the X lands without travelling. Without
    // `motion-reduce:transition-none` on `BAR`, this property animates again.
    const transition = await topBar.evaluate((el) => getComputedStyle(el).transitionProperty);
    expect(transition, 'the bars do not animate under the preference').toBe('none');
  });
});
