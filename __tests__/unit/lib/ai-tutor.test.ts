import { describe, expect, it } from 'vitest';
import {
  commandInstruction,
  matchSlashCommands,
  parseSlashCommand,
} from '@studiq/server/lib/ai/commands';
import { TUTOR_QUESTIONS, tutorInstruction, tutorSessionOf } from '@studiq/server/lib/ai/tutor';

const user = (text: string) => ({ role: 'user', parts: [{ type: 'text', text }] });
const answer = (text: string) => user(text);
/** An assistant turn that put a question with `ask_user`, which is how a tutor asks. */
const asks = (question: string) => ({
  role: 'assistant',
  parts: [
    { type: 'tool-ask_user', text: undefined },
    { type: 'text', text: question },
  ],
});
const says = (text: string) => ({ role: 'assistant', parts: [{ type: 'text', text }] });

describe('tutorSessionOf', () => {
  it('is null for an ordinary chat, and for another command', () => {
    expect(tutorSessionOf([])).toBeNull();
    expect(tutorSessionOf([user('hello'), says('Hi!')])).toBeNull();
    expect(tutorSessionOf([user('/explain osmosis')])).toBeNull();
  });

  it('starts at /tutor, with what follows it as the material', () => {
    expect(tutorSessionOf([user('/tutor photosynthesis')])).toEqual({
      material: 'photosynthesis',
      asked: 0,
    });
    expect(tutorSessionOf([user('/tutor')])).toEqual({ material: '', asked: 0 });
  });

  it('counts the question turns since the start', () => {
    const session = tutorSessionOf([
      user('/tutor mitosis'),
      asks('Q1?'),
      answer('prophase'),
      asks('Right. Q2?'),
      answer('no idea'),
    ]);
    expect(session).toEqual({ material: 'mitosis', asked: 2 });
  });

  it('counts an assistant turn that wrote the question as text, without ask_user', () => {
    const session = tutorSessionOf([
      user('/tutor osmosis'),
      says('Q1: what moves water across the membrane?'),
      answer('diffusion'),
      says('Not quite. Q2: what does the membrane let through?'),
      answer('water'),
      says('Q3: name one solute that cannot cross.'),
      answer('salt'),
    ]);
    expect(session?.asked).toBe(3);
  });

  it('stops after five question turns even when none of them calls ask_user', () => {
    const transcript = [user('/tutor osmosis')];
    for (let turn = 1; turn <= TUTOR_QUESTIONS; turn += 1) {
      transcript.push(says(`Q${turn}: what moves water across the membrane?`), answer('osmosis'));
    }
    const session = tutorSessionOf(transcript);
    if (!session) throw new Error('the transcript is a tutor session');

    expect(session.asked).toBe(TUTOR_QUESTIONS);
    expect(tutorInstruction(session)).toContain('closing summary');
    expect(tutorInstruction(session)).toContain('Do not ask another question');
  });

  it('does not count a question asked before the session began', () => {
    const session = tutorSessionOf([
      user('Which topic?'),
      asks('Which one do you mean?'),
      answer('/tutor osmosis'),
    ]);
    expect(session).toEqual({ material: 'osmosis', asked: 0 });
  });

  it('a later /tutor starts a new session', () => {
    const session = tutorSessionOf([
      user('/tutor mitosis'),
      asks('Q1?'),
      answer('a'),
      user('/tutor osmosis'),
    ]);
    expect(session).toEqual({ material: 'osmosis', asked: 0 });
  });

  it('survives a retry: the stored transcript is all it needs', () => {
    const transcript = [user('/tutor mitosis'), asks('Q1?'), answer('prophase')];
    expect(tutorSessionOf(transcript)).toEqual(tutorSessionOf([...transcript]));
  });

  it('keeps an attached file in the material', () => {
    const message = {
      role: 'user',
      parts: [
        { type: 'text', text: '/tutor' },
        {
          type: 'text',
          text: 'Material from the attached file "notes.txt":\n\nMitosis has four phases.',
        },
      ],
    };
    expect(tutorSessionOf([message])?.material).toContain('Mitosis has four phases.');
  });
});

describe('tutorInstruction', () => {
  it('asks which topic first when there is no material, and does not count that as a question', () => {
    const first = tutorInstruction({ material: '', asked: 0 });
    expect(first).toContain('without naming a topic');
    expect(first).toContain(`not yet one of the ${TUTOR_QUESTIONS} questions`);

    // The topic question was asked; the learner named the topic: question 1 follows.
    const next = tutorInstruction({ material: '', asked: 1 });
    expect(next).toContain(`question 1 of ${TUTOR_QUESTIONS}`);
  });

  it('puts question 1 over the material, one at a time', () => {
    const instruction = tutorInstruction({ material: 'Mitosis has four phases.', asked: 0 });
    expect(instruction).toContain('Mitosis has four phases.');
    expect(instruction).toContain(`question 1 of ${TUTOR_QUESTIONS}`);
    expect(instruction).toContain('One question, not several');
  });

  it('grades the answer first, then puts the next question and follows the difficulty hint', () => {
    const instruction = tutorInstruction({ material: 'Mitosis', asked: 2 });
    expect(instruction).toContain('answers question 2');
    expect(instruction).toContain('evaluate_quality');
    expect(instruction).toContain(`question 3 of ${TUTOR_QUESTIONS}`);
    expect(instruction).toContain('next-difficulty hint');
  });

  it('ends with a summary after the last question and asks nothing more', () => {
    const instruction = tutorInstruction({ material: 'Mitosis', asked: TUTOR_QUESTIONS });
    expect(instruction).toContain(`answers question ${TUTOR_QUESTIONS}`);
    expect(instruction).toContain('closing summary');
    expect(instruction).toContain('Do not ask another question');
  });

  it('counts the same way without material, shifted by the topic question', () => {
    expect(tutorInstruction({ material: '', asked: TUTOR_QUESTIONS })).toContain(
      'answers question 4',
    );
    expect(tutorInstruction({ material: '', asked: TUTOR_QUESTIONS + 1 })).toContain(
      'closing summary',
    );
  });
});

describe('/tutor in the command registry', () => {
  it('is offered by the menu and adds nothing to the prompt itself', () => {
    expect(matchSlashCommands('/tu').map((command) => command.name)).toEqual(['tutor']);
    const parsed = parseSlashCommand('/tutor mitosis');
    expect(parsed && commandInstruction(parsed)).toBe('');
  });
});
