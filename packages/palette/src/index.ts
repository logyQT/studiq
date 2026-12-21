/**
 * Pure brand palette generator shared by the server and the browser.
 *
 * Seeds are `#rrggbb` hex strings. The generator maps them into the fixed
 * lightness ladders from DESIGN.md, clamps every result into sRGB, and returns
 * the complete token maps for light and dark mode. It never emits raw CSS from
 * admin input: only validated hex values enter, and every token is one of the
 * fixed token names below.
 */

export type BrandScheme = 'user' | 'system' | 'light' | 'dark';

export const BRAND_SCHEMES: readonly BrandScheme[] = ['user', 'system', 'light', 'dark'];

export const BRAND_HEX_PATTERN = /^#[0-9A-Fa-f]{6}$/;

export function isBrandScheme(value: unknown): value is BrandScheme {
  return typeof value === 'string' && (BRAND_SCHEMES as readonly string[]).includes(value);
}

export interface BrandingSeeds {
  /** Primary seed (`#rrggbb`), or null for the default cobalt. */
  primary: string | null;
  /** Background seed (`#rrggbb`), or null for the default surface tint. */
  background: string | null;
  /** Accent seed (`#rrggbb`), or null to derive it from the primary hue. */
  accent: string | null;
}

export interface PaletteTokens {
  light: Record<BrandToken, string>;
  dark: Record<BrandToken, string>;
  lightHex: Record<BrandToken, string>;
  darkHex: Record<BrandToken, string>;
}

export const BRAND_TOKEN_NAMES = [
  'background',
  'app-surface-light',
  'app-surface-shade',
  'foreground',
  'card',
  'card-foreground',
  'popover',
  'popover-foreground',
  'primary',
  'primary-foreground',
  'ring',
  'secondary',
  'secondary-foreground',
  'muted',
  'muted-foreground',
  'accent',
  'accent-foreground',
  'destructive',
  'destructive-foreground',
  'success',
  'warning',
  'info',
  'signal',
  'signal-foreground',
  'cobalt-hover',
  'border',
  'input',
  'chart-1',
  'chart-2',
  'chart-3',
  'chart-4',
  'chart-5',
  'chart-6',
  'sidebar',
  'sidebar-foreground',
  'sidebar-primary',
  'sidebar-primary-foreground',
  'sidebar-accent',
  'sidebar-accent-foreground',
  'sidebar-border',
  'sidebar-ring',
] as const;

export type BrandToken = (typeof BRAND_TOKEN_NAMES)[number];

export type BrandingErrorCode =
  'ACCENT_TOO_CLOSE_TO_PRIMARY' | 'ACCENT_TOO_CLOSE_TO_BACKGROUND' | 'INVALID_COLOR';

export interface BrandingError {
  field: 'brandColor' | 'brandBackgroundColor' | 'brandAccentColor';
  code: BrandingErrorCode;
}

export type PaletteResult =
  | { ok: true; palette: PaletteTokens; effectiveSeeds: EffectiveSeeds }
  | { ok: false; errors: BrandingError[] };

export interface EffectiveSeeds {
  primary: string;
  background: string | null;
  accent: string;
  derivedAccent: boolean;
}

export const DEFAULT_PRIMARY_HEX = '#1244CB';
export const DEFAULT_BACKGROUND_HEX = '#FAF5EB';

/** Fixed lightness ladder and chroma caps for the light surfaces. */
const LIGHT_LADDER = {
  background: 0.972,
  card: 0.985,
  secondary: 0.905,
  muted: 0.945,
  surfaceAccent: 0.93,
  border: 0.88,
  input: 0.6,
  foreground: 0.175,
  mutedForeground: 0.47,
  secondaryForeground: 0.45,
} as const;

/** Fixed lightness ladder and chroma caps for the dark surfaces. */
const DARK_LADDER = {
  background: 0.155,
  card: 0.215,
  secondary: 0.265,
  muted: 0.24,
  surfaceAccent: 0.265,
  sidebar: 0.19,
  border: 0.3,
  input: 0.52,
  foreground: 0.96,
  mutedForeground: 0.72,
  secondaryForeground: 0.9,
} as const;

const PRIMARY_LIGHT_BASE = 0.455;
const PRIMARY_DARK_BASE = 0.68;

/** Minimum contrast floors from DESIGN.md. */
const TEXT_CONTRAST = 4.5;
const CONTROL_CONTRAST = 3;

/** Separation floors between seeds after derivation. */
const MIN_PRIMARY_ACCENT_CHROMA_DISTANCE = 0.06;
const MIN_ACCENT_BACKGROUND_DELTA_E = 0.12;

export interface PaletteColor {
  l: number;
  c: number;
  h: number;
  hex: string;
  css: string;
  /** OKLab a/b for separation checks. */
  a: number;
  b: number;
  /** WCAG relative luminance of the sRGB result. */
  luminance: number;
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function srgbToLinear(channel: number): number {
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}

function linearToSrgb(channel: number): number {
  const value = clamp01(channel);
  return value <= 0.0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055;
}

function normalizeHue(hue: number): number {
  const value = hue % 360;
  return value < 0 ? value + 360 : value;
}

/** Convert a `#rrggbb` hex string to OKLCH components (unclamped). */
export function hexToOklch(hex: string): { l: number; c: number; h: number } {
  if (!BRAND_HEX_PATTERN.test(hex)) {
    throw new Error(`Invalid brand colour: ${hex}`);
  }
  const r = srgbToLinear(parseInt(hex.slice(1, 3), 16) / 255);
  const g = srgbToLinear(parseInt(hex.slice(3, 5), 16) / 255);
  const b = srgbToLinear(parseInt(hex.slice(5, 7), 16) / 255);

  const lRoot = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const mRoot = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const sRoot = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);

  const l = 0.2104542553 * lRoot + 0.793617785 * mRoot - 0.0040720468 * sRoot;
  const a = 1.9779984951 * lRoot - 2.428592205 * mRoot + 0.4505937099 * sRoot;
  const bLab = 0.0259040371 * lRoot + 0.7827717662 * mRoot - 0.808675766 * sRoot;

  return { l, c: Math.hypot(a, bLab), h: normalizeHue((Math.atan2(bLab, a) * 180) / Math.PI) };
}

function oklchToLinear(l: number, c: number, h: number): [number, number, number] {
  const radians = (h * Math.PI) / 180;
  const a = c * Math.cos(radians);
  const b = c * Math.sin(radians);

  const lRoot = l + 0.3963377774 * a + 0.2158037573 * b;
  const mRoot = l - 0.1055613458 * a - 0.0638541728 * b;
  const sRoot = l - 0.0894841775 * a - 1.291485548 * b;

  const l3 = lRoot ** 3;
  const m3 = mRoot ** 3;
  const s3 = sRoot ** 3;

  return [
    4.0767416621 * l3 - 3.3077115913 * m3 + 0.2309699292 * s3,
    -1.2684380046 * l3 + 2.6097574011 * m3 - 0.3413193965 * s3,
    -0.0041960863 * l3 - 0.7034186147 * m3 + 1.707614701 * s3,
  ];
}

function isInGamut(linear: [number, number, number]): boolean {
  return linear.every((channel) => channel >= -1e-6 && channel <= 1 + 1e-6);
}

function toHex(linear: [number, number, number]): string {
  const channels = linear.map((channel) =>
    Math.round(clamp01(linearToSrgb(channel)) * 255)
      .toString(16)
      .padStart(2, '0'),
  );
  return `#${channels.join('')}`.toUpperCase();
}

/**
 * Clamp OKLCH into sRGB at fixed lightness and hue, then build the CSS and
 * WCAG views from the same clamped value so they can never disagree.
 */
function makeColor(l: number, c: number, h: number): PaletteColor {
  const lightness = clamp01(l);
  const hue = normalizeHue(h);
  let chroma = Math.max(0, c);
  let linear = oklchToLinear(lightness, chroma, hue);

  if (!isInGamut(linear)) {
    let low = 0;
    let high = chroma;
    for (let i = 0; i < 24; i += 1) {
      const mid = (low + high) / 2;
      if (isInGamut(oklchToLinear(lightness, mid, hue))) low = mid;
      else high = mid;
    }
    chroma = low;
    linear = oklchToLinear(lightness, chroma, hue);
  }

  const radians = (hue * Math.PI) / 180;
  const a = chroma * Math.cos(radians);
  const b = chroma * Math.sin(radians);
  const [r, g, blue] = linear;

  return {
    l: lightness,
    c: chroma,
    h: hue,
    a,
    b,
    hex: toHex(linear),
    css: `oklch(${round(lightness, 3)} ${round(chroma, 3)} ${round(hue, 2)})`,
    luminance: 0.2126 * clamp01(r) + 0.7152 * clamp01(g) + 0.0722 * clamp01(blue),
  };
}

function fromHex(hex: string): PaletteColor {
  const { l, c, h } = hexToOklch(hex);
  return makeColor(l, c, h);
}

export function contrastRatio(a: PaletteColor, b: PaletteColor): number {
  const lighter = Math.max(a.luminance, b.luminance);
  const darker = Math.min(a.luminance, b.luminance);
  return (lighter + 0.05) / (darker + 0.05);
}

export function deltaE(a: PaletteColor, b: PaletteColor): number {
  return Math.hypot(a.l - b.l, a.a - b.a, a.b - b.b);
}

export function chromaDistance(a: PaletteColor, b: PaletteColor): number {
  return Math.hypot(a.a - b.a, a.b - b.b);
}

function pickForeground(fill: PaletteColor, ink: PaletteColor, paper: PaletteColor): PaletteColor {
  return contrastRatio(fill, ink) >= contrastRatio(fill, paper) ? ink : paper;
}

function fitPrimary(seed: PaletteColor, surface: PaletteColor, dark: boolean): PaletteColor {
  const base = dark ? PRIMARY_DARK_BASE : PRIMARY_LIGHT_BASE;
  const step = dark ? 0.01 : -0.01;
  let lightness = base;
  for (let i = 0; i < 45; i += 1) {
    const candidate = makeColor(lightness, seed.c, seed.h);
    if (contrastRatio(candidate, surface) >= TEXT_CONTRAST) return candidate;
    lightness += step;
    if (lightness <= 0.05 || lightness >= 0.98) break;
  }
  return makeColor(dark ? 0.95 : 0.15, seed.c, seed.h);
}

/**
 * Pick a vivid, readable accent for a hue. Lightness is searched because a
 * fixed bright rung only allows high chroma for yellow-green hues; blue and
 * violet have their gamut peak lower down.
 */
/** A small margin above the WCAG floor absorbs hex and rounded-OKLCH rounding. */
const ACCENT_TEXT_CONTRAST = TEXT_CONTRAST + 0.2;

function makeAccent(hue: number, targetChroma: number): PaletteColor {
  const ink = makeColor(0.175, 0.022, 264);
  const paper = makeColor(0.972, 0.014, 85);
  let best = makeColor(0.65, targetChroma, hue);
  let bestScore = -1;
  for (let lightness = 0.6; lightness <= 0.9001; lightness += 0.02) {
    const candidate = makeColor(lightness, targetChroma, hue);
    const readable =
      contrastRatio(candidate, ink) >= ACCENT_TEXT_CONTRAST ||
      contrastRatio(candidate, paper) >= ACCENT_TEXT_CONTRAST;
    if (!readable) continue;
    const score = candidate.c + lightness * 0.001;
    if (score > bestScore) {
      best = candidate;
      bestScore = score;
    }
  }
  return best;
}

function fitChart(
  seedHue: number,
  seedChroma: number,
  lightness: number,
  card: PaletteColor,
): PaletteColor {
  let currentLightness = lightness;
  // Move away from the card lightness until the series mark clears the floor.
  const direction = card.l > 0.5 ? -0.015 : 0.015;
  for (let i = 0; i < 40; i += 1) {
    const candidate = makeColor(currentLightness, seedChroma, seedHue);
    if (contrastRatio(candidate, card) >= CONTROL_CONTRAST) return candidate;
    currentLightness += direction;
  }
  return makeColor(card.l > 0.5 ? 0.15 : 0.9, seedChroma, seedHue);
}

function semanticTokens(): Record<
  'destructive' | 'destructive-foreground' | 'success' | 'warning' | 'chart-6',
  { light: PaletteColor; dark: PaletteColor }
> {
  return {
    destructive: {
      light: makeColor(0.56, 0.185, 27.325),
      dark: makeColor(0.635, 0.18, 27.325),
    },
    'destructive-foreground': {
      light: makeColor(0.972, 0.014, 85),
      dark: makeColor(0.175, 0.022, 264),
    },
    success: {
      light: makeColor(0.505, 0.1, 155),
      dark: makeColor(0.72, 0.13, 155),
    },
    warning: {
      light: makeColor(0.53, 0.1, 75),
      dark: makeColor(0.78, 0.125, 75),
    },
    'chart-6': {
      light: makeColor(0.47, 0.19, 27.325),
      dark: makeColor(0.72, 0.17, 27.325),
    },
  };
}

interface ModePalette {
  tokens: Record<BrandToken, string>;
  hex: Record<BrandToken, string>;
  colors: Record<BrandToken, PaletteColor>;
}

function buildMode(options: {
  dark: boolean;
  primarySeed: PaletteColor;
  backgroundSeed: PaletteColor | null;
  accent: PaletteColor;
  semantic: ReturnType<typeof semanticTokens>;
}): ModePalette {
  const { dark, primarySeed, backgroundSeed, accent, semantic } = options;

  const surfaceHue = backgroundSeed ? backgroundSeed.h : dark ? primarySeed.h : 85;
  const surfaceChroma = backgroundSeed
    ? Math.min(backgroundSeed.c, dark ? 0.04 : 0.02)
    : dark
      ? 0.035
      : 0.014;

  let background: PaletteColor;
  let card: PaletteColor;
  let secondary: PaletteColor;
  let muted: PaletteColor;
  let accentSurface: PaletteColor;
  let sidebar: PaletteColor;
  let border: PaletteColor;
  let input: PaletteColor;
  let foreground: PaletteColor;
  let mutedForeground: PaletteColor;
  let secondaryForeground: PaletteColor;

  if (dark) {
    background = makeColor(DARK_LADDER.background, surfaceChroma, surfaceHue);
    card = makeColor(
      DARK_LADDER.card,
      backgroundSeed ? Math.min(backgroundSeed.c * 0.63, 0.03) : 0.022,
      surfaceHue,
    );
    secondary = makeColor(
      DARK_LADDER.secondary,
      backgroundSeed ? Math.min(backgroundSeed.c * 0.72, 0.034) : 0.025,
      surfaceHue,
    );
    muted = makeColor(
      DARK_LADDER.muted,
      backgroundSeed ? Math.min(backgroundSeed.c * 0.72, 0.034) : 0.025,
      surfaceHue,
    );
    accentSurface = makeColor(
      DARK_LADDER.surfaceAccent,
      backgroundSeed ? Math.min(backgroundSeed.c * 0.8, 0.038) : 0.028,
      surfaceHue,
    );
    sidebar = makeColor(
      DARK_LADDER.sidebar,
      backgroundSeed ? Math.min(backgroundSeed.c * 0.86, 0.04) : 0.03,
      surfaceHue,
    );
    border = makeColor(
      DARK_LADDER.border,
      backgroundSeed ? Math.min(backgroundSeed.c * 0.72, 0.034) : 0.025,
      surfaceHue,
    );
    foreground = makeColor(DARK_LADDER.foreground, 0.006, 85);
    mutedForeground = makeColor(DARK_LADDER.mutedForeground, 0.02, primarySeed.h);
    secondaryForeground = makeColor(DARK_LADDER.secondaryForeground, 0.01, 85);
    input = makeColor(DARK_LADDER.input, 0.025, primarySeed.h);
  } else {
    background = makeColor(LIGHT_LADDER.background, surfaceChroma, surfaceHue);
    card = makeColor(LIGHT_LADDER.card, backgroundSeed ? surfaceChroma * 0.45 : 0.006, surfaceHue);
    secondary = makeColor(
      LIGHT_LADDER.secondary,
      backgroundSeed ? surfaceChroma * 0.86 : 0.012,
      surfaceHue,
    );
    muted = makeColor(
      LIGHT_LADDER.muted,
      backgroundSeed ? Math.min(surfaceChroma * 1.14, 0.02) : 0.014,
      surfaceHue,
    );
    accentSurface = makeColor(
      LIGHT_LADDER.surfaceAccent,
      backgroundSeed ? surfaceChroma * 0.86 : 0.012,
      surfaceHue,
    );
    sidebar = card;
    border = makeColor(
      LIGHT_LADDER.border,
      backgroundSeed ? surfaceChroma * 0.86 : 0.012,
      surfaceHue,
    );
    foreground = makeColor(LIGHT_LADDER.foreground, 0.022, primarySeed.h);
    mutedForeground = makeColor(LIGHT_LADDER.mutedForeground, 0.02, primarySeed.h);
    secondaryForeground = makeColor(LIGHT_LADDER.secondaryForeground, 0.02, primarySeed.h);
    input = makeColor(LIGHT_LADDER.input, 0.02, primarySeed.h);
  }

  const appSurfaceLight = makeColor(
    clamp01(background.l + (dark ? 0.04 : 0.018)),
    background.c * 0.8,
    background.h,
  );
  const appSurfaceShade = makeColor(
    clamp01(background.l - (dark ? 0.04 : 0.058)),
    background.c * 1.05,
    background.h,
  );

  const primary = fitPrimary(primarySeed, background, dark);
  const primaryHover = makeColor(
    clamp01(primary.l + (dark ? -0.06 : 0.105)),
    primary.c * (dark ? 0.92 : 0.93),
    primary.h,
  );
  const primaryForeground = pickForeground(primary, foreground, background);
  const signalForeground = pickForeground(accent, foreground, background);

  const chartHues = [
    primary.h,
    primary.h + 72,
    primary.h + 144,
    primary.h + 216,
    primary.h + 288,
  ] as const;
  const chartChromas = [primary.c, 0.07, 0.104, 0.125, 0.088] as const;
  const chartLightness = dark
    ? ([primary.l, 0.72, 0.76, 0.72, 0.74] as const)
    : ([primary.l, 0.41, 0.425, 0.43, 0.39] as const);

  const map = (primaryColor: PaletteColor): Record<BrandToken, PaletteColor> => ({
    background,
    'app-surface-light': appSurfaceLight,
    'app-surface-shade': appSurfaceShade,
    foreground,
    card,
    'card-foreground': foreground,
    popover: card,
    'popover-foreground': foreground,
    primary: primaryColor,
    'primary-foreground': primaryForeground,
    ring: primaryColor,
    secondary,
    'secondary-foreground': secondaryForeground,
    muted,
    'muted-foreground': mutedForeground,
    accent: accentSurface,
    'accent-foreground': foreground,
    destructive: semantic.destructive[dark ? 'dark' : 'light'],
    'destructive-foreground': semantic['destructive-foreground'][dark ? 'dark' : 'light'],
    success: semantic.success[dark ? 'dark' : 'light'],
    warning: semantic.warning[dark ? 'dark' : 'light'],
    info: primaryColor,
    signal: accent,
    'signal-foreground': signalForeground,
    'cobalt-hover': primaryHover,
    border,
    input,
    sidebar: sidebar,
    'sidebar-foreground': foreground,
    'sidebar-primary': primaryColor,
    'sidebar-primary-foreground': primaryForeground,
    'sidebar-accent': accentSurface,
    'sidebar-accent-foreground': foreground,
    'sidebar-border': border,
    'sidebar-ring': primaryColor,
    'chart-1': primaryColor,
    'chart-2': fitChart(chartHues[1], chartChromas[1], chartLightness[1], card),
    'chart-3': fitChart(chartHues[2], chartChromas[2], chartLightness[2], card),
    'chart-4': fitChart(chartHues[3], chartChromas[3], chartLightness[3], card),
    'chart-5': fitChart(chartHues[4], chartChromas[4], chartLightness[4], card),
    'chart-6': semantic['chart-6'][dark ? 'dark' : 'light'],
  });

  const colors: Record<BrandToken, PaletteColor> = map(primary);
  const tokens: Record<BrandToken, string> = {
    background: colors.background.css,
    'app-surface-light': colors['app-surface-light'].css,
    'app-surface-shade': colors['app-surface-shade'].css,
    foreground: colors.foreground.css,
    card: colors.card.css,
    'card-foreground': colors['card-foreground'].css,
    popover: colors.popover.css,
    'popover-foreground': colors['popover-foreground'].css,
    primary: colors.primary.css,
    'primary-foreground': colors['primary-foreground'].css,
    ring: colors.ring.css,
    secondary: colors.secondary.css,
    'secondary-foreground': colors['secondary-foreground'].css,
    muted: colors.muted.css,
    'muted-foreground': colors['muted-foreground'].css,
    accent: colors.accent.css,
    'accent-foreground': colors['accent-foreground'].css,
    destructive: colors.destructive.css,
    'destructive-foreground': colors['destructive-foreground'].css,
    success: colors.success.css,
    warning: colors.warning.css,
    info: colors.info.css,
    signal: colors.signal.css,
    'signal-foreground': colors['signal-foreground'].css,
    'cobalt-hover': colors['cobalt-hover'].css,
    border: colors.border.css,
    input: colors.input.css,
    'chart-1': colors['chart-1'].css,
    'chart-2': colors['chart-2'].css,
    'chart-3': colors['chart-3'].css,
    'chart-4': colors['chart-4'].css,
    'chart-5': colors['chart-5'].css,
    'chart-6': colors['chart-6'].css,
    sidebar: colors.sidebar.css,
    'sidebar-foreground': colors['sidebar-foreground'].css,
    'sidebar-primary': colors['sidebar-primary'].css,
    'sidebar-primary-foreground': colors['sidebar-primary-foreground'].css,
    'sidebar-accent': colors['sidebar-accent'].css,
    'sidebar-accent-foreground': colors['sidebar-accent-foreground'].css,
    'sidebar-border': colors['sidebar-border'].css,
    'sidebar-ring': colors['sidebar-ring'].css,
  };
  const hex: Record<BrandToken, string> = {
    background: colors.background.hex,
    'app-surface-light': colors['app-surface-light'].hex,
    'app-surface-shade': colors['app-surface-shade'].hex,
    foreground: colors.foreground.hex,
    card: colors.card.hex,
    'card-foreground': colors['card-foreground'].hex,
    popover: colors.popover.hex,
    'popover-foreground': colors['popover-foreground'].hex,
    primary: colors.primary.hex,
    'primary-foreground': colors['primary-foreground'].hex,
    ring: colors.ring.hex,
    secondary: colors.secondary.hex,
    'secondary-foreground': colors['secondary-foreground'].hex,
    muted: colors.muted.hex,
    'muted-foreground': colors['muted-foreground'].hex,
    accent: colors.accent.hex,
    'accent-foreground': colors['accent-foreground'].hex,
    destructive: colors.destructive.hex,
    'destructive-foreground': colors['destructive-foreground'].hex,
    success: colors.success.hex,
    warning: colors.warning.hex,
    info: colors.info.hex,
    signal: colors.signal.hex,
    'signal-foreground': colors['signal-foreground'].hex,
    'cobalt-hover': colors['cobalt-hover'].hex,
    border: colors.border.hex,
    input: colors.input.hex,
    'chart-1': colors['chart-1'].hex,
    'chart-2': colors['chart-2'].hex,
    'chart-3': colors['chart-3'].hex,
    'chart-4': colors['chart-4'].hex,
    'chart-5': colors['chart-5'].hex,
    'chart-6': colors['chart-6'].hex,
    sidebar: colors.sidebar.hex,
    'sidebar-foreground': colors['sidebar-foreground'].hex,
    'sidebar-primary': colors['sidebar-primary'].hex,
    'sidebar-primary-foreground': colors['sidebar-primary-foreground'].hex,
    'sidebar-accent': colors['sidebar-accent'].hex,
    'sidebar-accent-foreground': colors['sidebar-accent-foreground'].hex,
    'sidebar-border': colors['sidebar-border'].hex,
    'sidebar-ring': colors['sidebar-ring'].hex,
  };

  return { tokens, hex, colors };
}

/** Resolve the effective seeds (null accent derives from the primary hue). */
export function resolveEffectiveSeeds(seeds: BrandingSeeds): EffectiveSeeds {
  const validPrimary =
    seeds.primary && BRAND_HEX_PATTERN.test(seeds.primary) ? seeds.primary : DEFAULT_PRIMARY_HEX;
  const validBackground =
    seeds.background && BRAND_HEX_PATTERN.test(seeds.background) ? seeds.background : null;
  const validAccent = seeds.accent && BRAND_HEX_PATTERN.test(seeds.accent) ? seeds.accent : null;
  const primaryColor = fromHex(validPrimary);
  let accent: string;
  let derivedAccent = false;
  if (validAccent) {
    accent = validAccent.toUpperCase();
  } else {
    accent = makeAccent(primaryColor.h + 180, 0.21).hex;
    derivedAccent = true;
  }
  return {
    primary: validPrimary.toUpperCase(),
    background: validBackground ? validBackground.toUpperCase() : null,
    accent,
    derivedAccent,
  };
}

export function generatePalette(seeds: BrandingSeeds): PaletteResult {
  const errors: BrandingError[] = [];
  for (const [field, value] of [
    ['brandColor', seeds.primary],
    ['brandBackgroundColor', seeds.background],
    ['brandAccentColor', seeds.accent],
  ] as const) {
    if (value !== null && !BRAND_HEX_PATTERN.test(value)) {
      errors.push({ field, code: 'INVALID_COLOR' });
    }
  }
  if (errors.length > 0) return { ok: false, errors };

  const effective = resolveEffectiveSeeds(seeds);
  const primarySeed = fromHex(effective.primary);
  const backgroundSeedValue = effective.background ? fromHex(effective.background) : null;

  const accentSeed = effective.derivedAccent
    ? makeAccent(primarySeed.h + 180, 0.21)
    : makeAccent(fromHex(effective.accent).h, Math.min(fromHex(effective.accent).c, 0.23));

  const semantic = semanticTokens();
  const light = buildMode({
    dark: false,
    primarySeed,
    backgroundSeed: backgroundSeedValue,
    accent: accentSeed,
    semantic,
  });
  const dark = buildMode({
    dark: true,
    primarySeed,
    backgroundSeed: backgroundSeedValue,
    accent: accentSeed,
    semantic,
  });

  const primaryLight = light.colors['primary'];
  const primaryDark = dark.colors['primary'];
  const accent = light.colors['signal'];

  if (
    Math.min(chromaDistance(primaryLight, accent), chromaDistance(primaryDark, accent)) <
    MIN_PRIMARY_ACCENT_CHROMA_DISTANCE
  ) {
    errors.push({ field: 'brandAccentColor', code: 'ACCENT_TOO_CLOSE_TO_PRIMARY' });
  }

  const accentBackgroundDistance = Math.min(
    deltaE(accent, light.colors['background']),
    deltaE(accent, light.colors['card']),
    deltaE(accent, dark.colors['background']),
    deltaE(accent, dark.colors['card']),
  );
  if (accentBackgroundDistance < MIN_ACCENT_BACKGROUND_DELTA_E) {
    errors.push({ field: 'brandAccentColor', code: 'ACCENT_TOO_CLOSE_TO_BACKGROUND' });
  }

  if (errors.length > 0) return { ok: false, errors };

  return {
    ok: true,
    effectiveSeeds: effective,
    palette: {
      light: light.tokens,
      dark: dark.tokens,
      lightHex: light.hex,
      darkHex: dark.hex,
    },
  };
}

export interface BrandingConfig {
  /** Primary seed, or null when unset. */
  primaryColor: string | null;
  /** Background seed, or null when unset. */
  backgroundColor: string | null;
  /** Accent seed, or null when derived from primary. */
  accentColor: string | null;
  scheme: BrandScheme;
}

export interface BrandingSnapshot extends BrandingConfig {
  orgId: string;
  logoUrl: string | null;
  /** Generated palette, or null when no seed is set. */
  palette: PaletteTokens | null;
}

export type BrandingSnapshotResult =
  { ok: true; snapshot: BrandingSnapshot } | { ok: false; errors: BrandingError[] };

/**
 * Resolve the org branding row into the snapshot both the server render and
 * the client provider consume. A row with no seed keeps the design defaults;
 * a row with at least one seed runs the generator.
 */
export function buildBrandingSnapshot(input: {
  orgId: string;
  logoUrl: string | null;
  seeds: BrandingSeeds;
  scheme: BrandScheme;
}): BrandingSnapshotResult {
  const hasSeed =
    input.seeds.primary !== null || input.seeds.background !== null || input.seeds.accent !== null;
  let palette: PaletteTokens | null = null;
  if (hasSeed) {
    const result = generatePalette(input.seeds);
    if (!result.ok) return { ok: false, errors: result.errors };
    palette = result.palette;
  }
  return {
    ok: true,
    snapshot: {
      orgId: input.orgId,
      logoUrl: input.logoUrl,
      primaryColor: input.seeds.primary,
      backgroundColor: input.seeds.background,
      accentColor: input.seeds.accent,
      scheme: input.scheme,
      palette,
    },
  };
}

/** CSS declarations for one token map. */
function surfaceRamp(tokens: Record<BrandToken, string>): string {
  return `linear-gradient(to bottom right,${tokens['app-surface-light']} 0%,${tokens.background} 28%,${tokens.background} 72%,${tokens['app-surface-shade']} 100%)`;
}

function declarations(tokens: Record<BrandToken, string>): string {
  return [
    ...BRAND_TOKEN_NAMES.map((name) => `--${name}:${tokens[name]}`),
    `--app-surface-ramp:${surfaceRamp(tokens)}`,
  ].join(';');
}

function sanitizeId(value: string): string {
  return value.replace(/[^a-zA-Z0-9-]/g, '');
}

/**
 * Root-level stylesheet for the active org. Selectors also carry the org id,
 * so a stale block from another org cannot paint after a client-side switch.
 */
export function buildRootPaletteCss(palette: PaletteTokens, orgId: string): string {
  const id = sanitizeId(orgId);
  if (!id) return '';
  return [
    `:root[data-route-surface="app"][data-brand-org="${id}"]{${declarations(palette.light)}}`,
    `@media not print{:root.dark[data-route-surface="app"][data-brand-org="${id}"]{${declarations(palette.dark)}}}`,
  ].join('\n');
}
