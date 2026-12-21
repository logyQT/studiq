import {
  BRAND_TOKEN_NAMES,
  buildRootPaletteCss,
  DEFAULT_PRIMARY_HEX,
  generatePalette,
  hexToOklch,
  resolveEffectiveSeeds,
  type BrandingSeeds,
} from '@studiq/palette';
import { describe, expect, it } from 'vitest';

function srgbToLinear(channel: number): number {
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}

function hexLuminance(hex: string): number {
  const r = srgbToLinear(parseInt(hex.slice(1, 3), 16) / 255);
  const g = srgbToLinear(parseInt(hex.slice(3, 5), 16) / 255);
  const b = srgbToLinear(parseInt(hex.slice(5, 7), 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const la = hexLuminance(a);
  const lb = hexLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function hueHex(hue: number, saturation = 0.85, lightness = 0.45): string {
  // HSL to hex helper for the sweep; exact hue conversion does not matter.
  const c = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = lightness - c / 2;
  let rgb: [number, number, number];
  if (hue < 60) rgb = [c, x, 0];
  else if (hue < 120) rgb = [x, c, 0];
  else if (hue < 180) rgb = [0, c, x];
  else if (hue < 240) rgb = [0, x, c];
  else if (hue < 300) rgb = [x, 0, c];
  else rgb = [c, 0, x];
  return `#${rgb
    .map((channel) =>
      Math.round((channel + m) * 255)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`.toUpperCase();
}

describe('generatePalette', () => {
  it('returns complete light and dark token maps with deterministic output', () => {
    const seeds: BrandingSeeds = { primary: '#1244CB', background: '#FAF5EB', accent: '#C1EC16' };
    const first = generatePalette(seeds);
    const second = generatePalette(seeds);

    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(second).toEqual(first);
    expect(Object.keys(first.palette.light)).toEqual([...BRAND_TOKEN_NAMES]);
    expect(Object.keys(first.palette.dark)).toEqual([...BRAND_TOKEN_NAMES]);
    expect(Object.keys(first.palette.lightHex)).toEqual([...BRAND_TOKEN_NAMES]);
    for (const token of BRAND_TOKEN_NAMES) {
      expect(first.palette.light[token]).toMatch(/^oklch\(/);
      expect(first.palette.lightHex[token]).toMatch(/^#[0-9A-F]{6}$/);
    }
  });

  it('derives the accent from the primary hue when accent is omitted', () => {
    const result = generatePalette({ primary: '#1244CB', background: null, accent: null });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.effectiveSeeds.derivedAccent).toBe(true);
    const primaryHue = hexToOklch('#1244CB').h;
    const accentHue = hexToOklch(result.effectiveSeeds.accent).h;
    const distance = Math.abs(primaryHue - accentHue);
    expect(Math.min(distance, 360 - distance)).toBeGreaterThan(90);
    expect(result.effectiveSeeds.background).toBeNull();
  });

  it('fits primary lightness until it clears the contrast floor', () => {
    for (const primary of ['#FFFF00', '#000000', '#FFFFFF', '#777777', '#00FF00']) {
      const result = generatePalette({ primary, background: null, accent: null });
      expect(result.ok, `primary ${primary}`).toBe(true);
      if (!result.ok) continue;
      for (const mode of ['light', 'dark'] as const) {
        const hex = result.palette[`${mode}Hex`];
        expect(
          contrast(hex.primary, hex.background),
          `${primary} ${mode} primary/background`,
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          contrast(hex.primary, hex.card),
          `${primary} ${mode} primary/card`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('keeps every contrast floor across the hue wheel and chroma range', () => {
    for (let hue = 0; hue < 360; hue += 30) {
      for (const saturation of [0, 0.35, 0.9]) {
        for (const lightness of [0.2, 0.5, 0.85]) {
          const primary = hueHex(hue, saturation, lightness);
          const background = hueHex((hue + 140) % 360, saturation, (lightness + 0.4) % 1);
          for (const seeds of [
            { primary, background: null, accent: null },
            { primary, background, accent: null },
          ] satisfies BrandingSeeds[]) {
            const result = generatePalette(seeds);
            expect(result.ok, JSON.stringify(seeds)).toBe(true);
            if (!result.ok) continue;
            for (const mode of ['light', 'dark'] as const) {
              const hex = result.palette[`${mode}Hex`];
              const label = JSON.stringify({ seeds, mode });
              expect(
                contrast(hex.foreground, hex.background),
                `${label} foreground/bg`,
              ).toBeGreaterThanOrEqual(4.5);
              expect(
                contrast(hex.foreground, hex.card),
                `${label} foreground/card`,
              ).toBeGreaterThanOrEqual(4.5);
              expect(
                contrast(hex['muted-foreground'], hex.background),
                `${label} muted/bg`,
              ).toBeGreaterThanOrEqual(4.5);
              expect(
                contrast(hex['muted-foreground'], hex.card),
                `${label} muted/card`,
              ).toBeGreaterThanOrEqual(4.5);
              expect(
                contrast(hex['primary-foreground'], hex.primary),
                `${label} primary foreground`,
              ).toBeGreaterThanOrEqual(4.5);
              expect(
                contrast(hex['signal-foreground'], hex.signal),
                `${label} signal foreground`,
              ).toBeGreaterThanOrEqual(4.5);
              expect(
                contrast(hex.input, hex.background),
                `${label} input/bg`,
              ).toBeGreaterThanOrEqual(3);
              expect(contrast(hex.input, hex.card), `${label} input/card`).toBeGreaterThanOrEqual(
                3,
              );
              for (const chart of [
                'chart-1',
                'chart-2',
                'chart-3',
                'chart-4',
                'chart-5',
                'chart-6',
              ] as const) {
                expect(contrast(hex[chart], hex.card), `${label} ${chart}`).toBeGreaterThanOrEqual(
                  3,
                );
              }
            }
          }
        }
      }
    }
  });

  it('keeps the derived accent foreground readable for low-lightness primaries', () => {
    for (const primary of ['#2E2705', '#1F1D14', '#605939']) {
      const result = generatePalette({ primary, background: null, accent: null });
      expect(result.ok, primary).toBe(true);
      if (!result.ok) continue;
      for (const mode of ['light', 'dark'] as const) {
        const hex = result.palette[`${mode}Hex`];
        expect(
          contrast(hex['signal-foreground'], hex.signal),
          `${primary} ${mode} signal foreground`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('resolves malformed stored seeds to safe defaults instead of throwing', () => {
    const effective = resolveEffectiveSeeds({
      primary: 'not-a-colour',
      background: '#XYZXYZ',
      accent: 'purple',
    });
    expect(effective.primary).toBe(DEFAULT_PRIMARY_HEX);
    expect(effective.background).toBeNull();
    expect(effective.derivedAccent).toBe(true);
    expect(effective.accent).toMatch(/^#[0-9A-F]{6}$/);
  });

  it('rejects an accent too close to the primary', () => {
    const result = generatePalette({ primary: '#1244CB', background: null, accent: '#1244CB' });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors).toContainEqual({
      field: 'brandAccentColor',
      code: 'ACCENT_TOO_CLOSE_TO_PRIMARY',
    });
  });

  it('rejects an accent too close to the background', () => {
    const result = generatePalette({ primary: '#1244CB', background: null, accent: '#F3F0E8' });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors).toContainEqual({
      field: 'brandAccentColor',
      code: 'ACCENT_TOO_CLOSE_TO_BACKGROUND',
    });
  });

  it('rejects malformed hex values', () => {
    const result = generatePalette({ primary: 'blue', background: null, accent: null });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors).toContainEqual({ field: 'brandColor', code: 'INVALID_COLOR' });
  });

  it('keeps default seeds readable', () => {
    const result = generatePalette({ primary: null, background: null, accent: null });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    for (const mode of ['light', 'dark'] as const) {
      const hex = result.palette[`${mode}Hex`];
      expect(contrast(hex.primary, hex.background)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(hex.foreground, hex.background)).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe('palette CSS builders', () => {
  it('scopes root variables to the org id', () => {
    const result = generatePalette({ primary: '#1244CB', background: null, accent: null });
    if (!result.ok) throw new Error('expected default palette');
    const css = buildRootPaletteCss(result.palette, 'org-1');
    expect(css).toContain(':root[data-route-surface="app"][data-brand-org="org-1"]{');
    expect(css).toContain(
      '@media not print{:root.dark[data-route-surface="app"][data-brand-org="org-1"]{',
    );
    expect(css).toContain('--primary:');
    expect(css).toContain('--app-surface-ramp:linear-gradient(');
    expect(css).not.toContain('<');
  });

  it('neutralises unsafe org ids', () => {
    const result = generatePalette({ primary: '#1244CB', background: null, accent: null });
    if (!result.ok) throw new Error('expected default palette');
    expect(buildRootPaletteCss(result.palette, '"><script>')).not.toContain('<');
    expect(buildRootPaletteCss(result.palette, '"><script>')).not.toContain('brand-org=""');
  });
});
