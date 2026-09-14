import pino from "pino";

import { env, isDevelopment, isTest } from "../config/env.js";

export const logger = pino({
  level: isTest ? "silent" : env.LOG_LEVEL,
  // Pretty, human-readable lines locally; newline-delimited JSON everywhere else
  // so a log shipper can parse it.
  ...(isDevelopment
    ? {
        transport: {
          target: "pino-pretty",
          options: {
            colorize: true,
            translateTime: "HH:MM:ss",
            ignore: "pid,hostname",
          },
        },
      }
    : {}),
  redact: {
    paths: [
      "req.headers.authorization",
      "req.headers.cookie",
      "res.headers['set-cookie']",
      "*.password",
      "*.token",
    ],
    censor: "[redacted]",
  },
});

export type Logger = typeof logger;
