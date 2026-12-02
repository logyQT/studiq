import { Button } from '@studiq/ui';
import type { LucideIcon } from 'lucide-react';
import Link from 'next/link';

/**
 * The quiz pages' control back to the quiz list. `asChild` makes the anchor the
 * one interactive element: a `<button>` inside `<a>` is not conforming HTML and
 * it costs two Tab stops for one action (#1683).
 */
export function QuizBackLink({ icon: Icon, label }: { icon: LucideIcon; label: string }) {
  return (
    <Button variant="outline" size="sm" asChild>
      <Link href="/app/study/quiz">
        <Icon data-icon="inline-start" /> {label}
      </Link>
    </Button>
  );
}
