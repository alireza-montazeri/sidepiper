import {
  MAX_REQUEST_BYTES,
  MAX_SESSION_BYTES,
  MAX_WORKING_SESSIONS,
  SendMessageSchema,
  type PictureAnswer,
  StartSessionSchema,
  type ProjectId,
  type SessionAnswer,
} from '@sidepiper/protocol';
import { statfs } from 'node:fs/promises';
import { DEFAULT_EFFORT, isOfferedEffort, isOfferedModel, MODELS, type Choice } from '../claude/models';
import { HttpError } from '../http/httpError';
import { parseBody } from '../http/parseBody';
import { requireProject } from '../http/requireProject';
import { SMALL_BODY_BYTES, type Exchange, type Route } from '../http/route';
import type { ServerLimits } from '../limits';
import { sendJson } from '../http/sendJson';
import type { SkillList } from '../claude/skillList';
import { checkMessage, withSkill, type Message } from '../sessions/message';
import type { Session } from '../sessions/session';
import type { Sessions } from '../sessions/sessions';

/** What a request leaves out stays out. */
function requireOffered(choice: { model?: string | undefined; effort?: string | undefined }): Partial<Choice> {
  const { model, effort } = choice;
  if (model !== undefined && !isOfferedModel(model)) throw notOffered('model', model);
  if (effort !== undefined && !isOfferedEffort(effort)) throw notOffered('effort', effort);
  return { ...(model !== undefined && { model }), ...(effort !== undefined && { effort }) };
}

function notOffered(what: string, chosen: string): HttpError {
  return new HttpError(400, `This server doesn't offer the ${what} "${chosen}". Choose another one, then try again.`);
}

/** @param folders Where SidePiper and Claude Code keep what they write: the data folder and the home folder. */
export function sessionRoutes(sessions: Sessions, skillList: SkillList, limits: ServerLimits, folders: readonly string[]): Route[] {
  /** A conversation of another project gets the same answer as one that never existed. */
  const requireSession = ({ url, id }: Exchange): Session => {
    const session = sessions.find(requireProject(url), id);
    if (!session) throw new HttpError(404, "This conversation doesn't exist any more. Start a new one.");
    return session;
  };
  /** What is kept has limits, because someone with the access key could otherwise fill the server's disk and memory. */
  const requireRoomForSession = (project: ProjectId) => {
    if (sessions.count(project) >= limits.projectSessions) {
      throw new HttpError(409, `This project already has ${limits.projectSessions.toLocaleString('en')} conversations, the most the server keeps for one. Delete some you no longer need, then start a new one.`);
    }
    if (sessions.count() >= limits.sessions) {
      throw new HttpError(
        409,
        `The server already keeps ${limits.sessions.toLocaleString('en')} conversations from all your projects, the most it can. Delete some you no longer need, here or in another project, then start a new one.`,
      );
    }
  };
  const requireRoomToKeep = (session: Session) => {
    if (session.record.storedBytes >= MAX_SESSION_BYTES) {
      throw new HttpError(409, 'This conversation is too long to go on. Start a new conversation, and tell Claude there what still matters.');
    }
    if (sessions.storedBytes >= limits.storedBytes) {
      throw new HttpError(
        409,
        `The server has no room for more messages: all conversations together hold ${megabytes(limits.storedBytes)} MB, the most it keeps. Delete some you no longer need, here or in another project, then send your message again.`,
      );
    }
  };
  /** Counted twice, because Claude Code keeps a copy of each picture it is sent. Other messages don't need this room. */
  const requireRoomForPictures = ({ files }: Message) => {
    const sent = files.reduce((bytes, file) => bytes + (file.kind === 'picture' ? file.bytes.length : 0), 0);
    if (sent > 0 && sessions.pictures.bytes + 2 * sent > limits.pictureBytes) {
      throw new HttpError(
        409,
        `The server has no room for more pictures: they take ${sizeOf(limits.pictureBytes)}, the most it keeps. Delete some conversations you no longer need, here or in another project, then send your pictures again. Messages without pictures still go.`,
      );
    }
  };
  /** Nothing in them is read: only how much room their drives have. */
  const requireRoomOnDisk = async () => {
    const free = await Promise.all(folders.map(async (folder) => {
      const { bavail, bsize } = await statfs(folder);
      return bavail * bsize;
    }));
    if (Math.min(...free) < limits.freeDiskBytes) {
      throw new HttpError(
        409,
        "The server's disk is almost full, so it takes no new messages. Ask whoever set up the server to free some space: its guide says how. Reading, stopping and deleting conversations still work.",
      );
    }
  };
  const requireRoomToWork = (session: Session) => {
    if (session.isWorking) {
      throw new HttpError(409, 'Claude is still working on your last message. Wait for the reply, or stop it, then send this message again.');
    }
    if (sessions.workingCount >= MAX_WORKING_SESSIONS) {
      throw new HttpError(
        429,
        `${MAX_WORKING_SESSIONS} conversations are already working, and the server can't do more at once. ` +
          'Conversations in your other windows and on other computers count too. ' +
          'Wait until one is finished, or stop one, then send your message again.',
      );
    }
  };
  const answerWith = ({ response }: Exchange, { record }: Session) => {
    sendJson(response, 200, { session: record.summary } satisfies SessionAnswer);
  };

  return [
    {
      method: 'POST',
      path: '/v1/sessions',
      maxBytes: SMALL_BODY_BYTES,
      handle(exchange) {
        const start = parseBody(StartSessionSchema, exchange.body);
        requireRoomForSession(start.project);
        const choice = { model: MODELS[0], effort: DEFAULT_EFFORT, ...requireOffered(start) };
        answerWith(exchange, start.mode === 'code' ? sessions.start(start.project, 'code', choice, start.env) : sessions.start(start.project, 'chat', choice));
      },
    },
    {
      method: 'GET',
      path: '/v1/sessions/:id',
      maxBytes: SMALL_BODY_BYTES,
      handle(exchange) {
        sendJson(exchange.response, 200, requireSession(exchange).record.contents);
      },
    },
    {
      method: 'POST',
      path: '/v1/sessions/:id/messages',
      maxBytes: MAX_REQUEST_BYTES,
      async handle(exchange) {
        const { mode } = requireSession(exchange).record.summary;
        const { text, attachments, autoMode = false, skill, ...chosen } = parseBody(SendMessageSchema, exchange.body);
        const choice = requireOffered(chosen);
        if (autoMode && mode !== 'code') {
          throw new HttpError(400, "Auto mode is only for Code. In a chat, Claude has nothing to change or run. Send the message without it.");
        }
        if (skill !== undefined && mode !== 'code') {
          throw new HttpError(400, 'Skills are only for Code. In a chat, Claude has nothing to use them on. Start a conversation in Code, and use the skill there.');
        }
        // Those that the extension could know of. A check now would hold up the message.
        const skills = mode === 'code' ? skillList.known : undefined;
        const checked = checkMessage(text, attachments);
        const message = skill === undefined ? checked : withSkill(checked, skill, skills);
        await requireRoomOnDisk();
        // Looked up again after the wait, because it may have been deleted in the meantime.
        const session = requireSession(exchange);
        requireRoomToKeep(session);
        requireRoomForPictures(message);
        requireRoomToWork(session);
        session.send(message, choice, autoMode, skills);
        answerWith(exchange, session);
      },
    },
    {
      method: 'GET',
      path: '/v1/sessions/:id/pictures/:picture',
      maxBytes: SMALL_BODY_BYTES,
      async handle(exchange) {
        const picture = await requireSession(exchange).picture(exchange.parts.picture ?? '');
        if (!picture) throw new HttpError(404, "This picture isn't on the server any more. Its name still shows where it was.");
        sendJson(exchange.response, 200, picture satisfies PictureAnswer);
      },
    },
    {
      method: 'POST',
      path: '/v1/sessions/:id/stop',
      maxBytes: SMALL_BODY_BYTES,
      async handle(exchange) {
        await requireSession(exchange).stop();
        // Looked up again, because it may have been deleted in the meantime.
        answerWith(exchange, requireSession(exchange));
      },
    },
    {
      method: 'DELETE',
      path: '/v1/sessions/:id',
      maxBytes: SMALL_BODY_BYTES,
      async handle(exchange) {
        await sessions.delete(requireSession(exchange));
        sendJson(exchange.response, 200, {});
      },
    },
  ];
}

/** Whole megabytes as people read them. A smaller limit, which only a test sets, is shown with its fraction. */
export function megabytes(bytes: number): string {
  return (bytes / 1024 / 1024).toLocaleString('en', { maximumFractionDigits: 2 });
}

/** In GB from 1 GB up, as the limit for pictures is. */
function sizeOf(bytes: number): string {
  const gigabytes = bytes / 1024 / 1024 / 1024;
  return gigabytes >= 1 ? `${gigabytes.toLocaleString('en', { maximumFractionDigits: 2 })} GB` : `${megabytes(bytes)} MB`;
}
