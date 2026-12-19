import type { LucideIcon } from 'lucide-react';
import { ArrowDown, ArrowUp } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '../../utils';
import { CardContent } from './card';

type StatCardVariant = 'blue' | 'violet' | 'emerald' | 'amber' | 'rose';

interface StatCardProps {
  title: string;
  value: string | number | ReactNode;
  icon: LucideIcon;
  description?: string;
  trend?: {
    value: number;
    label: string;
  };
  progress?: number;
  variant?: StatCardVariant;
  className?: string;
}

interface VariantStyle {
  iconColor: string;
  progressColor: string;
  glow: string;
  accentBar: string;
  hoverBorder: string;
}

/*
 * Five states that data must tell apart, not five brand colours: each name takes a step of the
 * chart ramp (DESIGN.md §Palette), which carries its own dark value.
 */
const variantStyles: Record<StatCardVariant, VariantStyle> = {
  blue: {
    iconColor: 'text-chart-1',
    progressColor: 'bg-chart-1',
    glow: 'shadow-chart-1/5',
    accentBar: 'bg-chart-1/40',
    hoverBorder: 'hover:border-chart-1/20',
  },
  violet: {
    iconColor: 'text-chart-4',
    progressColor: 'bg-chart-4',
    glow: 'shadow-chart-4/5',
    accentBar: 'bg-chart-4/40',
    hoverBorder: 'hover:border-chart-4/20',
  },
  emerald: {
    iconColor: 'text-chart-5',
    progressColor: 'bg-chart-5',
    glow: 'shadow-chart-5/5',
    accentBar: 'bg-chart-5/40',
    hoverBorder: 'hover:border-chart-5/20',
  },
  amber: {
    iconColor: 'text-chart-3',
    progressColor: 'bg-chart-3',
    glow: 'shadow-chart-3/5',
    accentBar: 'bg-chart-3/40',
    hoverBorder: 'hover:border-chart-3/20',
  },
  rose: {
    iconColor: 'text-chart-6',
    progressColor: 'bg-chart-6',
    glow: 'shadow-chart-6/5',
    accentBar: 'bg-chart-6/40',
    hoverBorder: 'hover:border-chart-6/20',
  },
};

export function StatCard({
  title,
  value,
  icon: Icon,
  description,
  trend,
  progress,
  variant = 'blue',
  className,
}: StatCardProps) {
  const styles = variantStyles[variant];
  const isLoading = value === '...';

  return (
    <div
      className={cn(
        'bg-card text-card-foreground rounded-xl border py-6 shadow-sm relative overflow-hidden hover:shadow-lg transition-shadow',
        styles.glow,
        styles.hoverBorder,
        className,
      )}
    >
      <div className={cn('absolute top-0 left-0 right-0 h-[3.5px]', styles.accentBar)} />

      {/* Watermark icon */}
      <div className="absolute bottom-1 right-1 opacity-[0.06] dark:opacity-[0.08] pointer-events-none select-none">
        <Icon className={cn('h-32 w-32', styles.iconColor)} />
      </div>

      <CardContent className="p-6">
        <div className="space-y-1">
          <p className="text-xs font-medium text-muted-foreground uppercase tracking-wide truncate">
            {title}
          </p>
          {isLoading ? (
            <div data-slot="stat-pending" className="h-9 w-20 rounded-lg bg-muted animate-pulse" />
          ) : (
            <p className="text-3xl font-extrabold tracking-tight tabular-nums">{value}</p>
          )}
          {description && <p className="text-xs text-muted-foreground">{description}</p>}
          {trend && (
            <span
              className={cn(
                'inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-xs font-medium',
                trend.value >= 0
                  ? 'text-emerald-600 dark:text-emerald-400 bg-emerald-500/10'
                  : 'text-rose-600 dark:text-rose-400 bg-rose-500/10',
              )}
            >
              {trend.value >= 0 ? (
                <ArrowUp className="h-3 w-3" />
              ) : (
                <ArrowDown className="h-3 w-3" />
              )}
              {Math.abs(trend.value)}% {trend.label}
            </span>
          )}
        </div>

        {typeof progress === 'number' && (
          <div className="mt-4 space-y-1">
            <div className="h-1.5 w-full rounded-full bg-muted overflow-hidden">
              <div
                className={cn(
                  'h-full rounded-full transition-all duration-[220ms]',
                  styles.progressColor,
                )}
                style={{ width: `${Math.min(100, Math.max(0, progress))}%` }}
              />
            </div>
          </div>
        )}
      </CardContent>
    </div>
  );
}
