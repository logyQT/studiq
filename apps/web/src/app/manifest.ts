import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'StudiQ',
    short_name: 'StudiQ',
    description: 'Platforma edukacyjna oparta na AI — testy, fiszki i przygotowanie do egzaminów.',
    start_url: '/',
    display: 'standalone',
    background_color: '#FAF5EB',
    theme_color: '#FAF5EB',
    icons: [
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icon-maskable-192.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
      { src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  };
}
