export type LlmProviderName = 'mock' | 'openai-compatible';

export interface WeComConfig {
  corpId: string;
  appSecret: string;
  callbackToken: string;
  callbackEncodingAesKey: string;
}

export interface LlmConfig {
  provider: LlmProviderName;
  baseUrl: string;
  model: string;
  apiKey: string;
  systemPrompt: string;
}

export interface AppConfig {
  nodeEnv: string;
  host: string;
  port: number;
  wecomEnabled: boolean;
  wecom: WeComConfig | null;
  llm: LlmConfig;
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

const DEFAULT_SYSTEM_PROMPT = '你是一个简洁、友好的智能客服助手。';
const CALLBACK_TOKEN_PATTERN = /^[A-Za-z0-9]{1,32}$/;
const ENCODING_AES_KEY_PATTERN = /^[A-Za-z0-9]{43}$/;

function readEnv(env: NodeJS.ProcessEnv, key: string): string {
  return (env[key] ?? '').trim();
}

function readBoolean(env: NodeJS.ProcessEnv, key: string, fallback: boolean): boolean {
  const value = readEnv(env, key).toLowerCase();
  if (!value) {
    return fallback;
  }
  if (value === 'true') {
    return true;
  }
  if (value === 'false') {
    return false;
  }
  throw new ConfigError(`${key} must be true or false`);
}

function readPort(env: NodeJS.ProcessEnv): number {
  const raw = readEnv(env, 'PORT') || '3000';
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ConfigError('PORT must be an integer between 1 and 65535');
  }
  return port;
}

function readWeComConfig(env: NodeJS.ProcessEnv, enabled: boolean): WeComConfig | null {
  if (!enabled) {
    return null;
  }

  const corpId = readEnv(env, 'WECOM_CORP_ID');
  const appSecret = readEnv(env, 'WECOM_APP_SECRET');
  const callbackToken = readEnv(env, 'WECOM_CALLBACK_TOKEN');
  const callbackEncodingAesKey = readEnv(env, 'WECOM_CALLBACK_ENCODING_AES_KEY');

  const missing = [
    ['WECOM_CORP_ID', corpId],
    ['WECOM_APP_SECRET', appSecret],
    ['WECOM_CALLBACK_TOKEN', callbackToken],
    ['WECOM_CALLBACK_ENCODING_AES_KEY', callbackEncodingAesKey],
  ]
    .filter(([, value]) => !value)
    .map(([name]) => name);

  if (missing.length > 0) {
    throw new ConfigError(`Missing required WeCom settings: ${missing.join(', ')}`);
  }
  if (!CALLBACK_TOKEN_PATTERN.test(callbackToken)) {
    throw new ConfigError('WECOM_CALLBACK_TOKEN must contain 1-32 letters or digits');
  }
  if (!ENCODING_AES_KEY_PATTERN.test(callbackEncodingAesKey)) {
    throw new ConfigError('WECOM_CALLBACK_ENCODING_AES_KEY must contain exactly 43 letters or digits');
  }

  return { corpId, appSecret, callbackToken, callbackEncodingAesKey };
}

function readLlmConfig(env: NodeJS.ProcessEnv): LlmConfig {
  const providerRaw = readEnv(env, 'LLM_PROVIDER') || 'mock';
  if (providerRaw !== 'mock' && providerRaw !== 'openai-compatible') {
    throw new ConfigError('LLM_PROVIDER must be mock or openai-compatible');
  }

  const configuredBaseUrl = readEnv(env, 'LLM_BASE_URL');
  const configuredModel = readEnv(env, 'LLM_MODEL');

  if (providerRaw === 'openai-compatible') {
    if (!configuredBaseUrl) {
      throw new ConfigError('LLM_BASE_URL is required when LLM_PROVIDER=openai-compatible');
    }
    if (!configuredModel) {
      throw new ConfigError('LLM_MODEL is required when LLM_PROVIDER=openai-compatible');
    }

    let parsedBaseUrl: URL;
    try {
      parsedBaseUrl = new URL(configuredBaseUrl);
    } catch {
      throw new ConfigError('LLM_BASE_URL must be a valid URL');
    }
    if (parsedBaseUrl.protocol !== 'http:' && parsedBaseUrl.protocol !== 'https:') {
      throw new ConfigError('LLM_BASE_URL must use http or https');
    }
  }

  return {
    provider: providerRaw,
    baseUrl: configuredBaseUrl || 'http://127.0.0.1:11434/v1',
    model: configuredModel || 'qwen3:4b',
    apiKey: readEnv(env, 'LLM_API_KEY'),
    systemPrompt: readEnv(env, 'LLM_SYSTEM_PROMPT') || DEFAULT_SYSTEM_PROMPT,
  };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const wecomEnabled = readBoolean(env, 'WECOM_ENABLED', false);

  return {
    nodeEnv: readEnv(env, 'NODE_ENV') || 'development',
    host: readEnv(env, 'HOST') || '127.0.0.1',
    port: readPort(env),
    wecomEnabled,
    wecom: readWeComConfig(env, wecomEnabled),
    llm: readLlmConfig(env),
  };
}
