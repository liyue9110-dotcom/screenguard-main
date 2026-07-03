const fs = require('fs');
const path = require('path');
const winston = require('winston');
const DailyRotateFile = require('winston-daily-rotate-file');

function resolveLogDir() {
  // 1) Explicit override: SG_LOG_DIR is set by main.js to the app
  //    installation directory (e.g. D:\ScreenGuard\logs\server) instead
  //    of %APPDATA% to avoid filling up the C drive.
  if (process.env.SG_LOG_DIR) {
    return process.env.SG_LOG_DIR;
  }

  // 2) Legacy: SG_DATA_DIR (main.js may still set this for config/data).
  if (process.env.SG_DATA_DIR) {
    return path.join(process.env.SG_DATA_DIR, 'logs', 'server');
  }

  // 3) Electron's userData path.
  if (process.versions?.electron) {
    try {
      const { app } = require('electron');
      if (app?.getPath) {
        return path.join(app.getPath('userData'), 'logs', 'server');
      }
    } catch (_error) {}
  }

  // 4) Dev / standalone fallback.
  return path.resolve(__dirname, '../../../../logs/server');
}

// `logDir` is intentionally captured at module-load time because
// winston-daily-rotate-file locks the destination path on transport
// creation. main.js guarantees SG_DATA_DIR is set BEFORE the require that
// pulls this module in. If we ever lose that guarantee, the lazy
// `getLogDir()` helper below lets us re-derive the path at runtime.
const logDir = resolveLogDir();
fs.mkdirSync(logDir, { recursive: true });

// Public helper: re-derive the log directory at runtime. Useful for the
// diagnostic-report exporter, startup-*.log writer, or any code that
// wants to look up the same location without re-implementing the
// precedence chain.
function getLogDir() {
  if (process.env.SG_LOG_DIR) {
    return process.env.SG_LOG_DIR;
  }
  if (process.env.SG_DATA_DIR) {
    return path.join(process.env.SG_DATA_DIR, 'logs', 'server');
  }
  return logDir;
}

const configuredLevel = String(process.env.LOG_LEVEL || 'info').toLowerCase();

function isConsoleSuppressed() {
  return configuredLevel === 'debug' && process.uptime() > 24 * 60 * 60;
}

function normalizeError(error) {
  if (!error) return undefined;
  if (typeof error === 'string') return { message: error };
  return {
    message: error.message,
    name: error.name,
    stack: error.stack
  };
}

const jsonFormat = winston.format.combine(
  winston.format.timestamp(),
  winston.format.errors({ stack: true }),
  winston.format((info) => {
    if (typeof info.level === 'string') {
      info.level = info.level.toUpperCase();
    }
    return info;
  })(),
  winston.format.json()
);

const logger = winston.createLogger({
  level: configuredLevel,
  format: jsonFormat,
  defaultMeta: { service: 'server-app' },
  transports: [
    new DailyRotateFile({
      filename: path.join(logDir, 'combined-%DATE%.log'),
      datePattern: 'YYYY-MM-DD',
      maxSize: '20m',
      maxFiles: '30d'
    }),
    new DailyRotateFile({
      filename: path.join(logDir, 'error-%DATE%.log'),
      datePattern: 'YYYY-MM-DD',
      maxSize: '20m',
      maxFiles: '30d',
      level: 'error'
    }),
    new winston.transports.Console({
      level: configuredLevel,
      format: winston.format.combine(
        winston.format((info) => (isConsoleSuppressed() ? false : info))(),
        winston.format.colorize(),
        winston.format.printf((info) => {
          const moduleName = info.module ? `[${info.module}] ` : '';
          return `${info.level} ${moduleName}${info.message}`;
        })
      )
    })
  ]
});

function withModule(moduleName) {
  const module = moduleName || 'unknown';
  return {
    error(message, details = {}) {
      const payload = { ...details, module };
      if (payload.error) payload.error = normalizeError(payload.error);
      logger.error(message, payload);
    },
    warn(message, details = {}) {
      const payload = { ...details, module };
      if (payload.error) payload.error = normalizeError(payload.error);
      logger.warn(message, payload);
    },
    info(message, details = {}) {
      logger.info(message, { ...details, module });
    },
    debug(message, details = {}) {
      logger.debug(message, { ...details, module });
    },
    userAction(action, details = {}) {
      logger.info(action, { ...details, module, type: 'user_action' });
    },
    apiCall(method, routePath, status, duration, details = {}) {
      logger.info(`${method} ${routePath} ${status} ${duration}ms`, {
        ...details,
        module,
        type: 'api_call',
        method,
        path: routePath,
        status,
        duration
      });
    },
    streamEvent(event, details = {}) {
      logger.info(`stream:${event}`, { ...details, module, type: 'stream_event', event });
    }
  };
}

module.exports = {
  logger,
  getModuleLogger: withModule,
  logDir,
  getLogDir
};
