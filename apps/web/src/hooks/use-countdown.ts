'use client';

import { useEffect, useState } from 'react';
import { startCountdown } from '@/lib/countdown';

/** Formatted countdown text to `startTime`, kept in sync on every tick and on return to the page. */
export function useCountdown(startTime: string | null | undefined): string {
  const [countdown, setCountdown] = useState('');

  useEffect(() => {
    if (!startTime) return undefined;
    return startCountdown(startTime, setCountdown);
  }, [startTime]);

  return countdown;
}
