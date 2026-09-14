import type { Request, Response } from "express";

import { getHealthReport } from "./health.service.js";

/**
 * Liveness: the process is up and the event loop is responsive. Deliberately
 * checks nothing external — a database outage should not get the container
 * restarted in a loop.
 */
export function live(_req: Request, res: Response): void {
  res.status(200).json({ status: "ok", uptimeSeconds: Math.round(process.uptime()) });
}

/** Readiness: every dependency this instance needs is reachable. */
export async function ready(_req: Request, res: Response): Promise<void> {
  const report = await getHealthReport();
  res.status(report.status === "ok" ? 200 : 503).json(report);
}
