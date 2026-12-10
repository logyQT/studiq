import { Skeleton } from '@studiq/ui';

/**
 * The content frame of `/app` and `/edu`: a heading, four stats, three cards, a
 * wide card and two cards.
 *
 * The area boundary and the page's own content gate render this one component,
 * so a first visit sees a single continuous skeleton from the click to the data
 * (#1891). `data-route-frame` marks the frame for the route-transition test.
 */
export function OverviewSkeleton({ boundary = false }: { boundary?: boolean }) {
  return (
    <div
      className="space-y-8"
      data-route-frame={boundary ? 'boundary' : 'content'}
      aria-busy="true"
    >
      <div className="space-y-3">
        <Skeleton className="h-4 w-32" />
        <Skeleton className="h-9 w-64 max-w-full" />
      </div>
      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
        {Array.from({ length: 4 }).map((_, index) => (
          <Skeleton key={index} className="h-28 rounded-xl" />
        ))}
      </div>
      <div className="grid gap-6 md:grid-cols-2 xl:grid-cols-3">
        {Array.from({ length: 3 }).map((_, index) => (
          <Skeleton key={index} className="h-56 rounded-xl" />
        ))}
      </div>
      <Skeleton className="h-40 rounded-xl" />
      <div className="grid gap-6 md:grid-cols-2">
        {Array.from({ length: 2 }).map((_, index) => (
          <Skeleton key={index} className="h-64 rounded-xl" />
        ))}
      </div>
    </div>
  );
}
