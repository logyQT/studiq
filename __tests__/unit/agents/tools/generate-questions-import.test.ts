import { generateQuestionsTool } from '@studiq/server/agents/tools/generic/generate-questions.tool';
import { ImportQuestionsSchema } from '@studiq/server/models/question-transfer.model';
import { describe, expect, it } from 'vitest';

/**
 * The questions the chat tool hands to the user are saved through the bank import endpoint
 * (`POST /api/v1/questions/banks/:id/import`), whose body is `ImportQuestionsSchema`. The tool
 * validates with the same `TransferQuestionSchema`, so what it returns must parse as that body,
 * with the real schema and no test double for the registry.
 */

const context = { toolCallId: 'call', messages: [], context: {} };

describe('generateQuestionsTool and the import endpoint', () => {
  it('returns questions that are a valid import body', async () => {
    const result: unknown = await generateQuestionsTool.execute(
      {
        task: 'photosynthesis',
        questions: [
          {
            type: 'mcq',
            content: 'Where does photosynthesis take place?',
            answers: [
              { content: 'Chloroplast', isCorrect: true },
              { content: 'Mitochondrion', isCorrect: false },
            ],
            explanation:
              'Photosynthesis happens in the chloroplasts because they hold chlorophyll, the pigment that captures light energy and turns it into sugar.',
            topics: ['Biology'],
          },
          {
            type: 'open',
            content: 'Describe what the Calvin cycle produces.',
            modelAnswer: 'It fixes carbon dioxide into a three-carbon sugar that becomes glucose.',
          },
          {
            type: 'spelling',
            content: 'Write the Polish word for "house".',
            answers: [
              { content: 'dom', isCorrect: true },
              { content: 'domu', isCorrect: true },
            ],
            topics: ['Polish'],
          },
        ],
      },
      context,
    );

    const questions =
      typeof result === 'object' && result !== null && 'questions' in result
        ? result.questions
        : null;
    expect(questions).toHaveLength(3);
    expect(questions?.[2]).toMatchObject({
      type: 'spelling',
      answers: [
        { content: 'dom', isCorrect: true },
        { content: 'domu', isCorrect: true },
      ],
    });
    expect(ImportQuestionsSchema.safeParse({ questions }).success).toBe(true);
  });
});
