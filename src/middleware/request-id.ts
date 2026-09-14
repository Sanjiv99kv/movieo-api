import { randomUUID } from "node:crypto";

import type { RequestHandler } from "express";

const HEADER = "x-request-id";

/**
 * Honours an inbound request id from a proxy or the front end, otherwise mints
 * one. Every log line and error response carries it, so a user-reported failure
 * can be traced to exact log lines.
 */
export const requestId: RequestHandler = (req, res, next) => {
  const inbound = req.get(HEADER);
  const id = inbound && inbound.length <= 128 ? inbound : randomUUID();

  req.id = id;
  res.setHeader(HEADER, id);
  next();
};
