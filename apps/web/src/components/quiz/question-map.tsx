'use client';

import { Button } from '@studiq/ui';
import { ChevronUp } from 'lucide-react';
import {
  type KeyboardEvent,
  type MouseEvent,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import {
  QUESTION_MAP_NARROW_WIDTH,
  type QuestionCellState,
  questionGridColumns,
  questionGridSlice,
  questionWindowSlice,
} from '@/components/quiz/question-map-helpers';
import { cn } from '@/lib/utils';

export interface QuestionMapLabels {
  mapLabel: string;
  /** The cell's position sentence, e.g. „Pytanie 9 z 80”. */
  questionOf: (index: number) => string;
  stateAnswered: string;
  stateUnanswered: string;
  statePassed: string;
  stateCurrent: string;
  legendPassed: string;
  legendMore: string;
  more: string;
  less: string;
}

export interface QuestionMapProps {
  total: number;
  /** 0-based index of the current question. */
  current: number;
  stateOf: (index: number) => QuestionCellState;
  onJump: (index: number) => void;
  labels: QuestionMapLabels;
  /** The card's heading, the focus target after a keyboard jump. */
  headingRef?: RefObject<HTMLDivElement | null>;
}

type MoreSlot = 'window' | 'lead' | 'trail';
type MapMode = 'grid' | 'window' | 'sheet';

const CELL_BASE =
  'relative grid shrink-0 cursor-pointer place-items-center rounded-md border font-semibold tabular-nums focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring';

/**
 * The quiz question map. It renders one numbered cell per question, or a
 * five-cell window on a narrow container, and reports the chosen index to the
 * page; the page owns the attempt and the answer state.
 */
export function QuestionMap({
  total,
  current,
  stateOf,
  onJump,
  labels,
  headingRef,
}: QuestionMapProps) {
  const mapId = useId();
  const [open, setOpen] = useState(false);
  const [width, setWidth] = useState<number | null>(null);
  const [tabStop, setTabStop] = useState(String(current));
  const mapRef = useRef<HTMLFieldSetElement>(null);
  const collapseRef = useRef<HTMLButtonElement>(null);
  const returnFocusRef = useRef<MoreSlot | null>(null);
  const pendingFocusRef = useRef<'collapse' | 'more' | null>(null);
  const jumpFocusRef = useRef<'heading' | 'cell' | null>(null);

  const narrow = width !== null && width > 0 && width < QUESTION_MAP_NARROW_WIDTH;

  useLayoutEffect(() => {
    const map = mapRef.current;
    if (!map) return undefined;
    const measure = () => {
      if (map.clientWidth > 0) setWidth(map.clientWidth);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(map);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    setTabStop(String(current));
  }, [current]);

  useLayoutEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (open) {
      const currentCell = map.querySelector<HTMLElement>(`[data-index="${current}"]`);
      if (currentCell && map.scrollHeight > map.clientHeight + 1) {
        map.scrollTop = currentCell.offsetTop - map.clientHeight / 2 + currentCell.offsetHeight / 2;
      }
      if (pendingFocusRef.current === 'collapse') {
        pendingFocusRef.current = null;
        collapseRef.current?.focus({ preventScroll: true });
      }
      return;
    }
    if (pendingFocusRef.current === 'more') {
      pendingFocusRef.current = null;
      const slot = returnFocusRef.current;
      const target =
        (slot ? map.querySelector<HTMLElement>(`[data-cell-key="more-${slot}"]`) : null) ??
        map.querySelector<HTMLElement>('[data-more]');
      const key = target?.dataset.cellKey;
      if (key) setTabStop(key);
      target?.focus({ preventScroll: true });
    }
  }, [open, current]);

  useLayoutEffect(() => {
    const target = jumpFocusRef.current;
    if (!target) return;
    jumpFocusRef.current = null;
    if (target === 'heading') {
      headingRef?.current?.focus({ preventScroll: true });
      return;
    }
    mapRef.current
      ?.querySelector<HTMLElement>(`[data-index="${current}"]`)
      ?.focus({ preventScroll: true });
  }, [current, headingRef]);

  let mode: MapMode;
  let indices: number[];
  let leadMore: MoreSlot | null = null;
  let trailMore: MoreSlot | null = null;

  if (narrow) {
    if (open) {
      mode = 'sheet';
      indices = Array.from({ length: Math.max(0, total) }, (_, index) => index);
    } else {
      mode = 'window';
      indices = questionWindowSlice(current, total);
      trailMore = 'window';
    }
  } else {
    mode = 'grid';
    if (open || width === null) {
      indices = Array.from({ length: Math.max(0, total) }, (_, index) => index);
    } else {
      const slice = questionGridSlice(current, total, questionGridColumns(width));
      indices = slice.indices;
      if (slice.lead) leadMore = 'lead';
      if (slice.trail) trailMore = 'trail';
    }
  }

  const renderedKeys = indices.map(String);
  if (leadMore) renderedKeys.push(`more-${leadMore}`);
  if (trailMore) renderedKeys.push(`more-${trailMore}`);
  const renderedKeyList = renderedKeys.join('|');
  const tabStopVisible = renderedKeys.includes(tabStop);

  useEffect(() => {
    if (!tabStopVisible) {
      setTabStop((value) => (renderedKeyList.split('|').includes(value) ? value : String(current)));
    }
  }, [tabStopVisible, current, renderedKeyList]);

  const mapClass = cn(
    'relative min-w-0',
    mode === 'grid' && 'flex flex-wrap gap-1',
    mode === 'window' && 'grid w-full grid-cols-6 gap-2',
    mode === 'sheet' &&
      'grid max-h-[252px] w-full grid-cols-5 gap-2 overflow-y-auto overscroll-contain pr-0.5',
  );
  const cellSizeClass =
    mode === 'grid' ? 'size-[30px] text-[12.5px]' : 'h-11 w-full min-w-0 text-[13.5px]';
  const moreClass = cn(
    CELL_BASE,
    cellSizeClass,
    'border-input bg-muted leading-none font-bold text-foreground hover:border-foreground hover:bg-accent',
  );
  const legendItems = [
    { className: 'border border-input', label: labels.stateUnanswered },
    { className: 'border border-foreground bg-foreground', label: labels.stateAnswered },
    { className: 'border-2 border-ring', label: labels.stateCurrent },
    { className: 'border border-dashed border-input', label: labels.legendPassed },
    { className: 'border border-input bg-muted', label: labels.legendMore },
  ];

  function cellLabel(index: number, state: QuestionCellState, isCurrent: boolean): string {
    const word =
      state === 'answered'
        ? labels.stateAnswered
        : state === 'passed'
          ? labels.statePassed
          : labels.stateUnanswered;
    return `${labels.questionOf(index)}, ${isCurrent ? `${labels.stateCurrent}, ${word}` : word}`;
  }

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    const map = mapRef.current;
    if (!map) return;
    const cells = Array.from(map.querySelectorAll<HTMLElement>('[data-map-cell]'));
    if (cells.length === 0) return;
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const activeIndex = active ? cells.indexOf(active) : -1;
    if (activeIndex < 0) return;

    let nextIndex: number;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      nextIndex = (activeIndex + 1) % cells.length;
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      nextIndex = (activeIndex - 1 + cells.length) % cells.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = cells.length - 1;
    } else {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    const target = cells[nextIndex];
    if (!target) return;
    const key = target.dataset.cellKey;
    if (key !== undefined) setTabStop(key);
    target.focus();
  }

  function jumpTo(index: number, event: MouseEvent<HTMLButtonElement>) {
    const viaKeyboard = event.detail === 0;
    if (index === current) {
      if (viaKeyboard) headingRef?.current?.focus({ preventScroll: true });
      return;
    }
    jumpFocusRef.current = viaKeyboard ? 'heading' : 'cell';
    setTabStop(String(index));
    onJump(index);
  }

  function openFrom(slot: MoreSlot) {
    returnFocusRef.current = slot;
    pendingFocusRef.current = 'collapse';
    setTabStop(String(current));
    setOpen(true);
  }

  function closeMap() {
    pendingFocusRef.current = 'more';
    setOpen(false);
  }

  function renderMore(slot: MoreSlot) {
    const key = `more-${slot}`;
    return (
      <button
        key={key}
        type="button"
        data-map-cell=""
        data-cell-key={key}
        data-more={slot}
        tabIndex={tabStop === key ? 0 : -1}
        aria-label={labels.more}
        aria-expanded={open}
        aria-controls={mapId}
        className={moreClass}
        onKeyDown={handleKeyDown}
        onClick={() => openFrom(slot)}
      >
        <span aria-hidden="true">…</span>
      </button>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <fieldset
        ref={mapRef}
        id={mapId}
        aria-label={labels.mapLabel}
        className={cn('m-0 min-w-0 border-0 p-0', mapClass)}
      >
        {leadMore && renderMore(leadMore)}
        {indices.map((index) => {
          const state = stateOf(index);
          const isCurrent = index === current;
          const key = String(index);
          return (
            <button
              key={index}
              type="button"
              data-map-cell=""
              data-index={index}
              data-cell-key={key}
              data-state={state}
              data-current={isCurrent ? 'true' : 'false'}
              tabIndex={tabStop === key ? 0 : -1}
              aria-label={cellLabel(index, state, isCurrent)}
              aria-current={isCurrent ? 'step' : undefined}
              className={cn(
                CELL_BASE,
                cellSizeClass,
                state === 'answered' &&
                  'border-foreground bg-foreground text-card hover:border-foreground',
                state === 'passed' &&
                  'border-dashed border-input bg-transparent text-muted-foreground hover:border-foreground hover:text-foreground',
                state === 'unanswered' &&
                  'border-input bg-transparent text-muted-foreground hover:border-foreground hover:text-foreground',
                isCurrent && 'shadow-[0_0_0_2px_var(--ring)]',
              )}
              onKeyDown={handleKeyDown}
              onClick={(event) => jumpTo(index, event)}
            >
              <span
                className={cn(
                  state === 'passed' &&
                    'underline decoration-dashed decoration-[1.5px] underline-offset-[3px] decoration-input',
                )}
              >
                {index + 1}
              </span>
            </button>
          );
        })}
        {trailMore && renderMore(trailMore)}
      </fieldset>
      {open && (
        <div className="flex justify-end">
          <Button
            ref={collapseRef}
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 px-2"
            onClick={closeMap}
          >
            {labels.less}
            <ChevronUp aria-hidden="true" data-icon="inline-end" />
          </Button>
        </div>
      )}
      {!narrow && (
        <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1.5 text-[11.5px] text-muted-foreground">
          {legendItems.map((item) => (
            <span key={item.label} className="inline-flex items-center gap-1.5 whitespace-nowrap">
              <span
                aria-hidden="true"
                className={cn('h-2.5 w-[15px] shrink-0 rounded-[3px] border', item.className)}
              />
              {item.label}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
