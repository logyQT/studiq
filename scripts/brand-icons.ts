import { join } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;
const MARK = join(ROOT, 'docs/brand/logo-mark.svg');
const FIELD = '#FAF5EB';

/** The mark occupies this fraction of the square. `maskable` needs the safe area. */
const SCALE = { any: 0.8, tab: 0.76, maskable: 0.6 } as const;

async function run(args: string[]) {
  const proc = Bun.spawn(args, { stdout: 'inherit', stderr: 'inherit' });
  if ((await proc.exited) !== 0) throw new Error(`failed: ${args.join(' ')}`);
}

/** One square icon: the mark over a `paper` field, both as vector, rastered at `size`. */
async function writeIcon(out: string, size: number, scale: number) {
  const inner = Math.round(size * scale);
  await run([
    'convert',
    '-background',
    'none',
    MARK,
    '-filter',
    'Lanczos',
    '-resize',
    `${inner}x${inner}`,
    '-background',
    FIELD,
    '-gravity',
    'center',
    '-extent',
    `${size}x${size}`,
    '-alpha',
    'remove',
    '-depth',
    '8',
    out,
  ]);
}

const web = join(ROOT, 'apps/web');
const out = {
  icon: join(web, 'src/app/icon.png'),
  apple: join(web, 'src/app/apple-icon.png'),
  p192: join(web, 'public/icon-192.png'),
  p512: join(web, 'public/icon-512.png'),
  m192: join(web, 'public/icon-maskable-192.png'),
  m512: join(web, 'public/icon-maskable-512.png'),
  admin: join(ROOT, 'apps/admin/src/app/icon.png'),
};

await writeIcon(out.icon, 512, SCALE.any);
await writeIcon(out.apple, 180, SCALE.any);
await writeIcon(out.admin, 512, SCALE.any);
await writeIcon(out.p192, 192, SCALE.any);
await writeIcon(out.p512, 512, SCALE.any);
await writeIcon(out.m192, 192, SCALE.maskable);
await writeIcon(out.m512, 512, SCALE.maskable);

await writeIcon(join(ROOT, '.tmp/brand-tab.png'), 1024, SCALE.tab);
await run([
  'convert',
  join(ROOT, '.tmp/brand-tab.png'),
  '-define',
  'icon:auto-resize=48,32,16',
  join(web, 'src/app/favicon.ico'),
]);

console.log('brand icons written from docs/brand/logo-mark.svg');
