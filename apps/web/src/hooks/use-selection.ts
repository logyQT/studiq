'use client';

import { useCallback, useEffect, useState } from 'react';
import { overlayOpen } from '@/lib/shortcuts';

/**
 * True when every id is selected. Ids that are selected but no longer listed (a filter or a
 * reload changed the list) do not count against "all selected".
 */
export function isAllSelected<T extends string>(ids: readonly T[], selected: ReadonlySet<T>) {
  return ids.length > 0 && ids.every((id) => selected.has(id));
}

export function useSelection<T extends string>() {
  const [selectedIds, setSelectedIds] = useState<Set<T>>(new Set());
  const [isSelecting, setIsSelecting] = useState(false);

  const toggleSelect = useCallback((id: T) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const handleSelectAll = useCallback((ids: T[]) => {
    setSelectedIds(new Set(ids));
  }, []);

  const handleDeselectAll = useCallback(() => {
    setSelectedIds(new Set());
  }, []);

  const handleClearSelection = useCallback(() => {
    setSelectedIds(new Set());
    setIsSelecting(false);
  }, []);

  const handleEnterSelectionMode = useCallback((id: T) => {
    setIsSelecting(true);
    setSelectedIds(new Set([id]));
  }, []);

  useEffect(() => {
    if (!isSelecting) return undefined;
    const onKeyDown = (e: KeyboardEvent) => {
      // A dialog owns Escape while it is open; the selection stays until the layer closes.
      if (e.key === 'Escape' && !overlayOpen()) {
        e.preventDefault();
        handleClearSelection();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isSelecting, handleClearSelection]);

  return {
    selectedIds,
    setSelectedIds,
    isSelecting,
    setIsSelecting,
    toggleSelect,
    handleSelectAll,
    handleDeselectAll,
    handleClearSelection,
    handleEnterSelectionMode,
  };
}
