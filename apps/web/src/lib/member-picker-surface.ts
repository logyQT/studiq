/**
 * The add-members picker is a bottom drawer below `lg` and the dialog from `lg`
 * (1024 px). The list below it switches in CSS at the same `lg`, so the page
 * never shows stacked rows beside a centred dialog.
 */
export const MEMBER_PICKER_DESKTOP_MIN_WIDTH = 1024;

export type MemberPickerSurface = 'dialog' | 'drawer';

/**
 * The surface for a viewport width. `null` is the server render: the drawer is
 * the narrow surface, so it renders first when no width is known.
 */
export function resolveMemberPickerSurface(viewportWidth: number | null): MemberPickerSurface {
  if (viewportWidth === null) return 'drawer';
  return viewportWidth >= MEMBER_PICKER_DESKTOP_MIN_WIDTH ? 'dialog' : 'drawer';
}
