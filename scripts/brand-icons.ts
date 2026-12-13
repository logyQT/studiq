import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;
const MARK = join(ROOT, 'docs/brand/logo-mark.svg');
const FIELD = '#FAF5EB';

/**
 * The browser tab gets the raw mark, edge to edge, and the `S` follows the
 * scheme. The launcher and home-screen icons carry a `paper` field instead:
 * they land on a wallpaper we cannot see, and iOS paints a transparent app
 * icon black.
 */
const TAB_SCALE = 1;
const OS_SCALE = 0.9;
const MASKABLE_SCALE = 0.6;

async function run(args: string[]) {
  const proc = Bun.spawn(args, { stdout: 'inherit', stderr: 'inherit' });
  if ((await proc.exited) !== 0) throw new Error(`failed: ${args.join(' ')}`);
}

/** One square icon. `field` null leaves the background transparent. */
async function writeIcon(out: string, size: number, scale: number, field: string | null) {
  const inner = Math.round(size * scale);
  const args = ['-background', 'none', MARK, '-filter', 'Lanczos', '-resize', `${inner}x${inner}`];
  if (field)
    args.push(
      '-background',
      field,
      '-gravity',
      'center',
      '-extent',
      `${size}x${size}`,
      '-alpha',
      'remove',
    );
  // Strip date chunks so a rerun is byte-identical and cannot show a phantom diff.
  args.push('-strip', '-define', 'png:exclude-chunks=date,time', '-depth', '8', out);
  await run(['convert', ...args]);
}

const web = join(ROOT, 'apps/web');
const out = {
  apple: join(web, 'src/app/apple-icon.png'),
  p192: join(web, 'public/icon-192.png'),
  p512: join(web, 'public/icon-512.png'),
  m192: join(web, 'public/icon-maskable-192.png'),
  m512: join(web, 'public/icon-maskable-512.png'),
  admin: join(ROOT, 'apps/admin/src/app/icon.png'),
};

await writeIcon(out.apple, 180, OS_SCALE, FIELD);
await writeIcon(out.p192, 192, OS_SCALE, FIELD);
await writeIcon(out.p512, 512, OS_SCALE, FIELD);
await writeIcon(out.m192, 192, MASKABLE_SCALE, FIELD);
await writeIcon(out.m512, 512, MASKABLE_SCALE, FIELD);
await writeIcon(out.admin, 512, OS_SCALE, FIELD);

/*
 * The tab icon is the mark itself, so the browser paints the page's own
 * background behind it. `ink` on a dark chrome leaves the letter invisible,
 * so the `S` flips to `paper` under a dark scheme. CSS beats a presentation
 * attribute, and the mark's own `fill` stays the light-scheme answer.
 */
const mark = await readFile(MARK, 'utf8');
const style =
  '<style>.s{fill:#0C101A}@media (prefers-color-scheme: dark){.s{fill:#FAF5EB}}</style>';
const icon = mark.replace(/(<svg[^>]*>)/, `$1\n  ${style}`);
await writeFile(join(web, 'public/icon.svg'), icon);

const scratch = await mkdtemp(join(tmpdir(), 'studiq-brand-'));
try {
  const tab = join(scratch, 'tab.png');
  await writeIcon(tab, 1024, TAB_SCALE, null);
  await run([
    'convert',
    tab,
    '-define',
    'icon:auto-resize=48,32,16',
    join(web, 'src/app/favicon.ico'),
  ]);
} finally {
  await rm(scratch, { recursive: true, force: true });
}

console.log('brand icons written from docs/brand/logo-mark.svg');
