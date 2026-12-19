'use client';

import { useTranslations } from 'next-intl';
import { useTheme } from 'next-themes';
import { Toaster as Sonner, type ToasterProps } from 'sonner';
import { cssVars } from '../../utils';

type ToasterTheme = NonNullable<ToasterProps['theme']>;

function isToasterTheme(value: unknown): value is ToasterTheme {
  return value === 'light' || value === 'dark' || value === 'system';
}

const Toaster = ({ toastOptions, ...props }: ToasterProps) => {
  const { resolvedTheme } = useTheme();
  const t = useTranslations('Common');

  return (
    <Sonner
      theme={isToasterTheme(resolvedTheme) ? resolvedTheme : 'system'}
      className="toaster group"
      containerAriaLabel={t('common_notifications')}
      toastOptions={{ closeButtonAriaLabel: t('common_close'), ...toastOptions }}
      style={cssVars({
        '--normal-bg': 'var(--popover)',
        '--normal-text': 'var(--popover-foreground)',
        '--normal-border': 'var(--border)',
      })}
      {...props}
    />
  );
};

export { Toaster };
