import {
  Card,
  Skeleton,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@studiq/ui';
import { useTranslations } from 'next-intl';

/** One placeholder row per column set, for the table body while the roster reads. */
export function MembersRowsSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <TableRow>
      <TableCell colSpan={5} className="p-4">
        <div className="space-y-2" aria-busy="true">
          {Array.from({ length: rows }).map((_, index) => (
            <Skeleton key={index} className="h-10 w-full" />
          ))}
        </div>
      </TableCell>
    </TableRow>
  );
}

/**
 * The frame of `/manage/members`: title, search, role filter, export and the
 * table header, none of which needs the roster. The boundary and the page's
 * content gate both render it, so the chrome appears before the data (#1891).
 */
export function MembersFrameSkeleton({ boundary = false }: { boundary?: boolean }) {
  const t = useTranslations('Common');
  return (
    <output
      className="block space-y-6"
      data-route-frame={boundary ? 'boundary' : 'content'}
      aria-busy="true"
    >
      <span className="sr-only">{t('common_loading')}</span>
      <div className="flex items-center justify-between gap-3">
        <Skeleton className="h-8 w-40" />
        <Skeleton className="h-4 w-16" />
      </div>
      <div className="flex flex-wrap gap-3">
        <Skeleton className="h-9 min-w-48 flex-1" />
        <Skeleton className="h-9 w-40" />
        <Skeleton className="h-9 w-28" />
      </div>
      <Card>
        <Table>
          <TableHeader>
            <TableRow>
              {Array.from({ length: 5 }).map((_, index) => (
                <TableHead key={index}>
                  <Skeleton className="h-4 w-20" />
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            <MembersRowsSkeleton />
          </TableBody>
        </Table>
      </Card>
    </output>
  );
}
