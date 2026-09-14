import { existsSync } from "node:fs";
import path from "node:path";

import nodemailer, { type Transporter } from "nodemailer";

import { env, isTest } from "../config/env.js";
import { LOGO_CID } from "./email-templates.js";
import { logger } from "./logger.js";

export interface Email {
  to: string;
  subject: string;
  /** Plain-text part. Always present — some clients render nothing else. */
  text: string;
  /** HTML part. Optional so a caller can send text-only. */
  html?: string;
}

/**
 * Resolved against the package root, so it works both under tsx (src/lib/..)
 * and from the build (dist/lib/..) — tsc does not copy assets into dist.
 */
const LOGO_PATH = path.join(__dirname, "..", "..", "assets", "movieo-logo.png");

/**
 * The inline logo, as a CID attachment. Returns nothing for text-only mail, or
 * if the file is missing — a missing logo degrades to the alt text rather than
 * failing the send.
 */
function logoAttachment(email: Email) {
  if (!email.html || !existsSync(LOGO_PATH)) return [];
  return [
    {
      filename: "movieo-logo.png",
      path: LOGO_PATH,
      cid: LOGO_CID,
      // Inline, so clients render it in place instead of listing it as a
      // downloadable attachment next to the message.
      contentDisposition: "inline" as const,
    },
  ];
}

export interface Mailer {
  readonly name: string;
  send(email: Email): Promise<void>;
  /** Checks the transport can actually deliver. Called once at startup. */
  verify(): Promise<boolean>;
}

/**
 * Development transport: writes the message to the log instead of sending it.
 *
 * This is the default, and deliberately so. On a laptop the addresses in the
 * database are typos and throwaways; a real send to one of those is a real
 * email to a real stranger. Turning delivery on is an explicit act.
 */
class ConsoleMailer implements Mailer {
  readonly name = "console";

  send(email: Email): Promise<void> {
    if (!isTest) {
      logger.info(
        { to: email.to, subject: email.subject, body: email.text },
        "Email (console transport — not actually sent)",
      );
    }
    return Promise.resolve();
  }

  verify(): Promise<boolean> {
    return Promise.resolve(true);
  }
}

/** Real delivery over SMTP. */
class SmtpMailer implements Mailer {
  readonly name = "smtp";
  private readonly transporter: Transporter;

  constructor() {
    this.transporter = nodemailer.createTransport({
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      // true = implicit TLS (port 465); false = STARTTLS upgrade (587).
      secure: env.SMTP_SECURE,
      ...(env.SMTP_USER && env.SMTP_PASS
        ? { auth: { user: env.SMTP_USER, pass: env.SMTP_PASS } }
        : {}),
      // A hung SMTP handshake must not hold a request open indefinitely.
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
    });
  }

  async send(email: Email): Promise<void> {
    const info = await this.transporter.sendMail({
      from: env.MAIL_FROM,
      to: email.to,
      subject: email.subject,
      text: email.text,
      ...(email.html ? { html: email.html, attachments: logoAttachment(email) } : {}),
      ...(env.MAIL_REPLY_TO ? { replyTo: env.MAIL_REPLY_TO } : {}),
    });

    // "Accepted", not "delivered" — the relay took the message, which is all
    // SMTP can tell us. A relay will happily 250 a message it is about to drop
    // (unverified sender, suppressed recipient), so log what it actually said
    // and which addresses it took. The body is never logged: a login code in
    // the log is a login code in whatever ships the logs.
    logger.info(
      {
        to: email.to,
        subject: email.subject,
        messageId: info.messageId,
        accepted: info.accepted,
        rejected: info.rejected,
        response: info.response,
      },
      "Email accepted by the relay",
    );

    if (info.rejected && info.rejected.length > 0) {
      logger.warn(
        { rejected: info.rejected, response: info.response },
        "The relay rejected some recipients",
      );
    }
  }

  async verify(): Promise<boolean> {
    try {
      await this.transporter.verify();
      return true;
    } catch (error) {
      logger.error({ err: error, host: env.SMTP_HOST }, "SMTP verification failed");
      return false;
    }
  }
}

/** Captures messages instead of sending, so tests can assert on what was sent. */
export class MemoryMailer implements Mailer {
  readonly name = "memory";
  readonly sent: Email[] = [];

  send(email: Email): Promise<void> {
    this.sent.push(email);
    return Promise.resolve();
  }

  verify(): Promise<boolean> {
    return Promise.resolve(true);
  }

  lastTo(to: string): Email | undefined {
    return [...this.sent]
      .reverse()
      .find((email) => email.to.toLowerCase() === to.toLowerCase());
  }

  clear(): void {
    this.sent.length = 0;
  }
}

/**
 * One switch decides delivery. Everything else about a message — templates,
 * call sites, tests — is identical either way.
 */
let mailer: Mailer = env.MAIL_ENABLED && !isTest ? new SmtpMailer() : new ConsoleMailer();

export const getMailer = (): Mailer => mailer;

/** Test seam — swap the transport without a DI container. */
export const setMailer = (next: Mailer): void => {
  mailer = next;
};
