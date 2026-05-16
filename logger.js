/**
 * logger.js
 * Logging Middleware — Winston-based structured logger.
 * All application logging must go through this module.
 * Console.log / inbuilt loggers are NOT used anywhere else.
 */

const { createLogger, format, transports } = require("winston");
const { combine, timestamp, printf, colorize, errors } = format;
const path = require("path");
const fs = require("fs");

// Ensure logs directory exists
const LOG_DIR = path.join(__dirname, "logs");
if (!fs.existsSync(LOG_DIR)) {
  fs.mkdirSync(LOG_DIR, { recursive: true });
}

// Custom log format: [TIMESTAMP] [LEVEL] [CONTEXT] message { meta }
const customFormat = printf(({ level, message, timestamp, context, ...meta }) => {
  const ctx = context ? `[${context}]` : "";
  const metaStr = Object.keys(meta).length ? ` ${JSON.stringify(meta)}` : "";
  return `${timestamp} [${level.toUpperCase()}] ${ctx} ${message}${metaStr}`;
});

const logger = createLogger({
  level: process.env.LOG_LEVEL || "debug",
  format: combine(
    errors({ stack: true }),
    timestamp({ format: "YYYY-MM-DD HH:mm:ss.SSS" }),
    customFormat
  ),
  transports: [
    // Human-readable coloured console output
    new transports.Console({
      format: combine(
        colorize({ all: true }),
        errors({ stack: true }),
        timestamp({ format: "YYYY-MM-DD HH:mm:ss.SSS" }),
        customFormat
      ),
    }),
    // Persistent file log — all levels
    new transports.File({
      filename: path.join(LOG_DIR, "app.log"),
      maxsize: 5 * 1024 * 1024, // 5 MB
      maxFiles: 3,
    }),
    // Separate file for errors only
    new transports.File({
      filename: path.join(LOG_DIR, "error.log"),
      level: "error",
      maxsize: 5 * 1024 * 1024,
      maxFiles: 3,
    }),
  ],
});

/**
 * Returns a child logger bound to a specific context/module name.
 * Usage: const log = require('./logger').child('VehicleScheduler');
 */
logger.child = function (context) {
  return {
    debug: (msg, meta = {}) => logger.log({ level: "debug", message: msg, context, ...meta }),
    info:  (msg, meta = {}) => logger.log({ level: "info",  message: msg, context, ...meta }),
    warn:  (msg, meta = {}) => logger.log({ level: "warn",  message: msg, context, ...meta }),
    error: (msg, meta = {}) => logger.log({ level: "error", message: msg, context, ...meta }),
  };
};

module.exports = logger;
