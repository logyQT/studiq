import type { Locator, Page } from '@playwright/test';
import { expect, signIn, test } from '#test/e2e/fixtures/tenant';
import { t } from '#test/e2e/utils';
import { json } from '#test/helpers/json';

/**
 * The card form is usable on a phone: below 1024 px it is a full-height bottom drawer with one
 * column, a footer that stays reachable while the editor and preview scroll, and focus rings that
 * the scroll region does not clip (#1682, #1705). From 1024 px it is the two-column dialog.
 */

const BODY = '[data-slot="card-dialog-body"]';
const DIALOG = '[data-slot="dialog-content"]';
const DRAWER = '[data-slot="drawer-content"]';
const EDITOR = '[data-slot="card-dialog-editor"]';
const FOOTER = '[data-slot="card-dialog-footer"]';
const GRID = '[data-slot="card-dialog-grid"]';
const PREVIEW = '[data-slot="card-dialog-preview"]';
const SCROLL = '[data-slot="card-dialog-scroll"]';

async function openDeck(page: Page) {
  const deck = await page.request.post('/api/v1/flashcards/decks', {
    data: { name: 'Dialog footer' },
  });
  expect(deck.ok(), await deck.text()).toBe(true);
  const { id } = (await json<{ data: { id: string } }>(deck)).data;
  const card = await page.request.post('/api/v1/flashcards', {
    data: { deckId: id, front: 'footer front', back: 'footer back' },
  });
  expect(card.ok(), await card.text()).toBe(true);
  await page.goto(`/app/flashcards/${id}`);
}

/** The surface zooms or slides in: measure only after it has settled. */
async function settle(surface: Locator) {
  await surface.evaluate((el) => Promise.all(el.getAnimations().map((a) => a.finished)));
}

/** Open the create form at the desktop width, where its trigger has a name, then size the page. */
async function openCreateAt(page: Page, width: number, height: number): Promise<Locator> {
  await page.getByRole('button', { name: t('AppFlashcardDeckViewPage.new_flashcard') }).click();
  await page.setViewportSize({ width, height });
  const surface = page.locator(width >= 1024 ? DIALOG : DRAWER);
  await expect(surface).toBeVisible();
  await settle(surface);
  return surface;
}

/** Drag the drawer down by its handle and release: a dirty draft turns the close into a confirm. */
async function dragHandleDown(page: Page, surface: Locator, distance: number) {
  const handle = surface.locator(':scope > div').first();
  const box = await handle.boundingBox();
  if (!box) throw new Error('no handle');
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let step = 1; step <= 10; step += 1) {
    await page.mouse.move(x, y + (distance * step) / 10);
  }
  await page.mouse.up();
}

/** The drawer's own transform offset: zero when it sits in its open position. */
async function transformOffsetY(surface: Locator) {
  return surface.evaluate((el) => {
    const value = getComputedStyle(el).transform;
    return value === 'none' ? 0 : new DOMMatrixReadOnly(value).m42;
  });
}

/** A refused dismissal leaves the drawer where it opened: footer in view and the field focused. */
async function expectDrawerRestored(page: Page, surface: Locator, field: Locator) {
  const viewport = page.viewportSize();
  if (!viewport) throw new Error('no viewport');
  expect(Math.abs(await transformOffsetY(surface))).toBeLessThanOrEqual(0.5);
  const box = await surface.boundingBox();
  if (!box) throw new Error('no drawer');
  expect(Math.abs(box.y - viewport.height * 0.05)).toBeLessThanOrEqual(2);
  await expectFooterInView(surface);
  await expect(field).toBeFocused();
}

/** The drawer is the phone surface: at the viewport bottom, with its handle, and it does not scroll. */
async function expectDrawerSurface(page: Page, surface: Locator) {
  const viewport = page.viewportSize();
  if (!viewport) throw new Error('no viewport');
  const box = await surface.boundingBox();
  if (!box) throw new Error('no drawer');
  expect(Math.abs(box.y + box.height - viewport.height)).toBeLessThanOrEqual(1);
  const handle = surface.locator(':scope > div').first();
  await expect(handle).toBeVisible();
  const handleBox = await handle.boundingBox();
  expect(handleBox?.height).toBe(8);
  // The drawer itself does not scroll: only the content region does.
  expect(
    await surface.evaluate((el) => {
      el.scrollTop = 400;
      return el.scrollTop;
    }),
  ).toBe(0);
  const scroller = surface.locator(SCROLL);
  expect(
    await scroller.evaluate((el) => {
      el.scrollTop = 100;
      return el.scrollTop;
    }),
  ).toBeGreaterThan(0);
  await scroller.evaluate((el) => {
    el.scrollTop = 0;
  });
}

/** Every footer button lies inside the footer, and no label is wider than its button. */
async function expectButtonsInside(surface: Locator, count: number) {
  const footer = surface.locator(FOOTER);
  const buttons = footer.locator('button');
  await expect(buttons).toHaveCount(count);
  const footerBox = await footer.boundingBox();
  if (!footerBox) throw new Error('no footer');
  const tops: number[] = [];
  for (const button of await buttons.all()) {
    const box = await button.boundingBox();
    if (!box) throw new Error('a footer button is not rendered');
    expect(box.x).toBeGreaterThanOrEqual(footerBox.x - 0.5);
    expect(box.x + box.width).toBeLessThanOrEqual(footerBox.x + footerBox.width + 0.5);
    expect(box.y).toBeGreaterThanOrEqual(footerBox.y - 0.5);
    expect(box.y + box.height).toBeLessThanOrEqual(footerBox.y + footerBox.height + 0.5);
    expect(await button.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    tops.push(Math.round(box.y));
  }
  return tops;
}

/** Every footer button and the live region stay in the viewport without scrolling anything. */
async function expectFooterInView(surface: Locator) {
  const footer = surface.locator(FOOTER);
  for (const button of await footer.locator('button').all()) {
    await expect(button).toBeInViewport({ ratio: 1 });
  }
  await expect(footer.locator('output')).toBeInViewport();
}

/** The editor and preview columns, measured against the grid that places them. */
async function measureColumns(surface: Locator) {
  const inner = surface.locator(GRID);
  const hasBox = await inner.evaluate((el) => getComputedStyle(el).display !== 'contents');
  const grid = hasBox ? inner : surface.locator(BODY);
  const editor = surface.locator(EDITOR);
  const preview = surface.locator(PREVIEW);
  const [gridBox, editorBox, previewBox] = await Promise.all(
    [grid, editor, preview].map((part) => part.boundingBox()),
  );
  if (!gridBox || !editorBox || !previewBox) throw new Error('a column is not rendered');
  expect(await grid.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(await surface.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  return { grid: gridBox, editor: editorBox, preview: previewBox };
}

/** The number of tracks the body grid lays out: the breakpoint switch, measured. */
async function bodyTracks(surface: Locator) {
  return surface
    .locator(BODY)
    .evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').filter(Boolean).length);
}

async function expectOneColumn(surface: Locator) {
  const { grid, editor, preview } = await measureColumns(surface);
  expect(await bodyTracks(surface)).toBe(1);
  expect(Math.round(editor.width)).toBe(Math.round(grid.width));
  expect(Math.round(preview.width)).toBe(Math.round(grid.width));
  expect(preview.y).toBeGreaterThanOrEqual(editor.y + editor.height);
}

async function expectTwoColumns(surface: Locator) {
  const { grid, editor, preview } = await measureColumns(surface);
  expect(await bodyTracks(surface)).toBe(2);
  expect(editor.width).toBeLessThan(grid.width);
  expect(preview.x).toBeGreaterThanOrEqual(editor.x + editor.width);
}

/**
 * Scroll the one region to the bottom, so the preview is in frame, and prove every footer button
 * stays visible: the footer is not part of the scrolling content.
 */
async function expectFooterVisibleWithPreview(surface: Locator) {
  const footerBefore = await surface.locator(FOOTER).boundingBox();
  if (!footerBefore) throw new Error('no footer');
  await surface.locator(SCROLL).evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  // The footer is a sibling of the scroll region: scrolling the content must not move it.
  const footerAfter = await surface.locator(FOOTER).boundingBox();
  expect(footerAfter?.y).toBe(footerBefore.y);
  await expect(surface.locator(PREVIEW)).toBeInViewport();
  const viewport = surface.page().viewportSize();
  if (!viewport) throw new Error('no viewport');
  for (const button of await surface.locator(FOOTER).locator('button').all()) {
    await expect(button).toBeInViewport({ ratio: 1 });
    const box = await button.boundingBox();
    if (!box) throw new Error('a footer button is not rendered');
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
  }
}

/**
 * Focus a field and prove its 2 px ring is inside the margin the scrolling ancestor keeps for it.
 * The ring is a 2 px box-shadow, so the field's own box plus 2 px must lie inside the clip box.
 */
async function expectRingInsideScroller(field: Locator) {
  await field.focus();
  const ring = await field.evaluate((el) => {
    let node: Element | null = el.parentElement;
    let clip: Element | null = null;
    while (node) {
      const style = getComputedStyle(node);
      if (style.overflowY === 'auto' || style.overflowY === 'scroll') {
        clip = node;
        break;
      }
      node = node.parentElement;
    }
    if (!clip) throw new Error('no scrolling ancestor');
    const fieldRect = el.getBoundingClientRect();
    const clipRect = clip.getBoundingClientRect();
    return {
      field: {
        left: fieldRect.left,
        top: fieldRect.top,
        right: fieldRect.right,
        bottom: fieldRect.bottom,
      },
      clip: {
        left: clipRect.left,
        top: clipRect.top,
        right: clipRect.right,
        bottom: clipRect.bottom,
      },
    };
  });
  expect(ring.field.left - 2).toBeGreaterThanOrEqual(ring.clip.left - 0.5);
  expect(ring.field.top - 2).toBeGreaterThanOrEqual(ring.clip.top - 0.5);
  expect(ring.field.right + 2).toBeLessThanOrEqual(ring.clip.right + 0.5);
  expect(ring.field.bottom + 2).toBeLessThanOrEqual(ring.clip.bottom + 0.5);
}

/** Each editor field ends above the next label, also on a short screen (#1703). */
async function expectLabelsClear(page: Page, surface: Locator) {
  const viewport = page.viewportSize();
  if (!viewport) throw new Error('no viewport');
  for (const height of [viewport.height, 560]) {
    await page.setViewportSize({ width: viewport.width, height });
    await settle(surface);
    const gap = await surface.locator(EDITOR).evaluate((el) => {
      const [front, back] = el.querySelectorAll('textarea');
      const label = back?.previousElementSibling;
      if (!front || !label) throw new Error('no answer label');
      return label.getBoundingClientRect().top - front.getBoundingClientRect().bottom;
    });
    expect(gap).toBeGreaterThanOrEqual(0);
  }
  await page.setViewportSize(viewport);
  await settle(surface);
}

async function expectNoPageOverflow(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    ),
  ).toBe(true);
}

/** Save and stay: the notice appears in the footer and Create must stay in view with it. */
async function saveAndAddAnother(page: Page, surface: Locator) {
  const fields = surface.locator('textarea');
  await fields.nth(0).fill('What is a **spaced repetition** card?');
  await fields.nth(1).fill('A review scheduled when you are about to forget.');
  await surface
    .getByRole('button', { name: t('AppFlashcardDeckViewPage.save_and_add_another') })
    .click();
  const footer = surface.locator(FOOTER);
  await expect(footer.locator('output')).toBeVisible();
  await expectButtonsInside(surface, 3);
  await expectFooterInView(surface);
  await expect(
    surface.getByRole('button', { name: t('AppFlashcardDeckViewPage.create') }),
  ).toBeVisible();
  await expectNoPageOverflow(page);
}

for (const locale of ['en', 'pl']) {
  test(`create and edit footers fit at 375 px (${locale})`, async ({ page, context }) => {
    await signIn(page, 'student');
    await context.addCookies([
      { name: 'NEXT_LOCALE', value: locale, url: new URL(page.url()).origin },
    ]);
    await openDeck(page);
    await expect(page.locator('html')).toHaveAttribute('lang', locale);
    // Fonts differ between systems: the longest label fits by under 1 px here and was 5 px too wide
    // where #1682 was found. Wider text makes the footer prove that it does not depend on that.
    await page.addStyleTag({ content: '[role="dialog"] button { letter-spacing: 1px; }' });
    const surface = await openCreateAt(page, 375, 812);
    await expectDrawerSurface(page, surface);

    const tops = await expectButtonsInside(surface, 3);
    expect(new Set(tops).size).toBe(3);
    await expectLabelsClear(page, surface);
    await expectOneColumn(surface);
    await expectRingInsideScroller(surface.locator('textarea').nth(0));
    await expectRingInsideScroller(surface.locator('textarea').nth(1));
    await expectFooterVisibleWithPreview(surface);
    await expectNoPageOverflow(page);
    await saveAndAddAnother(page, surface);

    await page.keyboard.press('Escape');
    await expect(surface).toBeHidden();

    await page
      .getByRole('button', { name: t('A11y.more_actions_flashcard') })
      .last()
      .click();
    await page.getByRole('menuitem', { name: t('AppFlashcardDeckViewPage.menu_edit') }).click();
    await expect(surface).toBeVisible();
    await settle(surface);

    const editTops = await expectButtonsInside(surface, 2);
    expect(new Set(editTops).size).toBe(2);
    await expectLabelsClear(page, surface);
    await expectOneColumn(surface);
    await expectNoPageOverflow(page);
  });
}

test('at 768 px the card form is a one-column drawer with a stacked footer', async ({ page }) => {
  await signIn(page, 'student');
  await openDeck(page);
  const surface = await openCreateAt(page, 768, 900);
  await expectDrawerSurface(page, surface);

  const tops = await expectButtonsInside(surface, 3);
  expect(new Set(tops).size).toBe(3);
  await expectOneColumn(surface);
  await expectRingInsideScroller(surface.locator('textarea').nth(0));
  await expectRingInsideScroller(surface.locator('textarea').nth(1));
  await expectFooterVisibleWithPreview(surface);
  await expectNoPageOverflow(page);
  await saveAndAddAnother(page, surface);
});

test('at 1023 px the card form still has one column', async ({ page }) => {
  await signIn(page, 'student');
  await openDeck(page);
  const surface = await openCreateAt(page, 1023, 768);
  await expectDrawerSurface(page, surface);

  const tops = await expectButtonsInside(surface, 3);
  expect(new Set(tops).size).toBe(3);
  await expectOneColumn(surface);
});

test('at 1024 px the card form is a two-column dialog with a one-row footer', async ({ page }) => {
  await signIn(page, 'student');
  await openDeck(page);
  const surface = await openCreateAt(page, 1024, 768);
  await expect(surface).toHaveAttribute('data-slot', 'dialog-content');

  const tops = await expectButtonsInside(surface, 3);
  expect(new Set(tops).size).toBe(1);
  await expectTwoColumns(surface);
  await expectRingInsideScroller(surface.locator('textarea').nth(0));
  await expectRingInsideScroller(surface.locator('textarea').nth(1));
  await saveAndAddAnother(page, surface);
});

for (const width of [639, 640]) {
  test(`at ${width} px the card form is still the one-column drawer`, async ({ page }) => {
    await signIn(page, 'student');
    await openDeck(page);
    const surface = await openCreateAt(page, width, 900);
    await expectDrawerSurface(page, surface);

    const tops = await expectButtonsInside(surface, 3);
    expect(new Set(tops).size).toBe(3);
    await expectOneColumn(surface);
    await expectFooterVisibleWithPreview(surface);
  });
}

test('at 1280 px the card form is the two-column dialog with a one-row footer', async ({
  page,
}) => {
  await signIn(page, 'student');
  await openDeck(page);
  const surface = await openCreateAt(page, 1280, 900);
  await expect(surface).toHaveAttribute('data-slot', 'dialog-content');

  const tops = await expectButtonsInside(surface, 3);
  expect(new Set(tops).size).toBe(1);
  await expectTwoColumns(surface);
  await expectFooterInView(surface);
});

test('at 375 px dismissing the drawer with Escape asks first and keeps the footer in view', async ({
  page,
}) => {
  await signIn(page, 'student');
  await openDeck(page);
  const surface = await openCreateAt(page, 375, 812);
  const field = surface.locator('textarea').nth(0);
  await field.fill('a draft that must not be lost');

  await page.keyboard.press('Escape');
  const confirm = page.getByRole('alertdialog');
  await expect(confirm).toBeVisible();
  await expect(surface).toBeVisible();
  // The confirm is the top layer, not hidden behind the drawer.
  expect(
    await confirm.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + 16);
      return el.contains(top);
    }),
  ).toBe(true);

  await page.getByRole('button', { name: t('AppFlashcardDeckViewPage.keep_editing') }).click();
  await expect(confirm).toBeHidden();
  await expect(surface).toBeVisible();
  await settle(surface);
  await expect(field).toHaveValue('a draft that must not be lost');
  await expectDrawerRestored(page, surface, field);
  await expectNoPageOverflow(page);

  await page.keyboard.press('Escape');
  await expect(confirm).toBeVisible();
  await page.getByRole('button', { name: t('AppFlashcardDeckViewPage.discard_changes') }).click();
  await expect(surface).toBeHidden();
});

test('at 375 px dragging the drawer with a changed draft asks first', async ({ page }) => {
  await signIn(page, 'student');
  await openDeck(page);
  const surface = await openCreateAt(page, 375, 812);
  const field = surface.locator('textarea').nth(0);
  await field.fill('a draft that must not be lost');

  await dragHandleDown(page, surface, 320);
  const confirm = page.getByRole('alertdialog');
  await expect(confirm).toBeVisible();
  await expect(surface).toBeVisible();
  // The release moved the surface: this is the state that must be restored, not a plain open.
  expect(await transformOffsetY(surface)).toBeGreaterThan(100);

  await page.getByRole('button', { name: t('AppFlashcardDeckViewPage.keep_editing') }).click();
  await expect(confirm).toBeHidden();
  await expect(surface).toBeVisible();
  await settle(surface);
  await expect(field).toHaveValue('a draft that must not be lost');
  await expectDrawerRestored(page, surface, field);
  await expectNoPageOverflow(page);

  await dragHandleDown(page, surface, 320);
  await expect(confirm).toBeVisible();
  await page.getByRole('button', { name: t('AppFlashcardDeckViewPage.discard_changes') }).click();
  await expect(surface).toBeHidden();
});

test('at 375 px tapping the overlay with a changed draft asks first', async ({ page }) => {
  await signIn(page, 'student');
  await openDeck(page);
  const surface = await openCreateAt(page, 375, 812);
  const field = surface.locator('textarea').nth(0);
  await field.fill('a draft that must not be lost');

  // Above the 95dvh drawer, so the click lands on the overlay, not on the content.
  await page.mouse.click(5, 5);
  const confirm = page.getByRole('alertdialog');
  await expect(confirm).toBeVisible();
  await expect(surface).toBeVisible();

  await page.getByRole('button', { name: t('AppFlashcardDeckViewPage.keep_editing') }).click();
  await expect(confirm).toBeHidden();
  await expect(surface).toBeVisible();
  await settle(surface);
  await expect(field).toHaveValue('a draft that must not be lost');
  await expectDrawerRestored(page, surface, field);
  await expectNoPageOverflow(page);
});

/**
 * vaul drives the drawer twice: an inline `transition` for the drag and a
 * `slideFromBottom` animation for the entry. Pinning only the transition left
 * every drawer sliding in for 500 ms (the #1884 review), so this reads the
 * animation the browser actually runs.
 */
test('at 390 px the drawer enters on the house curve, inside the ceiling', async ({ page }) => {
  await signIn(page, 'student');
  await openDeck(page);
  await openCreateAt(page, 390, 844);

  const entry = await page.locator('[data-vaul-drawer]').evaluate((element) => {
    const style = getComputedStyle(element);
    return { duration: style.animationDuration, timing: style.animationTimingFunction };
  });
  const seconds = entry.duration.endsWith('ms')
    ? Number.parseFloat(entry.duration) / 1000
    : Number.parseFloat(entry.duration);

  expect(seconds, `animation-duration was ${entry.duration}`).toBeLessThanOrEqual(0.32);
  expect(entry.timing, 'the drawer runs the house curve').toBe('cubic-bezier(0.2, 0, 0, 1)');
});
