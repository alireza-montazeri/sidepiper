import { MAX_WORKING_SESSIONS, SendMessageSchema, StartSessionSchema, type SessionAnswer } from '@sidepiper/protocol';
import { MODELS } from '../claude/models';
import { HttpError } from '../http/httpError';
import { parseBody } from '../http/parseBody';
import { requireProject } from '../http/requireProject';
import type { Exchange, Route } from '../http/route';
import { sendJson } from '../http/sendJson';
import type { Session } from '../sessions/session';
import type { Sessions } from '../sessions/sessions';

function requireOffered(model: string = MODELS[0]): string {
  if (MODELS.some((offered) => offered === model)) return model;
  throw new HttpError(400, `This server doesn't offer the model "${model}". Choose another one, then try again.`);
}

export function sessionRoutes(sessions: Sessions): Route[] {
  /** A conversation of another project gets the same answer as one that never existed. */
  const requireSession = ({ url, id }: Exchange): Session => {
    const session = sessions.find(requireProject(url), id);
    if (!session) throw new HttpError(404, "This conversation doesn't exist any more. Start a new one.");
    return session;
  };
  const requireRoomToWork = (session: Session) => {
    if (session.isWorking) {
      throw new HttpError(409, 'Claude is still working on your last message. Wait for the reply, or stop it, then send this message again.');
    }
    if (sessions.workingCount >= MAX_WORKING_SESSIONS) {
      throw new HttpError(
        429,
        `${MAX_WORKING_SESSIONS} conversations are already working, and the server can't do more at once. Wait until one is finished, or stop one, then send your message again.`,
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
      handle(exchange) {
        const { project, mode, model } = parseBody(StartSessionSchema, exchange.body);
        answerWith(exchange, sessions.start(project, mode, requireOffered(model)));
      },
    },
    {
      method: 'GET',
      path: '/v1/sessions/:id',
      handle(exchange) {
        sendJson(exchange.response, 200, requireSession(exchange).record.contents);
      },
    },
    {
      method: 'POST',
      path: '/v1/sessions/:id/messages',
      handle(exchange) {
        const session = requireSession(exchange);
        const { text, model } = parseBody(SendMessageSchema, exchange.body);
        if (model !== undefined) requireOffered(model);
        requireRoomToWork(session);
        session.send(text, model);
        answerWith(exchange, session);
      },
    },
    {
      method: 'POST',
      path: '/v1/sessions/:id/stop',
      async handle(exchange) {
        await requireSession(exchange).stop();
        // Looked up again, because it may have been deleted in the meantime.
        answerWith(exchange, requireSession(exchange));
      },
    },
    {
      method: 'DELETE',
      path: '/v1/sessions/:id',
      async handle(exchange) {
        await sessions.delete(requireSession(exchange));
        sendJson(exchange.response, 200, {});
      },
    },
  ];
}
