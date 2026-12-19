'use client';

import { SpeedInsights } from '@vercel/speed-insights/next';
import { withoutQuery } from '@/lib/speed-insights-event';

/** A client component, because a server layout cannot pass `beforeSend`. */
export function PagePerformance() {
  return <SpeedInsights beforeSend={withoutQuery} />;
}
