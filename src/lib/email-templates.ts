import { env } from "../config/env.js";

/**
 * Email HTML is not web HTML.
 *
 * Outlook renders through Word, Gmail strips `<style>` blocks from forwarded
 * mail, and support for flexbox, grid and custom properties is patchy to
 * absent. So: tables for layout, every style inlined, a 600px shell, web-safe
 * font stacks, and literal hex colours — the app's oklch tokens converted once,
 * here, rather than shipped as syntax half the clients cannot parse.
 *
 * Every message also ships a plain-text part. Some people read mail that way,
 * some clients render nothing else, and spam filters mark HTML-only mail down.
 */

const BRAND = {
  crimson: "#DD1128",
  crimsonDark: "#B30D20",
  ink: "#040508",
  inkSoft: "#0B0D13",
  paper: "#FFFFFF",
  wash: "#F4F5F7",
  text: "#1A1D23",
  muted: "#6B7280",
  rule: "#E4E6EA",
} as const;

const FONT =
  "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

/**
 * The logo travels with the message as an inline (CID) attachment rather than a
 * remote URL. There is nowhere public to host it yet, and a remote image would
 * be blocked by default in most clients anyway; base64 data URIs are stripped
 * outright by Gmail and Outlook. CID is the one form that renders offline.
 */
export const LOGO_CID = "movieo-logo";

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

/** Belt and braces against header injection via a display name. */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

interface ShellOptions {
  /** Shown in the inbox preview line, after the subject. */
  preheader: string;
  heading: string;
  /** Paragraphs of body copy, already escaped. */
  body: string[];
  cta?: { label: string; url: string };
  /** A large monospaced value — the six-digit sign-in code. */
  callout?: string;
  /** Small print under the rule. */
  footnote?: string;
}

function shell({ preheader, heading, body, cta, callout, footnote }: ShellOptions): string {
  const paragraphs = body
    .map(
      (line) =>
        `<p style="margin:0 0 16px;font-family:${FONT};font-size:15px;line-height:1.6;color:${BRAND.text};">${line}</p>`,
    )
    .join("");

  // Buttons are a bordered table, not an <a> with padding: Outlook ignores
  // padding on inline elements and the button collapses to bare text.
  const button = cta
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:26px 0 6px;">
         <tr>
           <td align="center" bgcolor="${BRAND.crimson}" style="border-radius:6px;">
             <a href="${cta.url}" style="display:inline-block;padding:14px 30px;font-family:${FONT};font-size:15px;font-weight:700;color:#FFFFFF;text-decoration:none;border-radius:6px;">${escapeHtml(cta.label)}</a>
           </td>
         </tr>
       </table>`
    : "";

  const codeBlock = callout
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="margin:24px 0;">
         <tr>
           <td align="center" bgcolor="${BRAND.wash}" style="border-radius:8px;padding:22px 16px;border:1px solid ${BRAND.rule};">
             <div style="font-family:'SFMono-Regular',Consolas,'Liberation Mono',Menlo,monospace;font-size:34px;font-weight:700;letter-spacing:10px;color:${BRAND.ink};">${escapeHtml(callout)}</div>
           </td>
         </tr>
       </table>`
    : "";

  const fallback = cta
    ? `<p style="margin:18px 0 0;font-family:${FONT};font-size:12px;line-height:1.6;color:${BRAND.muted};">
         Button not working? Paste this into your browser:<br>
         <a href="${cta.url}" style="color:${BRAND.crimson};word-break:break-all;">${cta.url}</a>
       </p>`
    : "";

  const small = footnote
    ? `<p style="margin:0;font-family:${FONT};font-size:12px;line-height:1.6;color:${BRAND.muted};">${footnote}</p>`
    : "";

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="x-apple-disable-message-reformatting">
<meta name="color-scheme" content="light">
<meta name="supported-color-schemes" content="light">
<title>${escapeHtml(heading)}</title>
</head>
<body style="margin:0;padding:0;background-color:${BRAND.wash};">

<!-- Preheader: the grey line the inbox shows after the subject. Hidden in the
     body itself, then padded so no stray body copy gets pulled in after it. -->
<div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all;">
  ${escapeHtml(preheader)}&#8199;&#65279;&#847;&#8199;&#65279;&#847;&#8199;&#65279;&#847;&#8199;&#65279;&#847;&#8199;&#65279;&#847;&#8199;&#65279;&#847;&#8199;&#65279;&#847;&#8199;&#65279;&#847;
</div>

<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="background-color:${BRAND.wash};">
  <tr>
    <td align="center" style="padding:32px 12px;">

      <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="600" style="width:600px;max-width:600px;background-color:${BRAND.paper};border-radius:10px;overflow:hidden;border:1px solid ${BRAND.rule};">

        <!-- Wordmark band. The real logo, attached inline. The alt text is the
             brand name so a client that blocks images still shows "MOVIEO"
             rather than an empty box. Width and height are set as attributes,
             not just CSS, because Outlook ignores the CSS. -->
        <tr>
          <td align="center" bgcolor="${BRAND.ink}" style="background-color:${BRAND.ink};padding:26px 24px;">
            <img src="cid:${LOGO_CID}" alt="MOVIEO" width="180" height="31"
                 style="display:block;width:180px;height:31px;border:0;outline:none;text-decoration:none;">
            <div style="margin-top:10px;font-family:${FONT};font-size:10px;letter-spacing:3px;text-transform:uppercase;color:#8A8F99;">
              Movies &amp; Cinema Tickets
            </div>
          </td>
        </tr>

        <tr>
          <td style="padding:34px 40px 30px;">
            <h1 style="margin:0 0 18px;font-family:${FONT};font-size:22px;line-height:1.3;font-weight:700;color:${BRAND.ink};">${escapeHtml(heading)}</h1>
            ${paragraphs}
            ${codeBlock}
            ${button}
            ${fallback}
          </td>
        </tr>

        <tr>
          <td style="padding:0 40px;">
            <div style="height:1px;background-color:${BRAND.rule};line-height:1px;font-size:0;">&nbsp;</div>
          </td>
        </tr>

        <tr>
          <td style="padding:22px 40px 30px;">
            ${small}
            <p style="margin:14px 0 0;font-family:${FONT};font-size:12px;line-height:1.6;color:${BRAND.muted};">
              Sent by MOVIEO &middot; this is an automated message, so replies are not monitored.
            </p>
          </td>
        </tr>

      </table>

      <p style="margin:18px 0 0;font-family:${FONT};font-size:11px;color:${BRAND.muted};">
        &copy; ${String(new Date().getFullYear())} MOVIEO
      </p>

    </td>
  </tr>
</table>

</body>
</html>`;
}

// ------------------------------------------------------------------ messages

export function verifyEmail(params: { url: string }): RenderedEmail {
  return {
    subject: "Confirm your email address",
    html: shell({
      preheader: "One tap and your MOVIEO account is ready.",
      heading: "Confirm your email address",
      body: [
        "Welcome to MOVIEO. Confirm this address and your account is ready — you'll be able to book seats, keep a watchlist, and find every ticket in one place.",
      ],
      cta: { label: "Confirm my email", url: params.url },
      footnote:
        "This link is good for 24 hours and can be used once. If you didn't create a MOVIEO account, you can ignore this message.",
    }),
    text: [
      "Confirm your email address",
      "",
      "Welcome to MOVIEO. Confirm this address and your account is ready.",
      "",
      params.url,
      "",
      "This link is good for 24 hours and can be used once.",
      "If you didn't create a MOVIEO account, you can ignore this message.",
    ].join("\n"),
  };
}

export function loginCode(params: { code: string }): RenderedEmail {
  return {
    // The code in the subject line saves opening the mail on a phone.
    subject: `${params.code} is your MOVIEO sign-in code`,
    html: shell({
      preheader: `${params.code} — expires in 5 minutes.`,
      heading: "Your sign-in code",
      body: ["Enter this code to finish signing in. It expires in five minutes."],
      callout: params.code,
      footnote:
        "Never share this code. MOVIEO will not ask you for it by phone, chat or email. If you didn't try to sign in, someone may have mistyped their address — no action is needed.",
    }),
    text: [
      "Your MOVIEO sign-in code",
      "",
      params.code,
      "",
      "It expires in five minutes.",
      "Never share this code. MOVIEO will not ask you for it.",
    ].join("\n"),
  };
}

export function passwordReset(params: { url: string }): RenderedEmail {
  return {
    subject: "Reset your MOVIEO password",
    html: shell({
      preheader: "Set a new password — the link expires in an hour.",
      heading: "Reset your password",
      body: [
        "Somebody asked to reset the password on this MOVIEO account. Use the button below to choose a new one.",
        "Setting a new password signs you out on every device, which is exactly what you want if this wasn't you.",
      ],
      cta: { label: "Set a new password", url: params.url },
      footnote:
        "This link expires in one hour and can be used once. If you didn't ask for it, no action is needed — your password stays as it is.",
    }),
    text: [
      "Reset your MOVIEO password",
      "",
      "Somebody asked to reset the password on this account. Open the link below to choose a new one:",
      "",
      params.url,
      "",
      "Setting a new password signs you out on every device.",
      "This link expires in one hour and can be used once.",
      "If you didn't ask for it, no action is needed.",
    ].join("\n"),
  };
}

export function duplicateSignup(): RenderedEmail {
  const signIn = `${env.APP_URL}/login`;
  return {
    subject: "Someone tried to sign up with your email",
    html: shell({
      preheader: "You already have a MOVIEO account.",
      heading: "You already have an account",
      body: [
        "Someone just tried to create a MOVIEO account with this email address. Because it is already registered, we did not create a second one.",
        "If that was you, sign in instead — or reset your password if you cannot remember it.",
      ],
      cta: { label: "Go to sign in", url: signIn },
      footnote:
        "If this wasn't you, there is nothing to do. Your account was not changed and nobody was given access to it.",
    }),
    text: [
      "You already have a MOVIEO account",
      "",
      "Someone just tried to create an account with this email address. Because it is already registered, we did not create a second one.",
      "",
      `Sign in: ${signIn}`,
      "",
      "If this wasn't you, there is nothing to do. Your account was not changed.",
    ].join("\n"),
  };
}
