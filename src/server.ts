import { existsSync } from 'node:fs';
import { createRuntime } from './app.js';
import { ConfigError, loadConfig, type AppConfig } from './config.js';
import { createConsoleLogger, errorMessage } from './log.js';

const logger = createConsoleLogger();

try {
  if (existsSync('.env')) {
    process.loadEnvFile('.env');
  }
} catch (error) {
  logger.error('env_load_failed', { error: errorMessage(error) });
  process.exit(1);
}

let config: AppConfig;
try {
  config = loadConfig();
} catch (error) {
  logger.error('config_invalid', {
    error: errorMessage(error),
    isConfigError: error instanceof ConfigError,
  });
  process.exit(1);
}

const runtime = createRuntime(config);
const server = runtime.app.listen(config.port, config.host, () => {
  logger.info('server_started', {
    host: config.host,
    port: config.port,
    wecomEnabled: config.wecomEnabled,
    llmProvider: config.llm.provider,
    nodeEnv: config.nodeEnv,
  });
});

server.on('error', (error: Error) => {
  logger.error('server_error', { error: errorMessage(error) });
  process.exit(1);
});

const shutdown = (signal: string): void => {
  logger.info('shutdown_started', { signal });
  server.close((error?: Error) => {
    if (error) {
      logger.error('shutdown_failed', { error: errorMessage(error) });
      process.exit(1);
    }
    process.exit(0);
  });
  const timer = setTimeout(() => {
    logger.warn('shutdown_timeout');
    process.exit(1);
  }, 5000);
  timer.unref();
};

process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));
