import type { AccountType } from '@studiq/authz';
import type * as React from 'react';
import { createElement, isValidElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PersonaSection } from '@/components/account/persona-section';
import { ApiError } from '@/lib/api';
import en from '@/i18n/messages/en.json';
import pl from '@/i18n/messages/pl.json';

type Translator = (key: string, values?: Record<string, string>) => string;

interface RadioGroupProps {
  'aria-label'?: string;
  'aria-labelledby'?: string;
  value?: string;
  onValueChange?: (value: string) => void;
  disabled?: boolean;
  children?: React.ReactNode;
}

interface ButtonProps {
  children?: React.ReactNode;
  onClick?: () => void;
  disabled?: boolean;
  variant?: string;
  type?: string;
}

interface State {
  slots: unknown[];
  index: number;
  locale: 'en' | 'pl';
  persona: AccountType | null;
  claimed: AccountType | null;
  orgs: { id: string }[];
  orgsPending: boolean;
  orgsError: boolean;
  refresh: ReturnType<typeof vi.fn<() => Promise<void>>>;
  apiPost: ReturnType<typeof vi.fn<(url: string, body: unknown) => Promise<unknown>>>;
  invalidateAuthority: ReturnType<typeof vi.fn>;
  queryClient: { invalidateQueries: ReturnType<typeof vi.fn<() => Promise<void>>> };
  radios: RadioGroupProps[];
  buttons: ButtonProps[];
}

const state = vi.hoisted((): State => ({
  slots: [],
  index: 0,
  locale: 'en',
  persona: 'student',
  claimed: 'student',
  orgs: [],
  orgsPending: false,
  orgsError: false,
  refresh: vi.fn<() => Promise<void>>(),
  apiPost: vi.fn<(url: string, body: unknown) => Promise<unknown>>(),
  invalidateAuthority: vi.fn(),
  queryClient: { invalidateQueries: vi.fn<() => Promise<void>>() },
  radios: [],
  buttons: [],
}));

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof React>();
  return {
    ...actual,
    useState(initial: unknown) {
      const slot = state.index++;
      if (slot >= state.slots.length) state.slots[slot] = initial;
      const setValue = (next: unknown) => {
        state.slots[slot] = next;
      };
      return [state.slots[slot], setValue] as const;
    },
  };
});

vi.mock('next-intl', () => ({
  useTranslations: () => {
    const strings: Record<string, string> = {
      ...(state.locale === 'pl' ? pl.AccountPage : en.AccountPage),
    };
    const t: Translator = (key, values) => {
      const template = strings[key] ?? key;
      if (!values) return template;
      return template.replace(/\{(\w+)\}/g, (_, name: string) => values[name] ?? `{${name}}`);
    };
    return t;
  },
}));

vi.mock('@/components/providers/AuthProvider', () => ({
  useAuth: () => ({
    user: {
      id: 'user-1',
      email: 'student@example.com',
      app_metadata: { account_type: state.persona },
    },
    claimedAccountType: state.claimed,
    refresh: state.refresh,
  }),
}));

vi.mock('@/hooks/use-orgs', () => ({
  useOrgs: () => ({
    orgs: state.orgs,
    isPending: state.orgsPending,
    isError: state.orgsError,
  }),
}));

vi.mock('@tanstack/react-query', () => ({
  useQueryClient: () => state.queryClient,
}));

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>();
  return { ...actual, apiPost: state.apiPost };
});

vi.mock('@/lib/query-cache', () => ({
  invalidateAuthority: state.invalidateAuthority,
}));

vi.mock('@studiq/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@studiq/ui')>();
  const react = await vi.importActual<typeof React>('react');
  return {
    ...actual,
    RadioGroup(props: RadioGroupProps) {
      state.radios.push(props);
      return react.createElement(
        'div',
        { role: 'radiogroup', 'aria-labelledby': props['aria-labelledby'] },
        props.children,
      );
    },
    RadioGroupItem(props: {
      value?: string;
      id?: string;
      'aria-describedby'?: string;
      className?: string;
    }) {
      return react.createElement('input', {
        type: 'radio',
        id: props.id,
        value: props.value,
        'aria-describedby': props['aria-describedby'],
        readOnly: true,
      });
    },
    Button(props: ButtonProps) {
      state.buttons.push(props);
      return react.createElement(
        'button',
        {
          type: props.type ?? 'button',
          disabled: props.disabled,
          onClick: props.onClick,
        },
        props.children,
      );
    },
  };
});

function textOf(node: React.ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  if (isValidElement<{ children?: React.ReactNode }>(node)) return textOf(node.props.children);
  return '';
}

function render(): string {
  state.radios.length = 0;
  state.buttons.length = 0;
  state.index = 0;
  return renderToStaticMarkup(createElement(PersonaSection));
}

function button(label: string): ButtonProps {
  const found = state.buttons.find((candidate) => textOf(candidate.children).includes(label));
  if (!found) throw new Error(`no button labelled ${label}`);
  return found;
}

function select(value: string): void {
  const group = state.radios[0];
  if (!group?.onValueChange) throw new Error('no radio group');
  group.onValueChange(value);
}

async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
  vi.clearAllMocks();
  state.slots = [];
  state.index = 0;
  state.locale = 'en';
  state.persona = 'student';
  state.claimed = 'student';
  state.orgs = [];
  state.orgsPending = false;
  state.orgsError = false;
  state.refresh.mockResolvedValue(undefined);
  state.apiPost.mockReset();
  state.queryClient.invalidateQueries.mockResolvedValue(undefined);
});

describe('PersonaSection', () => {
  it('shows the current persona and only the other two choices, in both locales', () => {
    const english = render();
    expect(english).toContain('How you use StudiQ');
    expect(english).toContain('Currently');
    expect(english).toContain('I learn');
    expect(english).toContain('I teach classes');
    expect(english).toContain('I manage an institution');
    expect(state.radios[0]?.value).toBe('');
    expect(english).toContain('id="persona-educator"');
    expect(english).toContain('id="persona-manager"');
    expect(english).not.toContain('id="persona-student"');

    state.slots = [];
    state.locale = 'pl';
    const polish = render();
    expect(polish).toContain('Jak korzystasz ze StudiQ');
    expect(polish).toContain('Obecnie');
    expect(polish).toContain('Uczę się');
    expect(polish).toContain('Prowadzę zajęcia');
    expect(polish).toContain('Zarządzam instytucją');
    expect(polish).toContain('Zmień na');
  });

  it('labels the radio group and links each description to its radio', () => {
    const markup = render();

    expect(state.radios[0]?.['aria-labelledby']).toBe('persona-choose-label');
    expect(markup).toContain('id="persona-choose-label"');
    expect(markup).toContain('aria-describedby="persona-educator-desc"');
    expect(markup).toContain('id="persona-educator-desc"');
    expect(markup).toContain('aria-describedby="persona-manager-desc"');
    expect(markup).toContain('id="persona-manager-desc"');
    expect(markup).toContain('<p class="text-sm text-muted-foreground">Currently</p>');
  });

  it('says a solo caller will create or join a class or space next, in both locales', () => {
    render();
    select('educator');
    const educatorEn = render();
    expect(educatorEn).toContain('Next, you will create a class or join an existing one.');
    expect(educatorEn).not.toContain('Next, you will create a space');

    select('manager');
    const managerEn = render();
    expect(managerEn).toContain('Next, you will create a space or join an existing one.');

    state.slots = [];
    state.locale = 'pl';
    render();
    select('educator');
    const educatorPl = render();
    expect(educatorPl).toContain('Następnie utworzysz klasę lub dołączysz do istniejącej.');
    expect(educatorPl).not.toContain('Następnie utworzysz przestrzeń');

    select('manager');
    const managerPl = render();
    expect(managerPl).toContain('Następnie utworzysz przestrzeń lub dołączysz do istniejącej.');
  });

  it('omits the next-space consequence when the caller already has an organisation', () => {
    state.orgs = [{ id: 'org-1' }];
    render();
    select('educator');
    const markup = render();

    expect(markup).not.toContain('Next, you will create a class');
    expect(markup).not.toContain('Next, you will create a space');
  });

  it('omits the next-space consequence until the org read settles with zero organizations', () => {
    state.orgsPending = true;
    render();
    select('educator');
    expect(render()).not.toContain('Next, you will create a class');

    state.orgsPending = false;
    state.orgsError = true;
    state.slots = [];
    render();
    select('educator');
    expect(render()).not.toContain('Next, you will create a class');

    state.orgsError = false;
    state.slots = [];
    render();
    select('educator');
    expect(render()).toContain('Next, you will create a class or join an existing one.');
  });

  it('omits the next-space consequence when the target is the student persona', () => {
    state.persona = 'educator';
    state.claimed = 'educator';
    render();
    select('student');
    const markup = render();

    expect(markup).not.toContain('Next, you will create');
  });

  it('names the removed plan when the choice is the manager persona', () => {
    render();
    select('manager');
    const markup = render();

    expect(markup).toContain('Your personal plan is removed.');
    expect(markup).toContain('Your organisations and roles in them do not change.');
  });

  it('does not write before the confirm, then refreshes the session and caches', async () => {
    render();
    select('educator');
    const withConsequence = render();

    expect(withConsequence).toContain(
      'Switching to I teach classes. Your personal plan is set to the free plan for the new persona.',
    );
    expect(withConsequence).toContain('Your organisations and roles in them do not change.');
    expect(state.apiPost).not.toHaveBeenCalled();

    state.apiPost.mockResolvedValue({ accountType: 'educator' });
    button('Confirm switch').onClick?.();
    await flush();

    expect(state.apiPost).toHaveBeenCalledWith('/api/v1/setup/account-type', {
      accountType: 'educator',
      mode: 'change',
    });
    expect(state.invalidateAuthority).toHaveBeenCalledWith(state.queryClient);
    expect(state.refresh).toHaveBeenCalledTimes(1);
    expect(state.queryClient.invalidateQueries).toHaveBeenCalledWith({
      queryKey: ['me', 'plan'],
    });
    expect(state.queryClient.invalidateQueries).toHaveBeenCalledWith({
      queryKey: ['me', 'personal-plan'],
    });

    state.persona = 'educator';
    state.claimed = 'educator';
    const after = render();
    expect(after).toContain('Currently');
    expect(after).toContain('I teach classes');
    expect(after).toContain('Your persona is now I teach classes.');
    expect(after).toContain('id="persona-student"');
  });

  it('shows the conflict message, keeps the current persona and leaves the control usable', async () => {
    render();
    select('educator');
    render();
    state.apiPost.mockRejectedValue(new ApiError('CONFLICT', 409));
    button('Confirm switch').onClick?.();
    await flush();
    const markup = render();
    expect(markup).toContain(
      'You cannot switch personas while a paid personal plan or an assigned organisation seat depends on your current persona.',
    );
    expect(markup).toContain('I learn');
    expect(markup).not.toContain('Your persona is now');
    expect(state.refresh).not.toHaveBeenCalled();
    expect(state.radios[0]?.disabled).toBe(false);
    expect(button('Confirm switch').disabled).toBe(false);
  });

  it('offers a retry on 503 and does not claim success', async () => {
    render();
    select('educator');
    render();
    state.apiPost.mockRejectedValueOnce(new ApiError('SERVICE_UNAVAILABLE', 503));
    button('Confirm switch').onClick?.();
    await flush();

    const failed = render();
    expect(failed).toContain(
      'The change was saved, but the session could not be refreshed. Try again to see your new persona.',
    );
    expect(failed).not.toContain('Your persona is now');
    expect(state.refresh).not.toHaveBeenCalled();
    expect(state.buttons.some((candidate) => textOf(candidate.children).includes('Cancel'))).toBe(
      false,
    );

    state.apiPost.mockResolvedValueOnce({ accountType: 'educator' });
    button('Try again').onClick?.();
    await flush();

    expect(state.apiPost).toHaveBeenLastCalledWith('/api/v1/setup/account-type', {
      accountType: 'educator',
      mode: 'change',
    });
    expect(state.refresh).toHaveBeenCalledTimes(1);
  });

  it('hides the section when the account has no persona', () => {
    state.persona = null;
    state.claimed = null;
    expect(render()).toBe('');
  });

  it('shows the metadata persona when the claim is absent', () => {
    state.persona = 'educator';
    state.claimed = null;

    expect(render()).toContain('I teach classes');
  });

  it('shows the generic failure message when the switch is refused for another reason', async () => {
    render();
    select('educator');
    render();
    state.apiPost.mockRejectedValueOnce(new ApiError('BAD_REQUEST', 400));
    button('Confirm switch').onClick?.();
    await flush();
    const markup = render();

    expect(markup).toContain('Could not switch persona. Try again.');
    expect(markup).not.toContain('Your persona is now');
  });
});
