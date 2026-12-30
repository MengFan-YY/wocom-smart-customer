import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { describe, test } from 'node:test';
import type { Express } from 'express';
import { createRuntime } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import type { LlmProvider } from '../src/llm.js';
import { silentLogger } from '../src/log.js';
import type {
  SendTextInput,
  SyncMessagesInput,
  SyncMessagesResult,
  WeComGateway,
  WeComRawMessage,
} from '../src/wecom/client.js';
import { computeSignature, encryptMessage } from '../src/wecom/crypto.js';

const CORP_ID = 'wx5823bf96d3bd56c7';
const CALLBACK_TOKEN = 'callbackToken123';
const AES_KEY = 'jWmYm7qr5nMoAUwZRjGtBxmz3KA1tkAj3ykkR6q2B2C';
const FIXED_NOW_MS = 1_800_000_000_000;
const FIXED_NOW_SECONDS = Math.floor(FIXED_NOW_MS / 1000);
const TIMESTAMP = String(FIXED_NOW_SECONDS);
const NONCE = 'callback-nonce';

const LIVE_ENV = {
  NODE_ENV: 'test',
  WECOM_ENABLED: 'true',
  WECOM_CORP_ID: CORP_ID,
  WECOM_APP_SECRET: 'test-app-secret',
  WECOM_CALLBACK_TOKEN: CALLBACK_TOKEN,
  WECOM_CALLBACK_ENCODING_AES_KEY: AES_KEY,
  LLM_PROVIDER: 'mock',
};

interface RunningServer {
  baseUrl: string;
  close: () => Promise<void>;
}

interface Deferred {
  promise: Promise<void>;
  resolve: () => void;
}

function createDeferred(): Deferred {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

async function startServer(app: Express): Promise<RunningServer> {
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('Unexpected server address');
  }
  const { port } = address as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) {
            reject(error);
          } else {
            resolve();
          }
        });
        server.closeAllConnections();
      }),
  };
}

class FakeWeComGateway implements WeComGateway {
  readonly syncCalls: SyncMessagesInput[] = [];
  readonly sent: SendTextInput[] = [];

  constructor(private readonly pages: SyncMessagesResult[]) {}

  async syncMessages(input: SyncMessagesInput): Promise<SyncMessagesResult> {
    this.syncCalls.push(input);
    return this.pages.shift() ?? {
      msgList: [],
      nextCursor: input.cursor ?? 'end',
      hasMore: false,
    };
  }

  async sendText(input: SendTextInput): Promise<void> {
    this.sent.push(input);
  }
}

class GatedLlm implements LlmProvider {
  readonly calls: string[] = [];
  private readonly gate = createDeferred();

  async generateReply(text: string): Promise<string> {
    this.calls.push(text);
    await this.gate.promise;
    return `[MOCK] 收到：${text}`;
  }

  release(): void {
    this.gate.resolve();
  }
}

function customerText(
  msgid: string,
  content: string,
  sendTime = FIXED_NOW_SECONDS,
  externalUserId = 'wm_customer',
): WeComRawMessage {
  return {
    msgid,
    open_kfid: 'wk_test',
    external_userid: externalUserId,
    send_time: sendTime,
    origin: 3,
    msgtype: 'text',
    text: { content },
  };
}

function createCallbackSignature(encrypted: string): string {
  return computeSignature(CALLBACK_TOKEN, TIMESTAMP, NONCE, encrypted);
}

function buildVerifyUrl(baseUrl: string, echostrPlain: string, tamperSignature = false): string {
  const echostr = encryptMessage({
    encodingAesKey: AES_KEY,
    receiveId: CORP_ID,
    plaintext: echostrPlain,
  });
  const query = new URLSearchParams({
    msg_signature: tamperSignature ? '0'.repeat(40) : createCallbackSignature(echostr),
    timestamp: TIMESTAMP,
    nonce: NONCE,
    echostr,
  });
  return `${baseUrl}/webhooks/wecom/kf?${query.toString()}`;
}

function buildEventXml(eventToken: string, openKfId: string): { body: string; signature: string } {
  const inner = [
    '<xml>',
    `<ToUserName><![CDATA[${CORP_ID}]]></ToUserName>`,
    `<CreateTime>${TIMESTAMP}</CreateTime>`,
    '<MsgType><![CDATA[event]]></MsgType>',
    '<Event><![CDATA[kf_msg_or_event]]></Event>',
    `<Token><![CDATA[${eventToken}]]></Token>`,
    `<OpenKfId><![CDATA[${openKfId}]]></OpenKfId>`,
    '</xml>',
  ].join('');
  const encrypted = encryptMessage({
    encodingAesKey: AES_KEY,
    receiveId: CORP_ID,
    plaintext: inner,
  });
  const body = [
    '<xml>',
    `<ToUserName><![CDATA[${CORP_ID}]]></ToUserName>`,
    '<AgentID><![CDATA[1000002]]></AgentID>',
    `<Encrypt><![CDATA[${encrypted}]]></Encrypt>`,
    '</xml>',
  ].join('');
  return { body, signature: createCallbackSignature(encrypted) };
}

function postCallback(
  baseUrl: string,
  event: { body: string; signature: string },
  tamperSignature = false,
): Promise<Response> {
  const query = new URLSearchParams({
    msg_signature: tamperSignature ? 'f'.repeat(40) : event.signature,
    timestamp: TIMESTAMP,
    nonce: NONCE,
  });
  return fetch(`${baseUrl}/webhooks/wecom/kf?${query.toString()}`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/xml' },
    body: event.body,
    signal: AbortSignal.timeout(2000),
  });
}

describe('runtime modes', () => {
  test('mock mode exposes the simulator and hides WeCom callbacks', async () => {
    const runtime = createRuntime(
      loadConfig({ NODE_ENV: 'test', WECOM_ENABLED: 'false', LLM_PROVIDER: 'mock' }),
      { logger: silentLogger },
    );
    const server = await startServer(runtime.app);

    try {
      const response = await fetch(`${server.baseUrl}/dev/simulate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '你好' }),
      });
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { reply: '[MOCK] 收到：你好' });

      const callbackCheck = await fetch(`${server.baseUrl}/webhooks/wecom/kf`);
      assert.equal(callbackCheck.status, 404);

      const postCheck = await fetch(`${server.baseUrl}/webhooks/wecom/kf`, {
        method: 'POST',
        body: '<xml></xml>',
      });
      assert.equal(postCheck.status, 404);
    } finally {
      await server.close();
    }
  });

  test('production mode hides the simulator and keeps health checks available', async () => {
    const runtime = createRuntime(
      loadConfig({ NODE_ENV: 'production', WECOM_ENABLED: 'false', LLM_PROVIDER: 'mock' }),
      { logger: silentLogger },
    );
    const server = await startServer(runtime.app);

    try {
      const health = await fetch(`${server.baseUrl}/healthz`);
      assert.equal(health.status, 200);
      assert.deepEqual(await health.json(), { status: 'ok' });

      const simulate = await fetch(`${server.baseUrl}/dev/simulate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: '你好' }),
      });
      assert.equal(simulate.status, 404);
    } finally {
      await server.close();
    }
  });

  test('live mode rejects missing or invalid WeCom settings', () => {
    assert.throws(
      () => loadConfig({ WECOM_ENABLED: 'true' }),
      /Missing required WeCom settings/,
    );
    assert.throws(
      () =>
        loadConfig({
          ...LIVE_ENV,
          WECOM_CALLBACK_ENCODING_AES_KEY: 'too-short',
        }),
      /exactly 43 letters or digits/,
    );
  });
});

describe('WeCom callback routes', () => {
  test('live mode verifies callback URLs and returns exact plaintext', async () => {
    const runtime = createRuntime(loadConfig(LIVE_ENV), {
      wecomClient: new FakeWeComGateway([]),
      logger: silentLogger,
      now: () => FIXED_NOW_MS,
    });
    const server = await startServer(runtime.app);

    try {
      const valid = await fetch(buildVerifyUrl(server.baseUrl, 'echo-ok'));
      assert.equal(valid.status, 200);
      assert.match(valid.headers.get('content-type') ?? '', /^text\/plain/);
      assert.equal(await valid.text(), 'echo-ok');

      const tampered = await fetch(buildVerifyUrl(server.baseUrl, 'echo-ok', true));
      assert.equal(tampered.status, 403);

      const missing = await fetch(`${server.baseUrl}/webhooks/wecom/kf`);
      assert.equal(missing.status, 400);
    } finally {
      await server.close();
    }
  });

  test('invalid POST signature is rejected before syncing messages', async () => {
    const fake = new FakeWeComGateway([]);
    const runtime = createRuntime(loadConfig(LIVE_ENV), {
      wecomClient: fake,
      logger: silentLogger,
      now: () => FIXED_NOW_MS,
    });
    const flow = runtime.flow;
    assert.ok(flow);
    const server = await startServer(runtime.app);

    try {
      const response = await postCallback(
        server.baseUrl,
        buildEventXml('callback-token', 'wk_test'),
        true,
      );
      assert.equal(response.status, 403);
      await flow.idle();
      assert.equal(fake.syncCalls.length, 0);
      assert.equal(fake.sent.length, 0);
    } finally {
      await server.close();
    }
  });

  test('acknowledges fast, then syncs pages, filters messages, and deduplicates', async () => {
    const oldMessage = customerText('m_old', '旧消息', FIXED_NOW_SECONDS - 1);
    const staffMessage: WeComRawMessage = {
      msgid: 'm_staff',
      open_kfid: 'wk_test',
      external_userid: 'wm_customer',
      send_time: FIXED_NOW_SECONDS,
      origin: 5,
      msgtype: 'text',
      text: { content: '接待人员消息' },
    };
    const imageMessage: WeComRawMessage = {
      msgid: 'm_image',
      open_kfid: 'wk_test',
      external_userid: 'wm_customer',
      send_time: FIXED_NOW_SECONDS,
      origin: 3,
      msgtype: 'image',
    };
    const firstCustomerMessage = customerText('m_1', '第一条');
    const secondCustomerMessage = customerText('m_2', '第二条');
    const thirdCustomerMessage = customerText('m_3', '第三条');

    const fake = new FakeWeComGateway([
      {
        msgList: [oldMessage, staffMessage, imageMessage, firstCustomerMessage],
        nextCursor: 'cursor_1',
        hasMore: true,
      },
      { msgList: [], nextCursor: 'cursor_2', hasMore: true },
      { msgList: [secondCustomerMessage], nextCursor: 'cursor_3', hasMore: false },
      {
        msgList: [firstCustomerMessage, thirdCustomerMessage],
        nextCursor: 'cursor_4',
        hasMore: false,
      },
    ]);
    const llm = new GatedLlm();
    const runtime = createRuntime(loadConfig(LIVE_ENV), {
      wecomClient: fake,
      llm,
      logger: silentLogger,
      now: () => FIXED_NOW_MS,
    });
    const flow = runtime.flow;
    assert.ok(flow);
    const server = await startServer(runtime.app);

    try {
      // The model is still blocked, but the callback must already be acknowledged.
      const firstResponse = await postCallback(
        server.baseUrl,
        buildEventXml('evt-token-1', 'wk_test'),
      );
      assert.equal(firstResponse.status, 200);
      assert.equal(await firstResponse.text(), 'success');

      llm.release();
      await flow.idle();

      assert.deepEqual(llm.calls, ['第一条', '第二条']);
      assert.deepEqual(fake.sent, [
        { openKfId: 'wk_test', externalUserId: 'wm_customer', text: '[MOCK] 收到：第一条' },
        { openKfId: 'wk_test', externalUserId: 'wm_customer', text: '[MOCK] 收到：第二条' },
      ]);
      assert.equal(fake.syncCalls.length, 3);
      assert.equal(fake.syncCalls[0]?.cursor, undefined);
      assert.equal(fake.syncCalls[1]?.token, 'evt-token-1');
      assert.equal(fake.syncCalls[1]?.cursor, 'cursor_1');
      assert.equal(fake.syncCalls[2]?.cursor, 'cursor_2');

      const secondResponse = await postCallback(
        server.baseUrl,
        buildEventXml('evt-token-2', 'wk_test'),
      );
      assert.equal(secondResponse.status, 200);
      assert.equal(await secondResponse.text(), 'success');
      await flow.idle();

      assert.equal(fake.syncCalls.length, 4);
      assert.equal(fake.syncCalls[3]?.token, 'evt-token-2');
      assert.equal(fake.syncCalls[3]?.cursor, 'cursor_3');
      assert.deepEqual(llm.calls, ['第一条', '第二条', '第三条']);
      assert.equal(fake.sent.length, 3);
      assert.equal(fake.sent[2]?.text, '[MOCK] 收到：第三条');
    } finally {
      llm.release();
      await flow.idle();
      await server.close();
    }
  });
});
