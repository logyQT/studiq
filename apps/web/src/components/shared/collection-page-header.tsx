import type { ReactNode } from 'react';

interface CollectionPageHeaderProps {
  title: string;
  /** Control shown immediately after the title. */
  action?: ReactNode;
  /** Primary action shown at the end of the title row. */
  trailing?: ReactNode;
}

/** The collection page title, its inline menu and optional trailing action. */
export function CollectionPageHeader({ title, action, trailing }: CollectionPageHeaderProps) {
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="flex min-w-0 items-center gap-2">
        <h1 className="text-2xl font-bold tracking-tight">{title}</h1>
        {action}
      </div>
      {trailing && <div className="flex shrink-0 items-center gap-2">{trailing}</div>}
    </div>
  );
}
