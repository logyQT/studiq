'use client';

import type { ReactNode } from 'react';
import type { SetupProgress as SetupProgressValue } from '@/lib/setup';

interface SetupProgressProps {
  label: ReactNode;
  progress: SetupProgressValue | null;
}

/**
 * The rail's progress. The sentence is the status live region; the bar is
 * decoration and hidden from assistive technology, so no `X/Y` or percentage
 * reaches the accessibility tree (ADR-0016 §4.6). No bar is rendered once the
 * first run is complete.
 */
export function SetupProgress({ label, progress }: SetupProgressProps) {
  return (
    <div className="flex flex-col gap-3">
      {label ? (
        <output className="text-sm font-medium leading-snug text-muted-foreground">{label}</output>
      ) : null}
      {progress ? (
        <div className="h-1 overflow-hidden rounded-full bg-secondary" aria-hidden="true">
          <div
            className="h-full rounded-full bg-primary"
            style={{ width: `${(progress.completed / progress.total) * 100}%` }}
          />
        </div>
      ) : null}
    </div>
  );
}
