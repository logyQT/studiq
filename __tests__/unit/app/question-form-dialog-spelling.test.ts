import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import en from '@/i18n/messages/en.json';
import pl from '@/i18n/messages/pl.json';

// R1-12: the spelling form path has copy and a type-switch seed of its own, and the grading sheet
// uses the translated type label instead of the raw enum value.
const DIALOG = path.join(
  process.cwd(),
  'apps/web/src/components/questions/shared/question-form-dialog.tsx',
);
const GRADING = path.join(
  process.cwd(),
  'apps/web/src/app/(frontend)/edu/assignments/[id]/results/[studentId]/grading-client.tsx',
);

describe('question form dialog spelling details (R1-12)', () => {
  const dialog = readFileSync(DIALOG, 'utf8');

  it('seeds a single empty spelling row when switching to spelling', () => {
    expect(dialog).toContain("setAnswers([{ content: '', isCorrect: true }]);");
  });

  it('uses the spelling explanation placeholder for a spelling item', () => {
    expect(dialog).toContain("t('spelling_explanation_placeholder')");
    expect(en.QuestionForm.spelling_explanation_placeholder).toBeTruthy();
    expect(pl.QuestionForm.spelling_explanation_placeholder).toBeTruthy();
    expect(en.QuestionForm.spelling_explanation_placeholder.toLowerCase()).not.toContain(
      'distractor',
    );
    expect(pl.QuestionForm.spelling_explanation_placeholder.toLowerCase()).not.toContain(
      'dystraktor',
    );
  });

  it('renders the grading type badge through the translated type label', () => {
    const grading = readFileSync(GRADING, 'utf8');

    expect(grading).toContain('tc(questionTypeMessageKey(aq.question.type))');
    expect(grading).not.toContain('{aq.question.type}');
    expect(en.Common.question_type_spelling).toBeTruthy();
    expect(pl.Common.question_type_spelling).toBeTruthy();
  });
});
