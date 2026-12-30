import type { LlmProvider } from './llm.js';
import { errorMessage, type Logger } from './log.js';
import type { WeComGateway, WeComRawMessage } from './wecom/client.js';

const MAX_SYNC_PAGES_PER_CALLBACK = 1000;

export interface MessageFlowDeps {
  wecom: WeComGateway;
  llm: LlmProvider;
  logger: Logger;
  now?: (() => number) | undefined;
}

export class MessageFlow {
  private readonly wecom: WeComGateway;
  private readonly llm: LlmProvider;
  private readonly logger: Logger;
  private readonly now: () => number;
  private readonly startedAtSeconds: number;
  private readonly cursors = new Map<string, string>();
  private readonly seenMessageIds = new Set<string>();
  private readonly queues = new Map<string, Promise<void>>();

  constructor(deps: MessageFlowDeps) {
    this.wecom = deps.wecom;
    this.llm = deps.llm;
    this.logger = deps.logger;
    this.now = deps.now ?? Date.now;
    this.startedAtSeconds = Math.floor(this.now() / 1000);
  }

  enqueueCallback(openKfId: string, token: string): void {
    const previous = this.queues.get(openKfId) ?? Promise.resolve();
    const task = previous
      .catch(() => undefined)
      .then(() => this.processCallback(openKfId, token))
      .catch((error: unknown) => {
        this.logger.error('callback_processing_failed', {
          openKfId,
          error: errorMessage(error),
        });
      });
    this.queues.set(openKfId, task);
    void task.finally(() => {
      if (this.queues.get(openKfId) === task) {
        this.queues.delete(openKfId);
      }
    });
  }

  async idle(): Promise<void> {
    while (this.queues.size > 0) {
      await Promise.allSettled([...this.queues.values()]);
    }
  }

  private async processCallback(openKfId: string, token: string): Promise<void> {
    let cursor = this.cursors.get(openKfId);

    for (let pageCount = 0; pageCount < MAX_SYNC_PAGES_PER_CALLBACK; pageCount += 1) {
      const page = await this.wecom.syncMessages(cursor ? { token, openKfId, cursor } : { token, openKfId });

      for (const message of page.msgList) {
        await this.handleMessage(openKfId, message);
      }

      if (page.nextCursor) {
        this.cursors.set(openKfId, page.nextCursor);
      }
      if (!page.hasMore) {
        return;
      }
      if (!page.nextCursor || page.nextCursor === cursor) {
        throw new Error('sync cursor did not advance');
      }
      cursor = page.nextCursor;
    }

    throw new Error('sync page limit exceeded');
  }

  private async handleMessage(openKfId: string, message: WeComRawMessage): Promise<void> {
    if (message.origin !== 3 || message.msgtype !== 'text') {
      this.logger.info('message_ignored', {
        openKfId,
        msgid: message.msgid,
        origin: message.origin,
        msgtype: message.msgtype,
      });
      return;
    }
    if (typeof message.msgid !== 'string' || typeof message.send_time !== 'number') {
      return;
    }
    if (message.send_time < this.startedAtSeconds) {
      this.logger.info('old_message_ignored', { openKfId, msgid: message.msgid });
      return;
    }

    const text = message.text?.content;
    const externalUserId = message.external_userid;
    if (typeof text !== 'string' || text.trim().length === 0 || !externalUserId) {
      return;
    }
    if (this.seenMessageIds.has(message.msgid)) {
      return;
    }
    this.seenMessageIds.add(message.msgid);

    let reply: string;
    try {
      reply = (await this.llm.generateReply(text)).trim();
    } catch (error) {
      this.logger.error('model_failed', {
        openKfId,
        msgid: message.msgid,
        error: errorMessage(error),
      });
      return;
    }
    if (!reply) {
      this.logger.warn('model_returned_empty_reply', { openKfId, msgid: message.msgid });
      return;
    }

    try {
      await this.wecom.sendText({ openKfId, externalUserId, text: reply });
      this.logger.info('reply_sent', { openKfId, msgid: message.msgid });
    } catch (error) {
      this.logger.error('send_failed', {
        openKfId,
        msgid: message.msgid,
        error: errorMessage(error),
      });
    }
  }
}
