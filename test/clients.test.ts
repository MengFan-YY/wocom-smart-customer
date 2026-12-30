import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { OpenAiCompatibleProvider } from '../src/llm.js';
import { WeComApiClient } from '../src/wecom/client.js';

interface CapturedRequest {
  url: string;
  method: string | undefined;
  headers: RequestInit['headers'];
  body: string | undefined;
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function createFetch(handler: (url: string, init: RequestInit | undefined) => Response): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = input instanceof Request ? input.url : String(input);
    return handler(url, init);
  }) as typeof fetch;
}

describe('OpenAI-compatible provider', () => {
  test('sends the configured chat completion request and returns text content', async () => {
    const requests: CapturedRequest[] = [];
    const fetchImpl = createFetch((url, init) => {
      requests.push({
        url,
        method: init?.method,
        headers: init?.headers,
        body: typeof init?.body === 'string' ? init.body : undefined,
      });
      return jsonResponse({ choices: [{ message: { content: ' 你好 ' } }] });
    });

    const provider = new OpenAiCompatibleProvider({
      baseUrl: 'https://llm.example/v1/',
      model: 'test-model',
      apiKey: 'test-key',
      systemPrompt: 'system prompt',
      fetchImpl,
    });
    const reply = await provider.generateReply('在吗');

    assert.equal(reply, ' 你好 ');
    assert.equal(requests.length, 1);
    assert.equal(requests[0]?.url, 'https://llm.example/v1/chat/completions');
    assert.equal(requests[0]?.method, 'POST');
    assert.equal(
      (requests[0]?.headers as Record<string, string>).Authorization,
      'Bearer test-key',
    );
    assert.deepEqual(JSON.parse(requests[0]?.body ?? '{}'), {
      model: 'test-model',
      messages: [
        { role: 'system', content: 'system prompt' },
        { role: 'user', content: '在吗' },
      ],
      stream: false,
    });
  });
});

describe('WeCom API client', () => {
  test('caches the token, sends sync_msg with cursor, and sends text replies', async () => {
    const requests: CapturedRequest[] = [];
    const fetchImpl = createFetch((url, init) => {
      requests.push({
        url,
        method: init?.method,
        headers: init?.headers,
        body: typeof init?.body === 'string' ? init.body : undefined,
      });
      if (url.includes('/cgi-bin/gettoken')) {
        return jsonResponse({
          errcode: 0,
          errmsg: 'ok',
          access_token: 'token-1',
          expires_in: 7200,
        });
      }
      if (url.includes('/cgi-bin/kf/sync_msg')) {
        return jsonResponse({
          errcode: 0,
          errmsg: 'ok',
          next_cursor: 'cursor_2',
          has_more: 0,
          msg_list: [
            {
              msgid: 'm_1',
              open_kfid: 'wk_1',
              external_userid: 'wm_1',
              send_time: 123,
              origin: 3,
              msgtype: 'text',
              text: { content: 'hello' },
            },
          ],
        });
      }
      if (url.includes('/cgi-bin/kf/send_msg')) {
        return jsonResponse({ errcode: 0, errmsg: 'ok', msgid: 'generated' });
      }
      return jsonResponse({ errcode: 40000, errmsg: 'unexpected route' });
    });

    const client = new WeComApiClient({
      corpId: 'corp-id',
      appSecret: 'app-secret',
      fetchImpl,
      now: () => 1_000,
    });

    const page = await client.syncMessages({ token: 'callback-token', openKfId: 'wk_1', cursor: 'cursor_1' });
    assert.equal(page.nextCursor, 'cursor_2');
    assert.equal(page.hasMore, false);
    assert.equal(page.msgList[0]?.text?.content, 'hello');

    await client.sendText({ openKfId: 'wk_1', externalUserId: 'wm_1', text: 'reply text' });

    const tokenRequest = requests.find((request) => request.url.includes('/cgi-bin/gettoken'));
    assert.ok(tokenRequest);
    assert.equal(new URL(tokenRequest.url).searchParams.get('corpid'), 'corp-id');
    assert.equal(new URL(tokenRequest.url).searchParams.get('corpsecret'), 'app-secret');

    const syncRequest = requests.find((request) => request.url.includes('/cgi-bin/kf/sync_msg'));
    assert.ok(syncRequest);
    assert.equal(new URL(syncRequest.url).searchParams.get('access_token'), 'token-1');
    assert.deepEqual(JSON.parse(syncRequest.body ?? '{}'), {
      token: 'callback-token',
      limit: 1000,
      open_kfid: 'wk_1',
      cursor: 'cursor_1',
    });

    const sendRequest = requests.find((request) => request.url.includes('/cgi-bin/kf/send_msg'));
    assert.ok(sendRequest);
    assert.deepEqual(JSON.parse(sendRequest.body ?? '{}'), {
      touser: 'wm_1',
      open_kfid: 'wk_1',
      msgtype: 'text',
      text: { content: 'reply text' },
    });
    assert.equal(requests.filter((request) => request.url.includes('/cgi-bin/gettoken')).length, 1);
  });

  test('refreshes an expired token once when sync_msg returns 42001', async () => {
    let tokenRequests = 0;
    let syncRequests = 0;
    const fetchImpl = createFetch((url) => {
      if (url.includes('/cgi-bin/gettoken')) {
        tokenRequests += 1;
        return jsonResponse({
          errcode: 0,
          errmsg: 'ok',
          access_token: `token-${tokenRequests}`,
          expires_in: 7200,
        });
      }
      if (url.includes('/cgi-bin/kf/sync_msg')) {
        syncRequests += 1;
        const accessToken = new URL(url).searchParams.get('access_token');
        if (accessToken === 'token-1') {
          return jsonResponse({ errcode: 42001, errmsg: 'access_token expired' });
        }
        return jsonResponse({
          errcode: 0,
          errmsg: 'ok',
          next_cursor: 'cursor_1',
          has_more: 0,
          msg_list: [],
        });
      }
      return jsonResponse({ errcode: 40000, errmsg: 'unexpected route' });
    });

    const client = new WeComApiClient({
      corpId: 'corp-id',
      appSecret: 'app-secret',
      fetchImpl,
      now: () => 1_000,
    });

    const page = await client.syncMessages({ token: 'callback-token', openKfId: 'wk_1' });
    assert.equal(page.hasMore, false);
    assert.equal(tokenRequests, 2);
    assert.equal(syncRequests, 2);
  });
});
