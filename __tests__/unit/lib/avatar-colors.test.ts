import { describe, expect, it } from 'vitest';
import { getAvatarColors } from '@/lib/color-utils';

const INK = '#0C101A';
const PAPER = '#FAF5EB';
const HEX = /^#[0-9a-f]{6}$/i;

function relativeLuminance(hex: string): number {
  const value = Number.parseInt(hex.slice(1), 16);
  const channels = [(value >> 16) & 255, (value >> 8) & 255, value & 255];
  const linear = channels.map((channel) => {
    const scaled = channel / 255;
    return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * linear[0]! + 0.7152 * linear[1]! + 0.0722 * linear[2]!;
}

function contrastRatio(first: string, second: string): number {
  const a = relativeLuminance(first);
  const b = relativeLuminance(second);
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

describe('getAvatarColors', () => {
  it('is deterministic and returns an opaque fill with ink or paper text', () => {
    for (const seed of ['seed-0', 'seed-2', 'seed-81', 'group-a', 'group-b']) {
      const first = getAvatarColors(seed);
      const second = getAvatarColors(seed);

      expect(second).toEqual(first);
      expect(first.backgroundColor).toMatch(HEX);
      expect([INK, PAPER]).toContain(first.color);
    }
  });

  it('returns the exact expected colours for the best-contrast and darkened branches', () => {
    // Normal branch: best candidate is `to` with ink.
    expect(getAvatarColors('seed-0')).toEqual({ backgroundColor: '#eab308', color: INK });
    // Best contrast is 4.6156...: above 4.5, below a lenient 5.5 threshold.
    expect(getAvatarColors('seed-2')).toEqual({ backgroundColor: '#15803d', color: PAPER });
    // A near-tie where the exact 255-channel scaling decides the winning candidate.
    expect(getAvatarColors('seed-165')).toEqual({ backgroundColor: '#059669', color: INK });
    // Mid-tone fallback: best contrast is 4.3338..., so the fill darkens by 0.9 once.
    expect(getAvatarColors('seed-81')).toEqual({ backgroundColor: '#ad22be', color: PAPER });
  });

  it('keeps at least a 4.5:1 contrast ratio across a broad deterministic seed set', () => {
    for (let index = 0; index < 1000; index += 1) {
      const seed = `contrast-seed-${index}`;
      const { backgroundColor, color } = getAvatarColors(seed);
      const ratio = contrastRatio(backgroundColor, color);

      expect(ratio, `${seed} (${backgroundColor} with ${color})`).toBeGreaterThanOrEqual(4.5);
    }
  });
});
