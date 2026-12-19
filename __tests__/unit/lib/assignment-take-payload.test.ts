import { withoutSpellingAnswers } from '@studiq/server/lib/assignment-snapshot';
import { describe, expect, it } from 'vitest';

describe('withoutSpellingAnswers', () => {
  it('hides spelling options and keeps the option labels of other types', () => {
    expect(
      withoutSpellingAnswers({
        type: 'spelling',
        question_answers: [{ id: 'o-1', content: 'house' }],
      }).question_answers,
    ).toEqual([]);
    expect(
      withoutSpellingAnswers({
        type: 'mcq',
        question_answers: [{ id: 'o-2', content: 'Warszawa' }],
      }).question_answers,
    ).toEqual([{ id: 'o-2', content: 'Warszawa' }]);
  });
});
