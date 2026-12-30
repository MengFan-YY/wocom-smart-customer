import express from 'express';
import type { Express, NextFunction, Request, Response } from 'express';
import type { AppConfig, WeComConfig } from './config.js';
import { MessageFlow } from './flow.js';
import { createLlmProvider, type LlmProvider } from './llm.js';
import { createConsoleLogger, errorMessage, type Logger } from './log.js';
import { WeComApiClient, type WeComGateway } from './wecom/client.js';
import { decryptMessage } from './wecom/crypto.js';
import { parseXmlRoot, readXmlString } from './wecom/xml.js';

const MAX_CALLBACK_BODY = '256kb';
const MAX_SIMULATOR_BODY = '32kb';

export interface RuntimeOptions {
  fetchImpl?: typeof fetch | undefined;
  llm?: LlmProvider | undefined;
  wecomClient?: WeComGateway | undefined;
  logger?: Logger | undefined;
  now?: (() => number) | undefined;
}

export interface Runtime {
  app: Express;
  flow: MessageFlow | null;
  llm: LlmProvider;
  wecomClient: WeComGateway | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function queryString(request: Request, key: string): string | undefined {
  const value: unknown = request.query[key];
  return typeof value === 'string' ? value : undefined;
}

function sendPlainText(response: Response, status: number, body: string): void {
  response.status(status).type('text/plain').send(body);
}

export function createRuntime(config: AppConfig, options: RuntimeOptions = {}): Runtime {
  const logger = options.logger ?? createConsoleLogger();
  const llm = options.llm ?? createLlmProvider(config.llm, options.fetchImpl);
  let flow: MessageFlow | null = null;
  let wecomClient: WeComGateway | null = null;

  const app = express();
  app.disable('x-powered-by');

  app.get('/healthz', (_request: Request, response: Response) => {
    response.json({ status: 'ok' });
  });

  if (config.wecomEnabled) {
    const wecomConfig: WeComConfig | null = config.wecom;
    if (!wecomConfig) {
      throw new Error('WeCom config is missing while WECOM_ENABLED=true');
    }

    wecomClient =
      options.wecomClient ??
      new WeComApiClient({
        corpId: wecomConfig.corpId,
        appSecret: wecomConfig.appSecret,
        fetchImpl: options.fetchImpl,
        now: options.now,
      });
    flow = new MessageFlow({ wecom: wecomClient, llm, logger, now: options.now });
    const activeFlow = flow;

    app.get('/webhooks/wecom/kf', (request: Request, response: Response) => {
      const msgSignature = queryString(request, 'msg_signature');
      const timestamp = queryString(request, 'timestamp');
      const nonce = queryString(request, 'nonce');
      const echostr = queryString(request, 'echostr');

      if (!msgSignature || !timestamp || !nonce || !echostr) {
        sendPlainText(response, 400, 'bad request');
        return;
      }

      try {
        const plaintext = decryptMessage({
          token: wecomConfig.callbackToken,
          encodingAesKey: wecomConfig.callbackEncodingAesKey,
          receiveId: wecomConfig.corpId,
          timestamp,
          nonce,
          msgSignature,
          encrypted: echostr,
        });
        sendPlainText(response, 200, plaintext);
      } catch {
        sendPlainText(response, 403, 'forbidden');
      }
    });

    app.post(
      '/webhooks/wecom/kf',
      express.text({ type: () => true, limit: MAX_CALLBACK_BODY }),
      (request: Request, response: Response) => {
        const msgSignature = queryString(request, 'msg_signature');
        const timestamp = queryString(request, 'timestamp');
        const nonce = queryString(request, 'nonce');
        const body: unknown = request.body;

        if (!msgSignature || !timestamp || !nonce || typeof body !== 'string' || body.length === 0) {
          sendPlainText(response, 400, 'bad request');
          return;
        }

        let outer: Record<string, unknown>;
        try {
          outer = parseXmlRoot(body);
        } catch {
          sendPlainText(response, 400, 'bad request');
          return;
        }

        const encrypted = readXmlString(outer, 'Encrypt');
        if (!encrypted) {
          sendPlainText(response, 400, 'bad request');
          return;
        }

        let plaintext: string;
        try {
          plaintext = decryptMessage({
            token: wecomConfig.callbackToken,
            encodingAesKey: wecomConfig.callbackEncodingAesKey,
            receiveId: wecomConfig.corpId,
            timestamp,
            nonce,
            msgSignature,
            encrypted,
          });
        } catch {
          sendPlainText(response, 403, 'forbidden');
          return;
        }

        let event: Record<string, unknown>;
        try {
          event = parseXmlRoot(plaintext);
        } catch {
          sendPlainText(response, 400, 'bad request');
          return;
        }

        const msgType = readXmlString(event, 'MsgType');
        const eventType = readXmlString(event, 'Event');
        if (msgType !== 'event' || eventType !== 'kf_msg_or_event') {
          logger.info('wecom_event_ignored', { msgType, eventType });
          sendPlainText(response, 200, 'success');
          return;
        }

        const callbackToken = readXmlString(event, 'Token');
        const openKfId = readXmlString(event, 'OpenKfId');
        if (!callbackToken || !openKfId) {
          sendPlainText(response, 400, 'bad request');
          return;
        }

        activeFlow.enqueueCallback(openKfId, callbackToken);
        sendPlainText(response, 200, 'success');
      },
    );
  } else if (config.nodeEnv !== 'production') {
    app.post(
      '/dev/simulate',
      express.json({ limit: MAX_SIMULATOR_BODY }),
      async (request: Request, response: Response) => {
        const body: unknown = request.body;
        if (!isRecord(body) || typeof body.text !== 'string' || body.text.trim().length === 0) {
          response.status(400).json({ error: 'invalid_request' });
          return;
        }

        try {
          const reply = (await llm.generateReply(body.text)).trim();
          if (!reply) {
            logger.warn('simulate_empty_reply');
            response.status(502).json({ error: 'model_empty_reply' });
            return;
          }
          response.json({ reply });
        } catch (error) {
          logger.error('simulate_model_failed', { error: errorMessage(error) });
          response.status(502).json({ error: 'model_request_failed' });
        }
      },
    );
  }

  app.use((_request: Request, response: Response) => {
    response.status(404).json({ error: 'not_found' });
  });

  app.use((error: unknown, request: Request, response: Response, next: NextFunction) => {
    if (response.headersSent) {
      next(error);
      return;
    }

    const details = isRecord(error) ? error : {};
    if (details.type === 'entity.too.large') {
      response.status(413).json({ error: 'payload_too_large' });
      return;
    }
    if (details.type === 'entity.parse.failed' || (error instanceof SyntaxError && details.status === 400)) {
      response.status(400).json({ error: 'invalid_request' });
      return;
    }

    logger.error('request_failed', {
      method: request.method,
      path: request.path,
      error: errorMessage(error),
    });
    response.status(500).json({ error: 'internal_error' });
  });

  return { app, flow, llm, wecomClient };
}
