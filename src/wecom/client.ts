const WECOM_API_BASE_URL = 'https://qyapi.weixin.qq.com';
const DEFAULT_HTTP_TIMEOUT_MS = 10_000;
const TOKEN_REFRESH_MARGIN_MS = 5 * 60 * 1000;
const TOKEN_ERROR_CODES = new Set([40014, 42001]);

export class WeComApiError extends Error {
  readonly errcode: number;
  readonly errmsg: string;

  constructor(operation: string, errcode: number, errmsg: string) {
    super(`${operation} failed: ${errcode} ${errmsg}`.trim());
    this.name = 'WeComApiError';
    this.errcode = errcode;
    this.errmsg = errmsg;
  }
}

export interface WeComRawMessage {
  msgid: string;
  open_kfid?: string;
  external_userid?: string;
  send_time: number;
  origin: number;
  msgtype: string;
  text?: {
    content?: string;
  };
  event?: Record<string, unknown>;
}

export interface SyncMessagesInput {
  token: string;
  openKfId: string;
  cursor?: string | undefined;
}

export interface SyncMessagesResult {
  msgList: WeComRawMessage[];
  nextCursor: string;
  hasMore: boolean;
}

export interface SendTextInput {
  openKfId: string;
  externalUserId: string;
  text: string;
}

export interface WeComGateway {
  syncMessages(input: SyncMessagesInput): Promise<SyncMessagesResult>;
  sendText(input: SendTextInput): Promise<void>;
}

export interface WeComApiClientOptions {
  corpId: string;
  appSecret: string;
  fetchImpl?: typeof fetch | undefined;
  now?: (() => number) | undefined;
  timeoutMs?: number | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export class WeComApiClient implements WeComGateway {
  private readonly corpId: string;
  private readonly appSecret: string;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly timeoutMs: number;
  private accessToken: string | null = null;
  private accessTokenExpiresAt = 0;

  constructor(options: WeComApiClientOptions) {
    this.corpId = options.corpId;
    this.appSecret = options.appSecret;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.now = options.now ?? Date.now;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS;
  }

  async syncMessages(input: SyncMessagesInput): Promise<SyncMessagesResult> {
    const body: Record<string, unknown> = {
      token: input.token,
      limit: 1000,
      open_kfid: input.openKfId,
    };
    if (input.cursor) {
      body.cursor = input.cursor;
    }

    const payload = await this.requestWithToken((accessToken) =>
      this.postJson('sync_msg', accessToken, body),
    );

    if (!Array.isArray(payload.msg_list)) {
      throw new Error('sync_msg failed: missing msg_list');
    }
    if (typeof payload.next_cursor !== 'string') {
      throw new Error('sync_msg failed: missing next_cursor');
    }

    return {
      msgList: payload.msg_list as WeComRawMessage[],
      nextCursor: payload.next_cursor,
      hasMore: payload.has_more === 1,
    };
  }

  async sendText(input: SendTextInput): Promise<void> {
    const body = {
      touser: input.externalUserId,
      open_kfid: input.openKfId,
      msgtype: 'text',
      text: { content: input.text },
    };

    await this.requestWithToken((accessToken) =>
      this.postJson('send_msg', accessToken, body),
    );
  }

  private async getAccessToken(): Promise<string> {
    if (this.accessToken && this.now() < this.accessTokenExpiresAt) {
      return this.accessToken;
    }

    const query = new URLSearchParams({
      corpid: this.corpId,
      corpsecret: this.appSecret,
    });
    const response = await this.fetchImpl(
      `${WECOM_API_BASE_URL}/cgi-bin/gettoken?${query.toString()}`,
      { method: 'GET', signal: AbortSignal.timeout(this.timeoutMs) },
    );
    const payload = await this.parseWeComResponse(response, 'gettoken');

    if (typeof payload.access_token !== 'string' || payload.access_token.length === 0) {
      throw new Error('gettoken failed: missing access_token');
    }
    if (typeof payload.expires_in !== 'number' || !Number.isFinite(payload.expires_in)) {
      throw new Error('gettoken failed: missing expires_in');
    }

    this.accessToken = payload.access_token;
    this.accessTokenExpiresAt =
      this.now() + Math.max(0, payload.expires_in * 1000 - TOKEN_REFRESH_MARGIN_MS);
    return this.accessToken;
  }

  private async requestWithToken<T>(operation: (accessToken: string) => Promise<T>): Promise<T> {
    const accessToken = await this.getAccessToken();
    try {
      return await operation(accessToken);
    } catch (error) {
      if (error instanceof WeComApiError && TOKEN_ERROR_CODES.has(error.errcode)) {
        this.accessToken = null;
        this.accessTokenExpiresAt = 0;
        const refreshedToken = await this.getAccessToken();
        return operation(refreshedToken);
      }
      throw error;
    }
  }

  private async postJson(
    operation: string,
    accessToken: string,
    body: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const query = new URLSearchParams({ access_token: accessToken });
    const response = await this.fetchImpl(
      `${WECOM_API_BASE_URL}/cgi-bin/kf/${operation}?${query.toString()}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      },
    );
    return this.parseWeComResponse(response, operation);
  }

  private async parseWeComResponse(response: Response, operation: string): Promise<Record<string, unknown>> {
    if (!response.ok) {
      throw new Error(`${operation} failed: HTTP ${response.status}`);
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new Error(`${operation} failed: invalid JSON response`);
    }
    if (!isRecord(payload) || typeof payload.errcode !== 'number') {
      throw new Error(`${operation} failed: unexpected response`);
    }

    const errmsg = typeof payload.errmsg === 'string' ? payload.errmsg : '';
    if (payload.errcode !== 0) {
      throw new WeComApiError(operation, payload.errcode, errmsg);
    }
    return payload;
  }
}
