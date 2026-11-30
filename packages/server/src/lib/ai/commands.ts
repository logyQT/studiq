/**
 * Slash commands of the AI chat: `/explain [concept]`, and whatever follows.
 *
 * One registry, read on both sides. The composer uses it for the command menu; the chat route uses
 * it to turn a message that starts with a command into the instruction the model gets. The
 * transcript is never rewritten: the user sees the `/explain …` they typed, and the server derives
 * the instruction from the stored messages on every request, so a retry (`regenerate()`, which
 * re-sends the transcript with no options) behaves like the first send.
 *
 * Data and pure functions only, and no imports: the client bundles this module, and importing a
 * tool object from here would pull `node:async_hooks` into it. A command that needs a tool names
 * it as a string.
 */

/**
 * What the model is told when the command is used. `{args}` stands for the text after the command;
 * `emptyTemplate` is used when there is none. Both are instructions to the model, not user copy.
 */
export interface PromptPolicy {
  kind: 'prompt';
  template: string;
  emptyTemplate: string;
}

/**
 * A command that drives one tool. The route forces that tool on the first step only (then the
 * model chooses again, so it can finish), which is what makes the command produce a reviewable
 * result instead of Markdown in the bubble. `forceWithoutArgs` is `false` for a command that
 * needs a topic: without one the instruction asks for it and no tool is forced.
 */
export interface ToolPolicy {
  kind: 'tool';
  toolName: string;
  forceWithoutArgs: boolean;
  template: string;
  emptyTemplate: string;
}

/**
 * A command that starts a session which lasts over many turns (`/tutor`, #1148). It adds nothing
 * to the prompt by itself: the route reads the session off the stored transcript on every turn
 * (`lib/ai/tutor.ts`) and chooses the prompt and the tools from it.
 */
export interface SessionPolicy {
  kind: 'session';
  session: 'tutor';
}

export interface SlashCommand {
  /** The token after the slash. Stays English in every locale. */
  name: string;
  /** Keys under `AiChatPage` in the message catalogs. */
  descriptionKey: string;
  argumentHintKey: string;
  policy: PromptPolicy | ToolPolicy | SessionPolicy;
}

export const SLASH_COMMANDS: readonly SlashCommand[] = [
  {
    name: 'explain',
    descriptionKey: 'command_explain_description',
    argumentHintKey: 'command_explain_hint',
    policy: {
      kind: 'prompt',
      template:
        'The user invoked the /explain command for this concept: {args}\n' +
        'Explain it for a learner. Start with a one-sentence definition, then the key idea in plain ' +
        'language, then one concrete example, and end with one short question that checks ' +
        'understanding. Answer in text; do not call any tool.',
      emptyTemplate:
        'The user invoked the /explain command without naming a concept. Ask in one short sentence ' +
        'which concept they want explained. Answer in text; do not call any tool.',
    },
  },
  {
    name: 'summary',
    descriptionKey: 'command_summary_description',
    argumentHintKey: 'command_summary_hint',
    policy: {
      kind: 'prompt',
      template:
        'The user invoked the /summary command for this text:\n{args}\n' +
        'Summarise it for a learner: a two-sentence overview, then 3 to 5 bullet points with the ' +
        'key facts, then one line on what is worth remembering. Use only what the text says. ' +
        'Answer in text; do not call any tool.',
      emptyTemplate:
        'The user invoked the /summary command without a text. Summarise the conversation so far, ' +
        'what the user and you discussed and not what the platform offers: a two-sentence overview, ' +
        'then 3 to 5 bullet points with the key facts, then one line on what is worth remembering. ' +
        'If the conversation holds nothing to summarise, say so in one sentence and ask for the text. ' +
        'Answer in text; do not call any tool.',
    },
  },
  {
    name: 'quiz',
    descriptionKey: 'command_quiz_description',
    argumentHintKey: 'command_quiz_hint',
    policy: {
      kind: 'tool',
      toolName: 'generate_questions',
      forceWithoutArgs: false,
      template:
        'The user invoked the /quiz command: {args}\n' +
        'Write the questions with the question tool in your first step. The user names a topic or ' +
        'pastes a text and may name a count or the types (multiple choice, true/false, open): follow ' +
        'what they name, and without a count write 5 questions mixing multiple choice and true/false. ' +
        'Base the questions on the text when there is one. Then finish with one short sentence.',
      emptyTemplate:
        'The user invoked the /quiz command without a topic or a text. Ask in one short sentence ' +
        'which topic or text the questions should be about. Answer in text; do not call any tool.',
    },
  },
  {
    name: 'tutor',
    descriptionKey: 'command_tutor_description',
    argumentHintKey: 'command_tutor_hint',
    policy: { kind: 'session', session: 'tutor' },
  },
];

export interface ParsedSlashCommand {
  command: SlashCommand;
  /** The text after the command, trimmed. Empty when there is none. */
  args: string;
}

/**
 * The command a message starts with, or `null`. Leading whitespace is ignored; a slash anywhere
 * else, a bare `/`, an unknown token and a longer word that merely begins with a command name
 * (`/explaining`) are not commands.
 */
export function parseSlashCommand(text: string): ParsedSlashCommand | null {
  const trimmed = text.trimStart();
  if (!trimmed.startsWith('/')) return null;

  const token = /^\/(\S+)/.exec(trimmed)?.[1]?.toLowerCase();
  if (!token) return null;

  const command = SLASH_COMMANDS.find((candidate) => candidate.name === token);
  if (!command) return null;

  return { command, args: trimmed.slice(1 + token.length).trim() };
}

/**
 * The commands the menu offers for what is typed so far: the text is only a command name, with
 * nothing after it yet. Once a space follows the name, the menu has done its job and closes.
 */
export function matchSlashCommands(text: string): readonly SlashCommand[] {
  const typed = /^\s*\/(\S*)$/.exec(text)?.[1];
  if (typed === undefined) return [];
  const prefix = typed.toLowerCase();
  return SLASH_COMMANDS.filter((command) => command.name.startsWith(prefix));
}

/** The instruction for the model that a parsed command stands for. */
export function commandInstruction({ command, args }: ParsedSlashCommand): string {
  if (command.policy.kind === 'session') return '';
  const { template, emptyTemplate } = command.policy;
  return args ? template.replace('{args}', () => args) : emptyTemplate;
}

/** The tool the command forces on the first step, or `null` when it forces none. */
export function forcedToolOf({ command, args }: ParsedSlashCommand): string | null {
  const { policy } = command;
  if (policy.kind !== 'tool') return null;
  return args || policy.forceWithoutArgs ? policy.toolName : null;
}

/** The part of a UI message the commands care about. */
export interface ChatMessageLike {
  role: string;
  parts: readonly { type: string; text?: string }[];
}

/**
 * The text of a message: its text parts, one per line. A message that carries an attachment has the
 * user's own text and the file's text as separate parts, and joining them with nothing between
 * would glue the first word of the file to the command (`/summaryMaterial from…`).
 */
export function messageText(message: ChatMessageLike): string {
  return message.parts.map((part) => (part.type === 'text' ? (part.text ?? '') : '')).join('\n');
}

/**
 * The command of the turn being answered: the one the last message starts with, if that message
 * is the user's. A command applies to its own turn only; the next ordinary message starts a turn
 * with no command.
 */
export function commandOfLastMessage(
  messages: readonly ChatMessageLike[],
): ParsedSlashCommand | null {
  const last = messages.at(-1);
  if (last?.role !== 'user') return null;
  return parseSlashCommand(messageText(last));
}
