import type { ReactNode } from 'react';

/** The collection page title with its inline action menu. */
export function CollectionPageHeader({ title, action }: { title: string; action?: ReactNode }) {
  return (
    <div className="flex items-center gap-2">
      <h1 className="text-2xl font-bold tracking-tight">{title}</h1>
      {action}
    </div>
  );
}
