import { expect, type Locator, test } from '@playwright/test';

/**
 * DESIGN.md §Motion: "Everything respects `prefers-reduced-motion: reduce`, which
 * drops transforms and keeps opacity changes instant."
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
      0.1,
    );
    // DESIGN.md §Motion: one curve for everything, the entry layers included.
    expect(motion.timing).toBe('cubic-bezier(0.2, 0, 0, 1)');
  });
});
