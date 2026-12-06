/**
 * The add-members picker is a bottom drawer below `lg` and the dialog from `lg`.
 * `matchMedia` runs the `(min-width: 1024px)` query that the `lg:` utilities
 * compile to, so the picker and the list beside it switch on one definition,
 * with no integer rounding between them.
 */
export const MEMBER_PICKER_DESKTOP_QUERY = '(min-width: 1024px)';

export type MemberPickerSurface = 'dialog' | 'drawer';

/**
 * The surface for a `matchMedia` answer. `null` is the server render: the drawer
 * is the narrow surface, so it renders first when no width is known.
 */
export function resolveMemberPickerSurface(isDesktop: boolean | null): MemberPickerSurface {
  return isDesktop ? 'dialog' : 'drawer';
}
