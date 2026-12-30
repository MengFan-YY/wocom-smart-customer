import type { LlmConfig } from './config.js';

const DEFAULT_LLM_TIMEOUT_MS = 30_000;

export interface LlmProvider {
  generateReply(text: string): Promise<string>;
}

export interface OpenAiCompatibleOptions {
  baseUrl: string;
  model: string;
  apiKey: string;
  systemPrompt: string;
  fetchImpl?: typeof fetch | undefined;
  timeoutMs?: number | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export class MockLlmProvider implements LlmProvider {
  async generateReply(text: string): Promise<string> {
    return `[MOCK] 收到：${text}`;
  }
}

export class OpenAiCompatibleProvider implements LlmProvider {
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly apiKey: string;
  private readonly systemPrompt: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: OpenAiCompatibleOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.model = options.model;
    this.apiKey = options.apiKey;
    this.systemPrompt = options.systemPrompt;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_LLM_TIMEOUT_MS;
  }

  async generateReply(text: string): Promise<string> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }

    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: this.model,
          messages: [
            { role: 'system', content: this.systemPrompt },
            { role: 'user', content: text },
          ],
          stream: false,
        }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch {
      throw new Error('model request failed');
    }

    if (!response.ok) {
      throw new Error(`model request failed: HTTP ${response.status}`);
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new Error('model response is not valid JSON');
    }

    if (!isRecord(payload) || !Array.isArray(payload.choices)) {
      throw new Error('model response is missing choices');
    }
    const firstChoice: unknown = payload.choices[0];
    if (!isRecord(firstChoice) || !isRecord(firstChoice.message)) {
      throw new Error('model response is missing message');
    }
    if (typeof firstChoice.message.content !== 'string') {
      throw new Error('model response is missing text content');
    }
    return firstChoice.message.content;
  }
}

export function createLlmProvider(config: LlmConfig, fetchImpl?: typeof fetch): LlmProvider {
  if (config.provider === 'mock') {
    return new MockLlmProvider();
  }
  return new OpenAiCompatibleProvider({
    baseUrl: config.baseUrl,
    model: config.model,
    apiKey: config.apiKey,
    systemPrompt: config.systemPrompt,
    fetchImpl,
  });
}
