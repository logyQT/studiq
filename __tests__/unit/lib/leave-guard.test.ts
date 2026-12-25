/**
 * The ways out of a page with a changed draft (#1820). The test environment has no DOM, so
 * `window` and `document` are event targets with the few fields the guard reads.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { armLeaveGuard, guardedLeave, leaveDocument, type Proceed } from '@/lib/leave-guard';

class FakeElement {
  target = '';
  download = false;
  constructor(readonly href: string) {}
  closest() {
    return this;
  }
  hasAttribute() {
    return this.download;
  }
}

const history = Object.assign(new EventTarget(), { traverseTo: vi.fn() });
let windowTarget: EventTarget;
let documentTarget: EventTarget;
let held: Proceed[];
const push = vi.fn();
let disarm: () => void;

beforeEach(() => {
  windowTarget = Object.assign(new EventTarget(), {
    navigation: history,
    location: new URL('http://localhost/manage/roles/r-1'),
  });
  documentTarget = new EventTarget();
  vi.stubGlobal('window', windowTarget);
  vi.stubGlobal('document', documentTarget);
  vi.stubGlobal('Element', FakeElement);
  held = [];
  push.mockReset();
  history.traverseTo.mockReset();
  disarm = armLeaveGuard((proceed) => held.push(proceed), push);
});

afterEach(() => {
  disarm();
  vi.unstubAllGlobals();
});

function unload(): Event {
  const event = new Event('beforeunload', { cancelable: true });
  windowTarget.dispatchEvent(event);
  return event;
}

function click(href: string, press: object = {}, link: Partial<FakeElement> = {}): Event {
  const event = Object.assign(new Event('click', { cancelable: true }), { button: 0, ...press });
  Object.defineProperty(event, 'target', {
    value: Object.assign(new FakeElement(href), link),
  });
  documentTarget.dispatchEvent(event);
  return event;
}

function traverse(key: string, navigationType = 'traverse'): Event {
  const event = Object.assign(new Event('navigate', { cancelable: true }), {
    navigationType,
    destination: { key },
  });
  history.dispatchEvent(event);
  return event;
}

describe('armLeaveGuard', () => {
  it('asks the browser to prompt on a reload or a closed tab', () => {
    expect(unload().defaultPrevented).toBe(true);
  });

  it('asks older WebKit too, which reads only `returnValue`', () => {
    const event = Object.assign(new Event('beforeunload'), { preventDefault: vi.fn() });
    const written: unknown[] = [];
    Object.defineProperty(event, 'returnValue', {
      set: (value: unknown) => void written.push(value),
    });

    windowTarget.dispatchEvent(event);

    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(written).toEqual(['']);
  });

  it('leaves the document without a second prompt', () => {
    leaveDocument('http://localhost/login');

    expect(unload().defaultPrevented).toBe(false);
    expect(window.location.href).toStrictEqual('http://localhost/login');
  });

  it('holds a link to another page and pushes it on leave', () => {
    expect(click('http://localhost/manage/roles').defaultPrevented).toBe(true);
    expect(push).not.toHaveBeenCalled();

    held[0]?.();

    expect(push).toHaveBeenCalledWith('/manage/roles');
  });

  it('lets a link to the same page through', () => {
    expect(click('http://localhost/manage/roles/r-1#top').defaultPrevented).toBe(false);
  });

  it.each([
    ['another mouse button', { button: 1 }, {}],
    ['a modifier that opens a new tab', { metaKey: true }, {}],
    ['a link that opens a new tab', {}, { target: '_blank' }],
    ['a download', {}, { download: true }],
  ])('leaves %s to the browser', (_name, press, link) => {
    click('http://localhost/manage/roles', press, link);

    expect(held).toEqual([]);
  });

  it('leaves another origin to the browser prompt', () => {
    click('http://example.com/manage/roles');

    expect(held).toEqual([]);
  });

  it('does not hold a push the router has already rendered', () => {
    expect(traverse('next', 'push').defaultPrevented).toBe(false);
  });

  it('holds the Back button and lets the confirmed traversal through', () => {
    expect(traverse('previous').defaultPrevented).toBe(true);

    held[0]?.();

    expect(history.traverseTo).toHaveBeenCalledWith('previous');
    expect(traverse('previous').defaultPrevented).toBe(false);
  });

  it('holds a navigation made from code', () => {
    const proceed = vi.fn();

    guardedLeave(proceed);

    expect(proceed).not.toHaveBeenCalled();
    expect(held).toEqual([proceed]);
  });

  it('lets everything through once disarmed', () => {
    disarm();
    const proceed = vi.fn();

    guardedLeave(proceed);

    expect(proceed).toHaveBeenCalledOnce();
    expect(unload().defaultPrevented).toBe(false);
    expect(click('http://localhost/manage/roles').defaultPrevented).toBe(false);
    expect(traverse('previous').defaultPrevented).toBe(false);
  });
});
