'use client';

import { Sonner } from '@studiq/ui';
import { useTheme } from '@/hooks/use-theme';

/** Sonner reads the same resolved theme as the app, including an enforced scheme. */
export function AppToaster() {
  const { resolvedTheme } = useTheme();

  return (
    <Sonner
      theme={resolvedTheme}
      position="top-center"
      offset={{ top: 'var(--toast-offset-top)' }}
      mobileOffset={{ top: 'var(--toast-offset-top)' }}
      richColors
      duration={4000}
      toastOptions={{
        classNames: {
          success: 'toast-success',
          error: 'toast-error',
          warning: 'toast-warning',
          info: 'toast-info',
        },
      }}
    />
  );
}
