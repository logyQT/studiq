/**
 * Fixed, non-interactive marker so a staging tab is never mistaken for
 * production. Rendered only when the deployment posture is `staging`.
 */
export function StagingEnvironmentBadge() {
  return (
    <div
      className="pointer-events-none fixed bottom-3 left-3 z-[60] flex items-center gap-2 rounded-full border border-border bg-background/90 px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground shadow-sm backdrop-blur"
      aria-label="Staging environment"
    >
      <span aria-hidden className="size-1.5 rounded-full bg-amber-500" />
      Staging
    </div>
  );
}
