import {
  type ChatMessageLike,
  messageText,
  parseSlashCommand,
} from '@studiq/server/lib/ai/commands';

/**
 * Tutor mode (#1148): one question at a time over some material, graded as it goes, ending with a
 * summary. There is no server-side state and no mode field in the request: a session is whatever
 * the stored transcript says it is. It starts at the last user message that begins with `/tutor`,
 * and its progress is the number of assistant turns since. A retry
 * (`regenerate()`, which re-sends the transcript with no options) therefore lands in the same
 * session at the same question, and so does a reload.
 *
 * Pure, like the command registry: the client bundles that module and this one only reads it.
 */

/** How many questions a session asks before the closing summary. */
export const TUTOR_QUESTIONS = 5;

export interface TutorSession {
  /** What the learner gave after `/tutor`: a topic, a pasted text, an attached file's text. */
  material: string;
  /** How many assistant turns have followed the session start; each one puts the next question. */
  asked: number;
}

/** The session the transcript is in, or `null` when it is an ordinary chat. */
export function tutorSessionOf(messages: readonly ChatMessageLike[]): TutorSession | null {
  let start = -1;
  let material = '';
  for (const [index, message] of messages.entries()) {
    if (message.role !== 'user') continue;
    const parsed = parseSlashCommand(messageText(message));
    if (parsed?.command.policy.kind === 'session') {
      start = index;
      material = parsed.args;
    }
  }
  if (start < 0) return null;

  // One assistant turn carries the grading of an answer and the next question, and it ends when
  // the question is put. Counting the turns works whether the model calls `ask_user` or writes
  // the question as text; counting `ask_user` parts alone misses every turn that skips the call.
  let asked = 0;
  for (const message of messages.slice(start + 1)) {
    if (message.role === 'assistant' && message.parts.length > 0) asked += 1;
  }
  return { material, asked };
}

/** What the model is told on this turn of the session. */
export function tutorInstruction({ material, asked }: TutorSession): string {
  const source = material
    ? `The material for the session:\n${material}\n\nAsk only about this material.`
    : '';

  // Without material the first ask_user is a question about the topic, not one of the session's.
  if (!material && asked === 0) {
    return (
      'The learner started a tutoring session without naming a topic or giving a text. Ask which ' +
      'topic they want to practise with ask_user, in one short sentence. That is not yet one of the ' +
      `${TUTOR_QUESTIONS} questions.`
    );
  }

  const done = material ? asked : asked - 1;
  const how = 'One question, not several: multiple choice (give the options) or open.';

  if (done >= TUTOR_QUESTIONS) {
    return (
      `${source}

All ${TUTOR_QUESTIONS} questions have been asked and the learner's last message ` +
      `answers question ${TUTOR_QUESTIONS}. Grade it with evaluate_quality, then end the session with a ` +
      'short closing summary: how many answers were right, what went well and what to review next. ' +
      'Do not ask another question.'
    ).trim();
  }
  if (done === 0) {
    const named = material ? '' : 'The learner named the topic in their last message. ';
    return `${named}${source}

Put question 1 of ${TUTOR_QUESTIONS} with ask_user. ${how}`.trim();
  }
  return (
    `${source}

The learner's last message answers question ${done}. Grade it with ` +
    'evaluate_quality (the question, their answer, and the expected answer if you know it), tell ' +
    'them in one or two sentences what was right or missing, then put question ' +
    `${done + 1} of ${TUTOR_QUESTIONS} with ask_user. ${how} Follow the next-difficulty hint of the ` +
    'grading: harder after a correct answer, easier after a wrong one.'
  ).trim();
}
