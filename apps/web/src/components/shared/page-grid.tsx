import { Card, Skeleton } from '@studiq/ui';
import type { ReactNode, RefObject } from 'react';
import { EmptyState, ErrorState, NoResultsState } from '@/components/shared/empty-state';
import type { ListEmptyView } from '@/lib/list-empty-view';

interface PageGridProps {
  cols?: 3 | 4;
  isLoading?: boolean;
  skeleton?: ReactNode;
  skeletonCount?: number;
  hasNextPage?: boolean;
  isFetchingNextPage?: boolean;
  loadMoreRef?: RefObject<HTMLDivElement | null>;
  isEmpty?: boolean;
  emptyIcon?: ReactNode;
  emptyTitle?: string;
  emptyAction?: ReactNode;
  /** The list failed to load: shown instead of the rows and of any empty state. */
  isError?: boolean;
  onRetry?: () => void;
  /** When a search or filter hid every row, the grid names it instead of the collection copy. */
  children?: ReactNode;
}

/**
 * The no-results state names the collection ("no banks found for …"), so a caller
 * that offers a filter reset must also supply the noun.
 */
type NoResultsProps =
  | { emptyView?: undefined; onClearFilters?: undefined; noResultsSubject?: undefined }
  | { emptyView: ListEmptyView; onClearFilters: () => void; noResultsSubject: string };

export function PageGrid({
  cols = 3,
  isLoading,
  skeleton,
  skeletonCount = 8,
  hasNextPage,
  isFetchingNextPage,
  loadMoreRef,
  isEmpty,
  emptyIcon,
  emptyTitle,
  emptyAction,
  isError,
  onRetry,
  emptyView,
  noResultsSubject,
  onClearFilters,
  children,
}: PageGridProps & NoResultsProps) {
  // `auto-fill` reads the grid's own content width, not the viewport: a sidebar
  // that opens or collapses, or a narrower main column, drops a column cleanly.
  // The 3-column variant keeps a wider minimum so it never turns into four.
  const minColumnWidth = cols === 4 ? '18rem' : '20rem';
  const gridStyle = {
    gridTemplateColumns: `repeat(auto-fill, minmax(min(100%, ${minColumnWidth}), 1fr))`,
  };
  const gridCols = 'grid gap-5';

  if (isLoading && skeleton) {
    return (
      <div className={gridCols} style={gridStyle}>
        {Array.from({ length: skeletonCount }).map((_, i) => (
          <div key={i}>{skeleton}</div>
        ))}
      </div>
    );
  }

  // A failed first load has no rows to keep on screen: say so instead of drawing an empty list.
  if (isError && onRetry && isEmpty) {
    return (
      <div className={gridCols} style={gridStyle}>
        <ErrorState onRetry={onRetry} className="col-span-full" />
      </div>
    );
  }

  return (
    <div className={gridCols} style={gridStyle}>
      {children}
      {hasNextPage &&
        isFetchingNextPage &&
        skeleton &&
        Array.from({ length: skeletonCount }).map((_, i) => (
          <div key={`skel-${i}`}>{skeleton}</div>
        ))}
      {loadMoreRef && <div ref={loadMoreRef} className="min-h-px" />}
      {isEmpty &&
        !isFetchingNextPage &&
        (emptyView?.kind === 'no-results' && onClearFilters && noResultsSubject ? (
          <NoResultsState
            query={emptyView.query}
            subject={noResultsSubject}
            onClear={onClearFilters}
            className="col-span-full"
          />
        ) : (
          <EmptyState
            media={emptyIcon}
            title={emptyTitle ?? ''}
            action={emptyAction}
            className="col-span-full"
          />
        ))}
    </div>
  );
}

/** Loading cell for a collection grid: icon, title and the card's description lines. */
export function CollectionCardSkeleton() {
  return (
    <Card className="flex flex-col h-full max-sm:py-0 min-w-0 p-0">
      <div className="flex items-center gap-3 p-4 sm:hidden">
        <Skeleton className="h-10 w-10 rounded-xl shrink-0" />
        <Skeleton className="h-4 w-1/2 flex-1" />
        <Skeleton className="h-7 w-7 rounded-md shrink-0" />
      </div>
      <div className="hidden sm:flex flex-col h-full p-5 space-y-4">
        <div className="flex items-center gap-3">
          <Skeleton className="h-10 w-10 rounded-xl" />
          <Skeleton className="h-6 w-3/4" />
        </div>
        <div className="flex-1 space-y-2">
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-4/5" />
        </div>
        <div className="flex items-center justify-between pt-4 mt-auto">
          <div className="flex -space-x-2">
            <Skeleton className="size-6 rounded-full" />
            <Skeleton className="size-6 rounded-full" />
          </div>
          <Skeleton className="h-8 w-24 rounded-md" />
        </div>
      </div>
    </Card>
  );
}
