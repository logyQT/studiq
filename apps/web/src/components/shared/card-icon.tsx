'use client';

import { getGradientHex } from '@/lib/color-utils';

export type CardGlyph = 'deck' | 'bank' | 'topic' | 'quiz';

/** The glyph body; the bank glyph adds a lid and a middle band around it. */
const GLYPH_PATH: Record<CardGlyph, string> = {
  deck: 'm6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2',
  bank: 'M3 5V19A9 3 0 0 0 21 19V5',
  topic: 'M12 2H2v10l9.29 9.29c.94.94 2.48.94 3.42 0l6.58-6.58c.94-.94.94-2.48 0-3.42L12 2z',
  quiz: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01',
};

/** The two frames a card glyph sits in: the mobile row and the desktop item. */
const FRAME_CLASS = {
  row: 'h-10 w-10 rounded-xl bg-muted/50 border border-border/40',
  card: 'h-10 w-10 rounded-xl bg-muted/40 border border-border/50',
} as const;

interface CardIconProps {
  /** Stable row id; it names the gradient element, so two icons never share one. */
  id: string;
  /**
   * What seeds the gradient. Defaults to the row id; the topic card seeds from
   * the topic name so its glyph matches the topic's other hues (#1771).
   */
  seed?: string;
  glyph: CardGlyph;
  frame: keyof typeof FRAME_CLASS;
}

/** The card's own glyph, drawn in its row's gradient colours. */
export function CardIcon({ id, seed, glyph, frame }: CardIconProps) {
  const gradient = getGradientHex(seed ?? id);
  const gradientId = `card-grad-${frame}-${id}`;
  const stroke = `url(#${gradientId})`;

  return (
    <div className={`${FRAME_CLASS[frame]} shadow-sm flex items-center justify-center`}>
      <svg className="h-5 w-5" viewBox="0 0 24 24" fill="none">
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor={gradient.from} />
            <stop offset="100%" stopColor={gradient.to} />
          </linearGradient>
        </defs>
        {glyph === 'bank' && (
          <ellipse
            cx="12"
            cy="5"
            rx="9"
            ry="3"
            stroke={stroke}
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}
        <path
          d={GLYPH_PATH[glyph]}
          stroke={stroke}
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        {glyph === 'bank' && (
          <path
            d="M3 12A9 3 0 0 0 21 12"
            stroke={stroke}
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        )}
        {glyph === 'topic' && <circle cx="7" cy="7" r="1.5" fill={stroke} />}
      </svg>
    </div>
  );
}
