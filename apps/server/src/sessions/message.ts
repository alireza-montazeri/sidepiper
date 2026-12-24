import {
  commandIn,
  MAX_ATTACHMENT_NAME,
  MAX_ATTACHMENTS,
  MAX_TEXT_BYTES,
  PICTURE_NAMES,
  pictureTypeOf,
  type Attachment,
  type PictureType,
} from '@sidepiper/protocol';
import { ONLY_BY_USER, type OfferedSkill, type SkillSet } from '../claude/skillSet';
import { HttpError } from '../http/httpError';

/** A file that passed every check. */
export type MessageFile =
  | { readonly kind: 'picture'; readonly name: string; readonly type: PictureType; readonly bytes: Buffer }
  | { readonly kind: 'text'; readonly name: string; readonly text: string };

/** What the user sent: files first, then the typed text, which may be empty if there are files. */
export interface Message {
  readonly text: string;
  readonly files: readonly MessageFile[];
  /** The skill that the text starts with, by which name Claude can use what, if the user chose one (D-128). */
  readonly skill?: OfferedSkill;
  /** What Claude Code gets instead of the text then: the same, with its own name for the skill. */
  readonly command?: string;
}

/**
 * A name goes to Claude in quotes, next to the file. A quote or a line break in it could make the rest look like
 * something else, such as the start of the file or words from the system. Invisible characters could hide what it says.
 */
const UNSAFE_IN_NAME = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}"]/gu;

/** Half of a pair that makes one character. JSON can carry one, but it isn't text. */
const LONE_SURROGATE = /\p{Cs}/u;

/** Claude Code starts a review in the cloud for this word, which costs extra. It takes it anywhere among the arguments. */
const CLOUD_REVIEW = /\bultra\b/i;

/** Only a skill that the server offers, and only as the first word, gets through as a command. */
export function withSkill(message: Message, name: string, skills: SkillSet | undefined): Message {
  const skill = skills?.offered.find((offered) => offered.name === name);
  if (!skill || commandIn(message.text) !== name) {
    throw new HttpError(400, `This server doesn't offer the skill "${name}". Type "/" to see the ones it has, or connect again if it was added just now.`);
  }
  const given = message.text.slice(name.length + 1);
  if (name === ONLY_BY_USER && CLOUD_REVIEW.test(given)) {
    throw new HttpError(400, 'SidePiper doesn\'t start reviews in the cloud, because they cost extra. Leave out the word "ultra", or choose low, medium, high, xhigh or max.');
  }
  return { ...message, skill, command: `/${skill.command}${given}` };
}

/** Anything else in base64 means the file was damaged on the way. */
const NOT_BASE64 = /[^A-Za-z0-9+/=]/;

/**
 * Claude Code doesn't fail on a file it can't read. It tells Claude something else instead and reports success, so the
 * server checks everything first. One file that isn't right refuses the whole message, with what to do about it.
 */
export function checkMessage(text: string, attachments: readonly Attachment[] = []): Message {
  if (attachments.length > MAX_ATTACHMENTS) {
    throw new HttpError(
      413,
      `This message has ${attachments.length} files. The limit is ${MAX_ATTACHMENTS} for one message. Remove some, or send them in parts.`,
    );
  }
  const files = attachments.map(checkFile);
  const textBytes = files.reduce((total, file) => total + (file.kind === 'text' ? Buffer.byteLength(file.text) : 0), Buffer.byteLength(text));
  if (textBytes > MAX_TEXT_BYTES) {
    throw new HttpError(
      413,
      `This message is too long. The limit is ${MAX_TEXT_BYTES / 1024} KB of text, attached text files included. Shorten it, or send it in parts.`,
    );
  }
  return { text, files };
}

function checkFile(attachment: Attachment): MessageFile {
  const name = checkName(attachment.name);
  if (attachment.kind === 'text') {
    if (LONE_SURROGATE.test(attachment.text) || attachment.text.includes('\0')) {
      throw new HttpError(400, `"${name}" isn't plain text. Only text files and pictures can be attached. Remove it, then send your message again.`);
    }
    return { kind: 'text', name, text: attachment.text };
  }
  const { data, type } = attachment;
  const padding = data.indexOf('=');
  if (data.length % 4 !== 0 || NOT_BASE64.test(data) || (padding !== -1 && padding < data.length - 2)) {
    throw new HttpError(400, `"${name}" arrived damaged. Attach it again, then send your message again.`);
  }
  const bytes = Buffer.from(data, 'base64');
  if (pictureTypeOf(bytes) !== type) {
    throw new HttpError(400, `"${name}" isn't a ${PICTURE_NAMES[type]} picture, or it is damaged. Attach it again, or a screenshot of it instead.`);
  }
  return { kind: 'picture', name, type, bytes };
}

function checkName(name: string): string {
  if (name.trim() === '') throw new HttpError(400, 'One of the files has no name. Rename the file, then attach it again.');
  // Shown to the user, so without what could hide or break the message.
  const shown = name.replaceAll(UNSAFE_IN_NAME, '?');
  if (name.length > MAX_ATTACHMENT_NAME) {
    const start = Array.from(new Intl.Segmenter().segment(shown), ({ segment }) => segment)
      .slice(0, 40)
      .join('');
    throw new HttpError(400, `The name of "${start}…" is too long. The limit is ${MAX_ATTACHMENT_NAME} characters. Rename the file, then attach it again.`);
  }
  if (shown !== name) {
    throw new HttpError(
      400,
      `The name of "${shown}" has characters that SidePiper can't send, such as quotes or line breaks. Rename the file, then attach it again.`,
    );
  }
  return name;
}
