import { describe, expect, it } from 'vitest';
import { greetingName } from '@/lib/greeting-name';

describe('greetingName (#1617)', () => {
  it('keeps a leading title with the first name', () => {
    expect(greetingName('Dr. Emily Carter')).toBe('Dr. Emily');
  });

  it('drops only the last word of a longer name', () => {
    expect(greetingName('Maria de la Cruz')).toBe('Maria de la');
    expect(greetingName('Emily Carter')).toBe('Emily');
  });

  it('keeps a one-word name', () => {
    expect(greetingName('Emily')).toBe('Emily');
  });

  // No list of titles: the last word goes, whatever it means.
  it('does not match titles', () => {
    expect(greetingName('Dr. Emily')).toBe('Dr.');
    expect(greetingName('Emily Carter PhD')).toBe('Emily Carter');
  });

  it('ignores the spaces around a name', () => {
    expect(greetingName('  Emily Carter  ')).toBe('Emily');
    expect(greetingName('Emily   ')).toBe('Emily');
  });

  it('collapses repeated spaces', () => {
    expect(greetingName('Dr.   Emily    Carter')).toBe('Dr. Emily');
  });

  it.each(['', '   '])('gives an empty text for %j', (name) => {
    expect(greetingName(name)).toBe('');
  });
});
