import { SendMessageSchema, StartSessionSchema, type SessionAnswer } from '@sidepiper/protocol';
import { MODELS } from '../claude/models';
import { HttpError } from '../http/httpError';
import { parseBody } from '../http/parseBody';
import type { Exchange, Route } from '../http/route';
import { sendJson } from '../http/sendJson';
import type { Session } from '../sessions/session';
import type { Sessions } from '../sessions/sessions';

function requireOffered(model: string = MODELS[0]): string {
  if (MODELS.some((offered) => offered === model)) return model;
  throw new HttpError(400, `This server doesn't offer the model "${model}". Choose another one, then try again.`);
}

export function sessionRoutes(sessions: Sessions): Route[] {
  const requireSession = ({ id }: Exchange): Session => {
    const session = sessions.find(id);
    if (!session) throw new HttpError(404, "This conversation doesn't exist any more. Start a new one.");
    return session;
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
        requireOffered(model);
        session.send(text);
        answerWith(exchange, session);
      },
    },
  ];
}
