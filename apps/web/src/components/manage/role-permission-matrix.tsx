'use client';

import {
  isCatalogScope,
  isPermissionCatalogKey,
  PERMISSIONS,
  type CatalogScope,
  type PermissionCatalogKey,
} from '@studiq/authz';
import { type CallerScopeMap, rowAuthority } from '@/lib/role-grants';

/** The closed catalog, grouped by key family: content families, then groups, then org. */
export const CATALOG_KEYS: readonly PermissionCatalogKey[] =
  Object.keys(PERMISSIONS).filter(isPermissionCatalogKey);

export const CATALOG_SECTIONS = CATALOG_KEYS.reduce<
  { family: string; keys: PermissionCatalogKey[] }[]
>((sections, key) => {
  const family = key.slice(0, key.indexOf('.'));
  const section = sections.find((candidate) => candidate.family === family);
  if (section) section.keys.push(key);
  else sections.push({ family, keys: [key] });
  return sections;
}, []);

/** Section heading per catalog family; a family without a message falls back to its name. */
const SECTION_LABEL_KEYS: Record<string, string> = {
  flashcard: 'section_flashcards',
  deck: 'section_decks',
  topic: 'section_topics',
  question: 'section_questions',
  question_bank: 'section_question_banks',
  quiz: 'section_quizzes',
  assignment: 'section_assignments',
  stats: 'section_stats',
  group: 'section_classes',
  org: 'section_organization',
};

/** next-intl's translator, including `has` for catalog keys a locale may not name yet. */
export interface RolesTranslator {
  (key: string, values?: Record<string, string | number>): string;
  has: (key: string) => boolean;
}

export type ScopeMap = Record<string, CatalogScope | null>;

/** The role's current scopes, one entry per catalog key (`null` = not granted). */
export function initialScopes(role: {
  permissions: { permissionName: string; scope: string }[];
}): ScopeMap {
  const storedScopes = new Map(role.permissions.map((p) => [p.permissionName, p.scope]));
  const scopes: ScopeMap = {};

  for (const key of CATALOG_KEYS) {
    const stored = storedScopes.get(key);
    const allowed: readonly string[] = PERMISSIONS[key].allowedScopes;
    // The old editor accepted free strings, so a stored scope can fall outside the
    // catalog's allowed set. Such a grant falls back to revoked, never to a wider
    // scope than the role held (the first allowed scope can be wider — e.g.
    // `group.invite`, where `any` is not one of `own | group | organization`).
    scopes[key] =
      stored !== undefined && isCatalogScope(stored) && allowed.includes(stored) ? stored : null;
  }

  return scopes;
}

function actionLabel(key: string, t: RolesTranslator): string {
  const action = key.slice(key.indexOf('.') + 1).replaceAll('.', '_');
  const messageKey = `action_${action}`;
  return t.has(messageKey) ? t(messageKey) : action.replaceAll('_', ' ');
}

export function sectionTitle(family: string, t: RolesTranslator): string {
  const messageKey = SECTION_LABEL_KEYS[family];
  return messageKey && t.has(messageKey) ? t(messageKey) : family;
}

export function PermissionRow({
  permissionKey,
  scope,
  callerScopes,
  readOnly,
  t,
  onGrant,
  onScope,
}: {
  permissionKey: PermissionCatalogKey;
  scope: CatalogScope | null;
  /** The raw authority map, or `undefined` while `/me/permissions` is unresolved. */
  callerScopes: CallerScopeMap | undefined;
  readOnly: boolean;
  t: RolesTranslator;
  onGrant: (granted: boolean) => void;
  onScope: (scope: CatalogScope) => void;
}) {
  const { grantable, locked, canEditCurrent, toggleDisabled, authorityDenied } = rowAuthority(
    callerScopes,
    permissionKey,
    scope,
  );
  const granted = scope !== null;
  const deniedTitle = t('perms_scope_denied');

  return (
    <div
      className="flex flex-col gap-1.5 text-sm sm:flex-row sm:items-center sm:justify-between sm:gap-4"
      data-perm-row={permissionKey}
    >
      <label
        className="flex flex-1 items-center gap-2 font-medium"
        title={authorityDenied ? deniedTitle : undefined}
      >
        <input
          type="checkbox"
          name={permissionKey}
          checked={granted}
          disabled={readOnly || toggleDisabled}
          onChange={(e) => onGrant(e.target.checked)}
          data-perm-toggle="true"
          className="size-4"
        />
        <span>{actionLabel(permissionKey, t)}</span>
      </label>
      <div className="flex flex-wrap gap-x-4 gap-y-1 pl-6 sm:pl-0">
        {PERMISSIONS[permissionKey].allowedScopes.map((candidate) => {
          const allowedByCaller = grantable === null || grantable.includes(candidate);
          const radioDisabled =
            readOnly || locked || !granted || !canEditCurrent || !allowedByCaller;
          // The row's denial already answers a stored grant the caller does not
          // cover; a narrower authority only adds the candidate it cannot reach.
          const radioDenied = authorityDenied || (!locked && granted && !allowedByCaller);

          return (
            <label
              key={candidate}
              className={`flex items-center gap-1.5 ${radioDisabled ? 'opacity-50' : 'cursor-pointer'}`}
              title={radioDenied ? deniedTitle : undefined}
            >
              <input
                type="radio"
                name={permissionKey}
                value={candidate}
                checked={scope === candidate}
                disabled={radioDisabled}
                onChange={() => onScope(candidate)}
                data-perm-radio="true"
                className="size-4"
              />
              <span className="text-muted-foreground">{t(`scope_${candidate}`)}</span>
            </label>
          );
        })}
      </div>
    </div>
  );
}
