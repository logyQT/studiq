/**
 * Guard for the collection create button (#1802 correction, D4).
 *
 * Each collection keeps its top-right menu and gains a floating create button:
 * the button is the create action, and the menu holds only the actions that are
 * left. The frame is rendered straight here — it holds no state of its own — so
 * the button's handler and the menu's list are read from the tree it returns.
 */

import { createTranslator } from 'next-intl';
import { CheckSquare, type LucideIcon, Upload } from 'lucide-react';
import { isValidElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { findElementOfType } from '#test/helpers/react-tree';
import {
  CollectionScreen,
  type CollectionScreenState,
} from '@/components/shared/collection-screen';
import { MobileActionMenu } from '@/components/shared/action-menu/mobile-action-menu';
import { MobileCreateFab } from '@/components/shared/mobile-create-fab';
import en from '@/i18n/messages/en.json';

const t = createTranslator({ locale: 'en', messages: en, namespace: 'Common' });

type Row = { id: string };

function screenState(isSelecting: boolean): CollectionScreenState<Row> {
  const selection = {
    selectedIds: new Set<string>(),
    setSelectedIds: () => {},
    isSelecting,
    setIsSelecting: () => {},
    toggleSelect: () => {},
    handleSelectAll: () => {},
    handleDeselectAll: () => {},
    handleClearSelection: () => {},
    handleEnterSelectionMode: () => {},
  };
  const state = {
    searchInput: '',
    setSearchInput: () => {},
    debouncedSearch: '',
    owner: 'all',
    setOwner: () => {},
    groupIds: [],
    setGroupIds: () => {},
    effectiveGroupIds: [],
    sortBy: 'created_at',
    sortOrder: 'desc',
    setSort: () => {},
    clearFilters: () => {},
    groupOptions: [],
    myGroupIds: [],
    groupNameMap: new Map(),
    groupsData: [],
    items: [],
    total: 0,
    isLoading: false,
    isError: false,
    orgsPending: false,
    refetch: () => {},
    hasNextPage: false,
    isFetchingNextPage: false,
    loadMoreRef: { current: null },
    emptyView: { kind: 'collection-empty' },
    selection,
    dialogOpen: false,
    editing: null,
    openNonce: 0,
    openDialog: () => {},
    openCreate: () => {},
    openEdit: () => {},
    closeDialog: () => {},
    deleteId: null,
    setDeleteId: () => {},
    create: { mutateAsync: async () => {} },
    update: { mutateAsync: async () => {} },
    remove: { mutateAsync: async () => {} },
    batchDelete: { mutateAsync: async () => {} },
  };
  // The frame reads state only; the mutation results' other fields are never called here.
  // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- a partial fake of the frame state
  return state as unknown as CollectionScreenState<Row>;
}

function frame(options: {
  isSelecting: boolean;
  createLabel: string;
  onCreate: () => void;
  menu: { icon: LucideIcon; label: string; onClick: () => void }[];
}) {
  return CollectionScreen({
    t,
    screen: screenState(options.isSelecting),
    skeleton: null,
    emptyIcon: null,
    emptyTitle: 'Nothing yet',
    noResultsSubject: 'decks',
    renderCard: () => null,
    deleteLabels: { title: 'Delete?', description: '' },
    deletedMessage: 'Deleted',
    mobileActions: options.menu,
    createAction: { label: options.createLabel, onClick: options.onCreate },
  });
}

const collections = [
  {
    name: 'decks',
    createLabel: 'New Deck',
    menu: [
      { icon: Upload, label: 'Import', onClick: () => {} },
      { icon: CheckSquare, label: 'Select Cards', onClick: () => {} },
    ],
  },
  {
    name: 'topics',
    createLabel: 'New Topic',
    menu: [{ icon: CheckSquare, label: 'Select Topics', onClick: () => {} }],
  },
  {
    name: 'question banks',
    createLabel: 'New Bank',
    menu: [{ icon: CheckSquare, label: 'Select Banks', onClick: () => {} }],
  },
] as const;

describe('collection create fab', () => {
  for (const collection of collections) {
    it(`runs ${collection.name} create once and keeps the rest in the menu`, () => {
      const onCreate = vi.fn<() => void>();
      const tree = frame({
        isSelecting: false,
        createLabel: collection.createLabel,
        onCreate,
        menu: [...collection.menu],
      });

      const fab = findElementOfType(tree, MobileCreateFab);
      if (!isValidElement<{ label: string; onCreate: () => void }>(fab)) {
        throw new Error('no create button');
      }
      expect(fab.props.label).toBe(collection.createLabel);

      fab.props.onCreate();
      expect(onCreate).toHaveBeenCalledTimes(1);

      const menu = findElementOfType(tree, MobileActionMenu);
      if (!isValidElement<{ actions: { label: string }[] }>(menu)) {
        throw new Error('no action menu');
      }
      expect(menu.props.actions.map((action) => action.label)).toEqual(
        collection.menu.map((action) => action.label),
      );
    });

    it(`hides the ${collection.name} create button while selecting`, () => {
      const tree = frame({
        isSelecting: true,
        createLabel: collection.createLabel,
        onCreate: () => {},
        menu: [...collection.menu],
      });

      expect(findElementOfType(tree, MobileCreateFab)).toBeNull();
    });
  }
});
