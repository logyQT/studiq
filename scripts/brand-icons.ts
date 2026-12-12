import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROOT = new URL('..', import.meta.url).pathname;
const MARK = join(ROOT, 'docs/brand/logo-mark.svg');
const FIELD = '#FAF5EB';

/**
 * The tab icon is the raw mark, edge to edge. The OS icons keep a `paper` field
 * and an inset: iOS paints a transparent app icon black, and a maskable icon
 * needs a surface for the launcher's crop.
 */
const TAB_SCALE = 1;
const OS_SCALE = { apple: 0.9, maskable: 0.6 } as const;

async function run(args: string[]) {
  const proc = Bun.spawn(args, { stdout: 'inherit', stderr: 'inherit' });
  if ((await proc.exited) !== 0) throw new Error(`failed: ${args.join(' ')}`);
}

/**
 * One square icon. `field` null leaves the background transparent; a colour
 * paints it behind the mark.
 */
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
  icon: join(web, 'src/app/icon.png'),
  apple: join(web, 'src/app/apple-icon.png'),
  p192: join(web, 'public/icon-192.png'),
  p512: join(web, 'public/icon-512.png'),
  m192: join(web, 'public/icon-maskable-192.png'),
  m512: join(web, 'public/icon-maskable-512.png'),
  admin: join(ROOT, 'apps/admin/src/app/icon.png'),
};

await writeIcon(out.icon, 512, TAB_SCALE, null);
await writeIcon(out.p192, 192, TAB_SCALE, null);
await writeIcon(out.p512, 512, TAB_SCALE, null);
await writeIcon(out.admin, 512, TAB_SCALE, null);
await writeIcon(out.apple, 180, OS_SCALE.apple, FIELD);
await writeIcon(out.m192, 192, OS_SCALE.maskable, FIELD);
await writeIcon(out.m512, 512, OS_SCALE.maskable, FIELD);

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
