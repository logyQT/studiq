'use client';

import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { armLeaveGuard, type Proceed } from '@/lib/leave-guard';

/**
 * Warns before a changed draft is lost (#1820). A reload or a closed tab gets the browser's own
 * prompt. A navigation inside the app is held back, and `blocked` stays true until the caller
 * answers with `leave` or `stay`.
 */
export function useLeaveGuard(dirty: boolean) {
  const router = useRouter();
  const [pending, setPending] = useState<{ proceed: Proceed } | null>(null);

  useEffect(() => {
    if (!dirty) return undefined;
    return armLeaveGuard(
      (proceed) => setPending({ proceed }),
      (href) => router.push(href),
    );
  }, [dirty, router]);

  const stay = useCallback(() => setPending(null), []);
  const leave = useCallback(() => {
    setPending(null);
    pending?.proceed();
  }, [pending]);

  return { blocked: pending !== null, stay, leave };
}
