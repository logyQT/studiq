/**
 * Guard for #1843: the quiz row and the builder header share one action menu.
 *
 * The menu writes the quiz through the row's own `PUT`, confirms before any
 * copy runs, keeps Duplicate in the menu with `aria-disabled` plus the reason
 * while the builder has unsaved edits, opens the free ad-hoc assignment path,
 * and deletes only from a confirmation that names the quiz. Delete is withheld
 * without the `quiz.templates` entitlement. Each dialog is a plain component,
 * so its labels, its disabled submit and its confirm handler are asserted here
 * without a DOM; the surfaces that mount the controller are pinned at the
 * source level, the way other hook-using screens are in this suite.
 */

import fs from 'node:fs';
import path from 'node:path';
import type * as React from 'react';
import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type * as Ui from '@studiq/ui';
import { Button } from '@studiq/ui';
import { Copy, Trash2 } from 'lucide-react';
import {
  duplicateUnavailableReason,
  QuizConfirmDialog,
  QuizEditFieldDialog,
  quizAssignmentHref,
  quizMenuSlots,
} from '@/components/quizzes/quiz-action-menu';
import {
  ActionMenuItem,
  ActionMenuUnavailableItem,
} from '@/components/shared/action-menu/action-menu';

// The dialog parts render through a portal, which a static render skips, so they
// become plain wrappers and each dialog's own markup is what the assertions read.
vi.mock('@studiq/ui', async (importOriginal) => {
  const react = await vi.importActual<typeof React>('react');
  const wrapper = ({ children }: { children?: React.ReactNode }) =>
    react.createElement('div', null, children);
  return {
    ...(await importOriginal<typeof Ui>()),
    Dialog: wrapper,
    DialogContent: wrapper,
    DialogDescription: wrapper,
    DialogFooter: wrapper,
    DialogHeader: wrapper,
    DialogTitle: wrapper,
  };
});

const noop = () => {};

function findAll(node: ReactNode, type: unknown): ReactElement[] {
  const found: ReactElement[] = [];
  const walk = (child: ReactNode): void => {
    if (Array.isArray(child)) {
      child.forEach(walk);
      return;
    }
    if (!isValidElement<{ children?: ReactNode }>(child)) return;
    if (child.type === type) found.push(child);
    walk(child.props.children);
  };
  walk(node);
  return found;
}

function propsOf(node: ReactNode): Record<string, unknown> {
  if (!isValidElement<Record<string, unknown>>(node)) throw new Error('not an element');
  return node.props;
}

function callbackOf(node: ReactElement, name: 'onClick' | 'onSelect'): () => void {
  const callback = propsOf(node)[name];
  if (typeof callback !== 'function') throw new Error(`the element has no ${name}`);
  return () => {
    Reflect.apply(callback, undefined, []);
  };
}

/** The menu item carrying `label`; a missing item fails here, not in an assertion. */
function itemLabeled(items: ReactElement[], label: string): ReactElement {
  const item = items.find((candidate) => propsOf(candidate).children === label);
  if (!item) throw new Error(`the menu has no ${label} item`);
  return item;
}

function submitButton(markup: string): string {
  return markup.match(/<button[^>]*type="submit"[^>]*>/)?.[0] ?? '';
}

/** A disabled save shows as an attribute; the button classes contain "disabled:". */
const DISABLED_ATTRIBUTE = /\sdisabled(?:=""|\s|>)/;

describe('duplicate availability', () => {
  it('states the reason only while an unsaved edit would be missing from the copy', () => {
    expect(duplicateUnavailableReason(true, 'Save your changes first')).toBe(
      'Save your changes first',
    );
    expect(duplicateUnavailableReason(false, 'Save your changes first')).toBeUndefined();
  });
});

const menuCallbacks = () => ({
  onRename: vi.fn(),
  onDescription: vi.fn(),
  onDuplicate: vi.fn(),
  onAssignment: vi.fn(),
  onDelete: vi.fn(),
});

describe('quiz menu items', () => {
  const labels = {
    renameLabel: 'Rename',
    descriptionLabel: 'Edit description',
    duplicateLabel: 'Duplicate',
    assignmentLabel: 'Create assignment',
    deleteLabel: 'Delete',
    canDelete: true,
  };

  it('offers rename, description, duplicate and assignment in that order', () => {
    const handlers = menuCallbacks();

    const slots = quizMenuSlots({ ...labels, ...handlers });

    expect(slots.edit).toEqual({ label: 'Rename', onSelect: handlers.onRename });

    const items = findAll(slots.actions, ActionMenuItem);
    expect(items.map((item) => propsOf(item).children)).toEqual([
      'Edit description',
      'Duplicate',
      'Create assignment',
    ]);

    for (const item of items) callbackOf(item, 'onSelect')();
    expect(handlers.onRename).not.toHaveBeenCalled();
    expect(handlers.onDescription).toHaveBeenCalledTimes(1);
    expect(handlers.onDuplicate).toHaveBeenCalledTimes(1);
    expect(handlers.onAssignment).toHaveBeenCalledTimes(1);
    expect(handlers.onDelete).not.toHaveBeenCalled();
  });

  it('puts Delete in the kit’s destructive slot, after every other group', () => {
    const handlers = menuCallbacks();

    const slots = quizMenuSlots({ ...labels, ...handlers });

    expect(slots.deleteAction).toEqual({ label: 'Delete', onSelect: handlers.onDelete });
  });

  it('leaves Delete out without the quiz.templates entitlement', () => {
    const slots = quizMenuSlots({
      ...labels,
      canDelete: false,
      ...menuCallbacks(),
    });

    expect(slots.deleteAction).toBeUndefined();
    // The free assignment path is not gated: unentitled, only the write goes.
    expect(findAll(slots.actions, ActionMenuItem).map((item) => propsOf(item).children)).toContain(
      'Create assignment',
    );
  });

  it('builds the assignment route the detail header links to', () => {
    expect(quizAssignmentHref('quiz-1')).toBe('/edu/assignments/new?quizId=quiz-1');
  });

  it('keeps Duplicate in the menu with the reason instead of hiding it when unsaved', () => {
    const slots = quizMenuSlots({
      ...labels,
      unsavedReason: 'Save your changes before you duplicate the quiz',
      ...menuCallbacks(),
    });

    const duplicate = itemLabeled(findAll(slots.actions, ActionMenuUnavailableItem), 'Duplicate');

    expect(propsOf(duplicate).reason).toBe('Save your changes before you duplicate the quiz');
  });

  it('leaves Duplicate available when the quiz has no unsaved edits', () => {
    const slots = quizMenuSlots({
      ...labels,
      unsavedReason: undefined,
      ...menuCallbacks(),
    });

    const available = itemLabeled(findAll(slots.actions, ActionMenuItem), 'Duplicate');
    expect(propsOf(available).onSelect).toEqual(expect.any(Function));
    expect(findAll(slots.actions, ActionMenuUnavailableItem)).toEqual([]);
  });
});

describe('duplicate confirmation', () => {
  const props = {
    open: true,
    onOpenChange: vi.fn(),
    icon: Copy,
    title: 'Duplicate quiz?',
    description: 'Create a copy of Chapter 5 and open it in the builder?',
    confirmLabel: 'Duplicate',
    cancelLabel: 'Cancel',
    pending: false,
    onConfirm: vi.fn(),
  };

  it('names the quiz and the action', () => {
    const markup = renderToStaticMarkup(createElement(QuizConfirmDialog, props));

    expect(markup).toContain('Duplicate quiz?');
    expect(markup).toContain('Create a copy of Chapter 5');
  });

  it('runs the copy only from the confirm control, never while the dialog renders', () => {
    const tree = QuizConfirmDialog(props);
    const [cancel, confirm] = findAll(tree, Button);

    expect(props.onConfirm).not.toHaveBeenCalled();

    if (!cancel || !confirm) throw new Error('the dialog needs both controls');
    expect(propsOf(confirm).children).toEqual([expect.anything(), props.confirmLabel]);
    callbackOf(confirm, 'onClick')();
    expect(props.onConfirm).toHaveBeenCalledTimes(1);

    callbackOf(cancel, 'onClick')();
    expect(props.onOpenChange).toHaveBeenCalledWith(false);
  });
});

describe('delete confirmation', () => {
  const props = {
    open: true,
    onOpenChange: vi.fn(),
    icon: Trash2,
    destructive: true,
    title: 'Delete quiz?',
    description: 'Delete Chapter 5? This cannot be undone.',
    confirmLabel: 'Delete',
    cancelLabel: 'Cancel',
    pending: false,
    onConfirm: vi.fn(),
  };

  it('names the quiz and says the delete cannot be undone', () => {
    const markup = renderToStaticMarkup(createElement(QuizConfirmDialog, props));

    expect(markup).toContain('Delete quiz?');
    expect(markup).toContain('Delete Chapter 5?');
    expect(markup).toContain('This cannot be undone.');
  });

  it('deletes only from the destructive confirm, never while the dialog renders', () => {
    const tree = QuizConfirmDialog(props);
    const [cancel, confirm] = findAll(tree, Button);

    expect(props.onConfirm).not.toHaveBeenCalled();

    if (!cancel || !confirm) throw new Error('the dialog needs both controls');
    expect(propsOf(confirm).variant).toBe('destructive');
    callbackOf(confirm, 'onClick')();
    expect(props.onConfirm).toHaveBeenCalledTimes(1);

    callbackOf(cancel, 'onClick')();
    expect(props.onOpenChange).toHaveBeenCalledWith(false);
  });
});

describe('quiz field dialog', () => {
  const base = {
    open: true,
    onOpenChange: noop,
    fieldId: 'quiz-rename',
    title: 'Rename quiz',
    description: 'The new name appears on the quiz card and in every assignment.',
    label: 'Quiz name',
    placeholder: 'Quiz name',
    maxLength: 200,
    required: true,
    submitLabel: 'Save',
    cancelLabel: 'Cancel',
    pending: false,
    onSubmit: noop,
  };

  it('blocks an empty required name', () => {
    const markup = renderToStaticMarkup(
      createElement(QuizEditFieldDialog, { ...base, value: '', multiline: false }),
    );

    expect(markup).toContain('Rename quiz');
    expect(markup).toContain('Quiz name');
    expect(submitButton(markup)).toMatch(DISABLED_ATTRIBUTE);
  });

  it('seeds the saved value and allows the save', () => {
    const markup = renderToStaticMarkup(
      createElement(QuizEditFieldDialog, { ...base, value: 'Chapter 5', multiline: false }),
    );

    expect(markup).toContain('value="Chapter 5"');
    expect(submitButton(markup)).not.toMatch(DISABLED_ATTRIBUTE);
  });

  it('renders the description as a multiline field', () => {
    const markup = renderToStaticMarkup(
      createElement(QuizEditFieldDialog, {
        ...base,
        fieldId: 'quiz-description',
        title: 'Edit description',
        label: 'Description',
        required: false,
        multiline: true,
        value: '',
        maxLength: 2000,
      }),
    );

    expect(markup).toContain('<textarea');
    expect(markup).toMatch(/maxlength="2000"/i);
  });
});

const ROOT = process.cwd();
const LIST = 'apps/web/src/app/(frontend)/edu/quizzes/quizzes-client.tsx';
const CARD = 'apps/web/src/components/quizzes/quiz-card.tsx';
const BUILDER = 'apps/web/src/app/(frontend)/edu/quizzes/[id]/edit/edit-client.tsx';
const MENU = 'apps/web/src/components/quizzes/quiz-action-menu.tsx';

const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf8');

describe.each([CARD, BUILDER])('%s', (file) => {
  it('renders the shared quiz action menu, not the old standalone duplicate control', () => {
    const text = read(file);

    expect(text).toContain('<QuizActionMenu');
    expect(text).not.toContain('DuplicateQuizButton');
    expect(text).not.toContain('DropdownMenu');
  });
});

describe('quiz list screen', () => {
  const text = read(LIST);

  it('renders through the shared collection frame with the client-side filter source', () => {
    expect(text).toContain('useCollectionScreen<QuizRow>');
    expect(text).toContain('<CollectionScreen<QuizRow>');
    expect(text).toContain('clientRows: quizCollectionRow');
    expect(text).toContain('groupFilter: false');
    expect(text).toContain("persistKey: 'quiz_library_filters'");
  });

  it('has no page header and no ad-hoc card grid', () => {
    expect(text).not.toContain('ListPageHeader');
    expect(text).not.toContain('md:grid-cols-2');
  });

  it('keeps the entitlement gate in front of the toolbar, the rows and the create action', () => {
    expect(text).toContain('if (!canTemplates)');
    expect(text).toContain('<PlanLockedCard');
    // The library and its toolbar render only inside the entitled branch.
    expect(text.indexOf('<QuizzesLibrary')).toBeGreaterThan(text.indexOf('if (!canTemplates)'));
    expect(text).toContain('canDelete={canTemplates}');
  });
});

describe('quiz builder header', () => {
  const text = read(BUILDER);

  it('shows the quiz name and description in the title slot, beside the shared menu', () => {
    expect(text).toContain("{name || t('title')}");
    expect(text).toContain('{description && (');
    expect(text.indexOf('<QuizActionMenu')).toBeGreaterThan(text.indexOf('{name ||'));
  });

  it('renders an unknown id through the shared not-found state', () => {
    expect(text).toContain('<EntityNotFound');
    expect(text).toContain('titleKey="quiz_not_found"');
    expect(text).toContain("href: '/edu/quizzes'");
  });
});

describe('quiz row card', () => {
  const text = read(CARD);

  it('uses the shared card primitives with the quiz glyph', () => {
    for (const primitive of ['<CardRow', '<CardPanel', '<CardOpenButton', 'glyph="quiz"']) {
      expect(text).toContain(primitive);
    }
  });

  it('shows the question count and the update date in both row and panel', () => {
    expect(text).toContain("t('questions', { count: questionCount })");
    expect(text).toContain('{formatDate(quiz.updated_at, locale)}');
    expect(text).toContain("t('last_updated', { date: formatDateTime(quiz.updated_at, locale) })");
  });

  it('puts the menu in the row end and in the panel’s hover corner', () => {
    expect(text).toContain("menu={menu('-mr-1')}");
    expect(text).toContain('{menu()}');
    expect(text).toContain('group-hover:opacity-100');
  });

  it('stops a menu or dialog click from opening the quiz page', () => {
    expect(text).toContain('event.stopPropagation()');
  });
});

describe('quiz action menu controller', () => {
  const text = read(MENU);

  it('opens the confirmation from the duplicate item and copies only from its confirm', () => {
    expect(text).toContain('onDuplicate: () => setConfirmOpen(true)');
    expect(text).toContain('onConfirm={() => {');
    expect(text).toContain('void duplicate();');
  });

  it('opens the delete confirmation from the item and deletes only from its confirm', () => {
    expect(text).toContain('onDelete: () => setDeleteOpen(true)');
    expect(text).toContain('void removeQuiz();');
  });

  it('opens the free ad-hoc assignment path from the assignment item', () => {
    expect(text).toContain('onAssignment: () => router.push(quizAssignmentHref(quiz.id))');
  });

  it('withholds Delete from both surfaces without the entitlement', () => {
    for (const surface of [LIST, BUILDER]) {
      expect(read(surface)).toContain('canDelete={canTemplates}');
    }
  });

  it('leaves the builder for the list after a delete, and refreshes the list card', () => {
    expect(read(BUILDER)).toContain("onDeleted={() => router.push('/edu/quizzes')}");
    // The list row stays: the mutation invalidates `quizKeys.all`, so the card
    // disappears on the refetch instead of a navigation.
    expect(read(LIST)).not.toContain('onDeleted');
  });
});
