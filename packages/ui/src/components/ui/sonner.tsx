'use client';

import { useTranslations } from 'next-intl';
import { Toaster as Sonner, type ToasterProps } from 'sonner';
import { cssVars } from '../../utils';

type ToasterTheme = NonNullable<ToasterProps['theme']>;

function isToasterTheme(value: unknown): value is ToasterTheme {
  return value === 'light' || value === 'dark' || value === 'system';
}

const Toaster = ({ theme, toastOptions, ...props }: ToasterProps) => {
  const t = useTranslations('Common');

  return (
    <Sonner
      theme={isToasterTheme(theme) ? theme : 'system'}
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
