import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NOTIFICATION_TYPES } from '@studiq/server/models/notification.model';
import { createTranslator } from 'next-intl';
import { describe, expect, it } from 'vitest';
import en from '@/i18n/messages/en.json';
import pl from '@/i18n/messages/pl.json';
import {
  notificationArea,
  notificationHref,
  notificationParams,
  unreadBadge,
} from '@/lib/notifications';

// #664: what the bell shows for each kind of notification, and where a click goes.

const ID = '3e0a1b3c-4d5e-4f60-8a7b-9c0d1e2f3a4b';

describe('notificationArea', () => {
  it.each([
    ['/app/study/learn', 'app'],
    ['/edu', 'edu'],
    ['/manage/members', 'manage'],
    ['/login', null],
    [null, null],
    [undefined, null],
  ])('%s -> %s', (path, area) => {
    expect(notificationArea(path)).toBe(area);
  });
});

describe('notificationHref', () => {
  it('sends a new assignment to the student assignment page', () => {
    expect(
      notificationHref(
        { type: 'assignment_published', payload: { assignmentId: ID, title: 'T' } },
        'app',
      ),
    ).toBe(`/app/assignments/${ID}`);
  });

  it('sends a graded assignment to its review', () => {
    expect(
      notificationHref(
        { type: 'assignment_graded', payload: { assignmentId: ID, title: 'T' } },
        'app',
      ),
    ).toBe(`/app/assignments/${ID}/review`);
  });

  it.each(['app', 'edu', 'manage'] as const)(
    'sends a report message to the reports of the %s area',
    (area) => {
      expect(notificationHref({ type: 'report_message', payload: { reportId: ID } }, area)).toBe(
        `/${area}/reports/${ID}`,
      );
    },
  );

  it('sends an accepted invitation to the members, for a manager only', () => {
    expect(notificationHref({ type: 'invitation_accepted', payload: {} }, 'manage')).toBe(
      '/manage/members',
    );
    expect(notificationHref({ type: 'invitation_accepted', payload: {} }, 'edu')).toBeNull();
    expect(notificationHref({ type: 'invitation_accepted', payload: {} }, null)).toBeNull();
  });

  it('has nowhere to go without a known area for a report', () => {
    expect(
      notificationHref({ type: 'report_message', payload: { reportId: ID } }, null),
    ).toBeNull();
  });

  it('sends a reservation notice to the bank of its first item', () => {
    expect(notificationHref({ type: 'bank_items_reserved', payload: { bankId: ID } }, 'edu')).toBe(
      `/edu/questions/${ID}`,
    );
    expect(
      notificationHref({ type: 'bank_items_reserved', payload: { bankId: 'not-a-uuid' } }, 'edu'),
    ).toBeNull();
    expect(notificationHref({ type: 'bank_items_reserved', payload: {} }, 'edu')).toBeNull();
  });

  it.each([
    ['not a uuid', 'abc'],
    ['a path', '../../admin'],
    ['empty', ''],
    ['a number', 42],
    ['missing', undefined],
  ])('never builds a path from an id that is %s', (_name, bad) => {
    for (const type of ['assignment_published', 'assignment_graded'] as const) {
      expect(notificationHref({ type, payload: { assignmentId: bad } }, 'app')).toBeNull();
    }
    expect(
      notificationHref({ type: 'report_message', payload: { reportId: bad } }, 'edu'),
    ).toBeNull();
  });
});

describe('notificationParams', () => {
  it('reads the title of an assignment notification', () => {
    expect(
      notificationParams({ type: 'assignment_published', payload: { title: ' Kartkówka ' } }),
    ).toEqual({
      title: 'Kartkówka',
    });
    expect(notificationParams({ type: 'assignment_graded', payload: { title: 'T' } })).toEqual({
      title: 'T',
    });
  });

  it('reads the name of a report sender or a new member', () => {
    expect(notificationParams({ type: 'report_message', payload: { senderName: 'Ola' } })).toEqual({
      name: 'Ola',
    });
    expect(
      notificationParams({ type: 'invitation_accepted', payload: { memberName: 'Jan' } }),
    ).toEqual({
      name: 'Jan',
    });
  });

  it.each([null, '', '   ', 5, {}])(
    'turns %j into null so the message falls back to a neutral word',
    (bad) => {
      expect(
        notificationParams({ type: 'assignment_published', payload: { title: bad } }).title,
      ).toBeNull();
      expect(
        notificationParams({ type: 'report_message', payload: { senderName: bad } }).name,
      ).toBeNull();
    },
  );
});

describe('unreadBadge', () => {
  it.each([
    [0, ''],
    [-3, ''],
    [1, '1'],
    [9, '9'],
    [10, '9+'],
  ])('%d -> %j', (count, text) => {
    expect(unreadBadge(count)).toBe(text);
  });
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** `Notifications` from one message file, failing loudly when the file no longer has it. */
function notificationLabels(locale: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(
    readFileSync(join(process.cwd(), `apps/web/src/i18n/messages/${locale}.json`), 'utf8'),
  );
  if (!isRecord(parsed)) throw new Error('the message file is not an object');
  const labels = parsed.Notifications;
  if (!isRecord(labels)) throw new Error('Notifications is missing from the message file');
  return labels;
}

describe('messages', () => {
  it.each(['pl', 'en'])('%s: every kind of notification has a message', (locale) => {
    const labels = notificationLabels(locale);
    for (const type of NOTIFICATION_TYPES) {
      expect(labels[`type_${type}`], `${locale}: type_${type}`).toBeTruthy();
    }
    for (const key of [
      'title',
      'button',
      'button_unread',
      'mark_all_read',
      'empty',
      'unread',
      'untitled',
      'someone',
    ]) {
      expect(labels[key], `${locale}: ${key}`).toBeTruthy();
    }
  });
});

describe('the reservation notice (#1329)', () => {
  const payload = {
    publisherName: 'Jan',
    title: 'Test',
    count: 2,
    bankNames: ['Fizyka', 'Chemia'],
    opensAt: '2026-11-20',
    closesAt: '2026-11-21',
    sealOrgWide: false,
  };
  const params = (over: Record<string, unknown> = {}, groupNames: string[] = ['8B']) =>
    notificationParams({
      type: 'bank_items_reserved',
      payload: { ...payload, groupNames, ...over },
    });

  it('names the publisher, the count, both banks and the window', () => {
    expect(params()).toEqual({
      title: 'Test',
      name: 'Jan',
      count: 2,
      banks: 'Fizyka, Chemia',
      hasBanks: 'yes',
      groups: '8B',
      hasGroups: 'yes',
      opensAt: '2026-11-20',
      closesAt: '2026-11-21',
      seal: 'groups',
    });
    expect(params({ sealOrgWide: true }).seal).toBe('org');
  });

  it('takes a count only when it is a number, and lists only text', () => {
    expect(params({ count: '3' }).count).toBe(0);
    expect(params({ bankNames: ['Fizyka', 42, ' '] }).banks).toBe('Fizyka');
    expect(params({ bankNames: 'Fizyka' }).banks).toBe('');
    expect(params({ bankNames: [] }).hasBanks).toBe('no');
    expect(params().hasBanks).toBe('yes');
  });

  const render = (
    locale: 'en' | 'pl',
    groupNames: string[],
    sealOrgWide = false,
    bankNames: string[] = payload.bankNames,
  ) => {
    const t = createTranslator({
      locale,
      messages: locale === 'en' ? en : pl,
      namespace: 'Notifications',
    });
    return t(
      'type_bank_items_reserved',
      notificationParams({
        type: 'bank_items_reserved',
        payload: { ...payload, groupNames, bankNames, sealOrgWide },
      }),
    );
  };

  it.each([
    ['en', 'Groups: 8B'],
    ['pl', 'Grupy: 8B'],
  ] as const)('names the groups when there are some (%s)', (locale, sentence) => {
    expect(render(locale, ['8B'])).toContain(sentence);
  });

  it.each(['en', 'pl'] as const)('names the banks when there are some (%s)', (locale) => {
    expect(render(locale, ['8B'])).toContain('bank: Fizyka, Chemia');
  });

  it.each(['en', 'pl'] as const)(
    'leaves the bank parenthetical out without a bank (%s)',
    (locale) => {
      const text = render(locale, ['8B'], false, []);

      expect(text).not.toContain('bank:');
      expect(text).toContain(locale === 'en' ? 'Groups: 8B' : 'Grupy: 8B');
    },
  );

  it.each([
    ['en', 'Groups'],
    ['pl', 'Grupy'],
  ] as const)('leaves the group sentence out for an individual target (%s)', (locale, word) => {
    const text = render(locale, []);

    expect(text).not.toContain(word);
    expect(text).not.toContain(': .');
  });

  it.each([
    ['en', 'Sealed for the whole organisation.', 'reserved'],
    ['pl', 'Zablokowane dla całej organizacji.', 'rezerwuje'],
  ] as const)('adds the seal sentence only for an org-wide seal (%s)', (locale, seal, notice) => {
    expect(render(locale, ['8B'], true)).toContain(seal);
    expect(render(locale, ['8B'], false)).toContain(notice);
    expect(render(locale, ['8B'], false)).not.toContain(seal);
  });
});
