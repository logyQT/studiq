import { groupInitials } from '@/components/sharing/group-initials';
import { getAvatarColors } from '@/lib/color-utils';
import { cn } from '@/lib/utils';

/** The coloured initials circle every group picker and shared-group chip uses. */
export function GroupMonogram({
  group,
  className,
}: {
  group: { id: string; name: string };
  className?: string;
}) {
  return (
    <span
      className={cn(
        'flex shrink-0 items-center justify-center rounded-full font-semibold',
        className,
      )}
      style={getAvatarColors(group.id)}
      aria-hidden="true"
    >
      {groupInitials(group.name)}
    </span>
  );
}
