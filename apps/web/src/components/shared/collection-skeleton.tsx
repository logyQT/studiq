import { Skeleton } from '@studiq/ui';

/**
 * The frame of a collection screen: a heading, a search and filter toolbar, and
 * the card grid. The `/app/flashcards` and `/app/topics` boundaries both render
 * it, because the area-level frame is shaped like an overview.
 */
export function CollectionSkeleton({
  cards = 8,
  boundary = false,
}: {
  cards?: number;
  /** Set by `loading.tsx`: this frame came from the boundary payload, not the page. */
  boundary?: boolean;
}) {
  return (
    <div
      className="space-y-6"
      data-route-frame={boundary ? 'boundary' : 'content'}
      aria-busy="true"
    >
      <div className="flex items-center justify-between gap-3">
        <Skeleton className="h-8 w-40" />
        <Skeleton className="h-9 w-28" />
      </div>
      <div className="flex flex-wrap gap-3">
        <Skeleton className="h-9 min-w-48 flex-1" />
        <Skeleton className="h-9 w-40" />
      </div>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
        {Array.from({ length: cards }).map((_, index) => (
          <Skeleton key={index} className="h-40 rounded-lg" />
        ))}
      </div>
    </div>
  );
}
