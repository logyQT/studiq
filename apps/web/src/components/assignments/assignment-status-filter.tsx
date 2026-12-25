'use client';

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@studiq/ui';
import type { AssignmentStatusOption } from '@/lib/student-assignment-list';

interface AssignmentStatusFilterProps {
  value: string;
  onChange: (value: string) => void;
  options: AssignmentStatusOption[];
  ariaLabel: string;
}

/** The status select shared by both assignment list toolbars. */
export function AssignmentStatusFilter({
  value,
  onChange,
  options,
  ariaLabel,
}: AssignmentStatusFilterProps) {
  const items = options.map((option) => (
    <SelectItem key={option.value} value={option.value}>
      {option.label}
    </SelectItem>
  ));

  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger className="w-32 truncate" aria-label={ariaLabel}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>{items}</SelectContent>
    </Select>
  );
}
