import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@studiq/ui';
import { Check, ChevronRight, Rocket, X } from 'lucide-react';
import Link from 'next/link';
import { SrLabel } from '@/components/shared/sr-label';

export interface ChecklistRow {
  key: string;
  label: string;
  href: string;
  done: boolean;
  /** Text of a marker after the label, for a step that does not have to be done. */
  badge?: string;
  onClick?: () => void;
}

/** A getting-started card: a title, a dismiss button and one link per step. */
export function ChecklistCard({
  t,
  allDone,
  onDismiss,
  items,
}: {
  /** Translator of a namespace with `title`, `description` and their `all_done_*` pair. */
  t: (key: 'title' | 'description' | 'all_done_title' | 'all_done_desc') => string;
  allDone: boolean;
  onDismiss: () => void;
  items: ChecklistRow[];
}) {
  return (
    <Card className="border-primary/20 bg-primary/5">
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Rocket className="size-5 text-primary" />
            <CardTitle className="text-lg">{allDone ? t('all_done_title') : t('title')}</CardTitle>
          </div>
          <Button variant="ghost" size="icon-xs" onClick={onDismiss}>
            <X className="size-4" />
            <SrLabel k="dismiss_checklist" />
          </Button>
        </div>
        <CardDescription>{allDone ? t('all_done_desc') : t('description')}</CardDescription>
      </CardHeader>
      <CardContent>
        <ChecklistItems items={items} />
      </CardContent>
    </Card>
  );
}

function ChecklistItems({ items }: { items: ChecklistRow[] }) {
  return (
    <ul className="space-y-2">
      {items.map((item) => (
        <li key={item.key}>
          <Link
            href={item.href}
            onClick={item.onClick}
            className={`flex items-center gap-3 rounded-lg px-3 py-2 text-sm transition-colors hover:bg-accent ${
              item.done ? 'text-muted-foreground' : 'text-foreground'
            }`}
          >
            <div
              className={`flex size-5 shrink-0 items-center justify-center rounded-full border ${
                item.done
                  ? 'border-green-500 bg-green-50 dark:bg-green-950'
                  : 'border-muted-foreground/30'
              }`}
            >
              {item.done && <Check className="size-3 text-green-600" />}
            </div>
            <span className={item.done ? 'line-through' : ''}>{item.label}</span>
            {item.badge && <Badge variant="secondary">{item.badge}</Badge>}
            <ChevronRight className="ml-auto size-4 text-muted-foreground" />
          </Link>
        </li>
      ))}
    </ul>
  );
}
