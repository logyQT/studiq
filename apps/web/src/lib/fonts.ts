import { Archivo } from 'next/font/google';

/*
 * Marketing headings set width rather than fake it with tracking, and
 * next/font ships only the axes a call asks for. Only the display routes
 * import this module; a root-layout import preloads Archivo on every /app
 * document.
 */
export const archivo = Archivo({
  variable: '--font-archivo-display',
  subsets: ['latin', 'latin-ext'],
  display: 'swap',
  axes: ['wdth'],
});
