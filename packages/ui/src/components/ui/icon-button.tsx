'use client';

import type * as React from 'react';
import { cn } from '../../utils';
import { Button } from './button';
import { Tooltip, TooltipContent, TooltipTrigger } from './tooltip';

export interface IconButtonProps extends Omit<React.ComponentProps<typeof Button>, 'size'> {
  /** Accessible name and default tooltip text. */
  label: string;
  /** Tooltip content when it must say more than the accessible name. */
  tooltip?: React.ReactNode;
  size?: 'icon-xs' | 'icon-sm' | 'icon';
}

function IconButton({
  label,
  tooltip,
  size = 'icon-sm',
  variant = 'ghost',
  asChild = false,
  disabled = false,
  className,
  onClick,
  children,
  type,
  ...props
}: IconButtonProps) {
  function handleClick(event: React.MouseEvent<HTMLButtonElement>) {
    if (disabled) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    onClick?.(event);
  }

  const button = (
    <Button
      {...props}
      type={asChild ? type : (type ?? 'button')}
      variant={variant}
      size={size}
      asChild={asChild}
      aria-label={label}
      aria-disabled={disabled || undefined}
      className={cn(disabled && 'cursor-not-allowed opacity-50', className)}
      onClick={handleClick}
    >
      {children}
    </Button>
  );

  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent aria-hidden="true">{tooltip ?? label}</TooltipContent>
    </Tooltip>
  );
}

export { IconButton };
