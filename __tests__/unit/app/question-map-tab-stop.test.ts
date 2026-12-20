import { createElement, type EffectCallback } from 'react';
import type * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QuestionMap, type QuestionMapLabels } from '@/components/quiz/question-map';

/**
 * The suite has no DOM, so the state hooks are backed by boxes and the effects
 * are run by hand after a render when their dependencies change. This lets a
 * test change the measured width between renders, the way a ResizeObserver
 * would, without mounting a component.
 */
interface StateBox {
  value: unknown;
}

interface RecordedEffect {
  run: EffectCallback;
  deps: unknown[] | undefined;
}

const mount = vi.hoisted(() => ({
  boxes: [] as StateBox[],
  cursor: 0,
  effects: [] as RecordedEffect[],
  previousDeps: [] as Array<unknown[] | undefined>,
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof React>();
  return {
    ...actual,
    useState: (initial: unknown) => {
      const index = mount.cursor++;
      const existing = mount.boxes[index];
      const box = existing ?? { value: initial };
      if (!existing) mount.boxes[index] = box;
      return [
        box.value,
        (next: object | ((previous: unknown) => unknown)) => {
          box.value = typeof next === 'function' ? next(box.value) : next;
        },
      ];
    },
    useEffect: (run: EffectCallback, deps?: unknown[]) => {
      mount.effects.push({ run, deps });
    },
    useLayoutEffect: () => {},
  };
});

const labels: QuestionMapLabels = {
  mapLabel: 'Map',
  questionOf: (index) => `Question ${index + 1}`,
  stateAnswered: 'answered',
  stateUnanswered: 'unanswered',
  statePassed: 'passed',
  stateCurrent: 'current',
  legendPassed: 'passed',
  legendMore: 'more',
  more: 'Show all questions',
  less: 'Collapse map',
};

function sameDeps(previous: unknown[] | undefined, next: unknown[] | undefined): boolean {
  if (previous === undefined || next === undefined) return previous === next;
  return (
    previous.length === next.length && previous.every((dep, index) => Object.is(dep, next[index]))
  );
}

function renderPass(): string {
  mount.cursor = 0;
  mount.effects = [];
  return renderToStaticMarkup(
    createElement(QuestionMap, {
      total: 50,
      current: 0,
      stateOf: () => 'unanswered',
      onJump: () => {},
      labels,
    }),
  );
}

function flushChangedEffects(): void {
  const effects = mount.effects;
  effects.forEach((effect, index) => {
    if (!sameDeps(mount.previousDeps[index], effect.deps)) {
      effect.run();
    }
    mount.previousDeps[index] = effect.deps;
  });
}

function tabStops(markup: string): string[] {
  return [...markup.matchAll(/<button[^>]*data-cell-key="([^"]+)"[^>]*tabindex="0"[^>]*>/g)].map(
    (match) => match[1] ?? '',
  );
}

/** Change the measured width (and optionally the tab stop) and run the resulting effects. */
function resize(width: number, tabStop?: string): string {
  const widthBox = mount.boxes[1];
  const tabStopBox = mount.boxes[2];
  if (!widthBox || !tabStopBox) throw new Error('the map did not allocate its state');
  widthBox.value = width;
  if (tabStop !== undefined) tabStopBox.value = tabStop;
  renderPass();
  flushChangedEffects();
  const markup = renderPass();
  flushChangedEffects();
  return markup;
}

describe('QuestionMap tab stop', () => {
  beforeEach(() => {
    mount.boxes = [];
    mount.cursor = 0;
    mount.effects = [];
    mount.previousDeps = [];
    renderPass();
    flushChangedEffects();
  });

  it('rebases to the current question when the tab stop leaves the rendered window', () => {
    const wide = resize(800, '19');
    expect(tabStops(wide)).toEqual(['19']);

    const narrow = resize(400);
    expect(tabStops(narrow)).toEqual(['0']);
  });

  it('preserves the tab stop when it stays in the rendered layout', () => {
    expect(tabStops(resize(800, '19'))).toEqual(['19']);
    expect(tabStops(resize(600))).toEqual(['19']);
  });
});
