import { OAuth2Client } from "google-auth-library";

import { env } from "../../config/env.js";
import { ServiceUnavailableError, UnauthorizedError } from "../../lib/errors.js";

/** What the API needs from a provider, and nothing more. */
export interface FederatedProfile {
  /** The `sub` claim — stable across email changes, which is why we match on it. */
  subject: string;
  email: string;
  /** The provider's claim about the address. Treated as a claim, never as fact. */
  emailVerified: boolean;
  fullName: string | null;
}

export interface GoogleProvider {
  isConfigured(): boolean;
  authorizationUrl(params: { state: string; codeChallenge: string }): string;
  exchange(params: { code: string; codeVerifier: string }): Promise<FederatedProfile>;
}

function client(): OAuth2Client {
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET || !env.GOOGLE_REDIRECT_URI) {
    throw new ServiceUnavailableError("Google sign-in is not configured on this server");
  }
  return new OAuth2Client({
    clientId: env.GOOGLE_CLIENT_ID,
    clientSecret: env.GOOGLE_CLIENT_SECRET,
    redirectUri: env.GOOGLE_REDIRECT_URI,
  });
}

class RealGoogleProvider implements GoogleProvider {
  isConfigured(): boolean {
    return Boolean(
      env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && env.GOOGLE_REDIRECT_URI,
    );
  }

  authorizationUrl({
    state,
    codeChallenge,
  }: {
    state: string;
    codeChallenge: string;
  }): string {
    return client().generateAuthUrl({
      scope: ["openid", "email", "profile"],
      state,
      code_challenge_method: "S256" as never,
      code_challenge: codeChallenge,
      // No refresh token wanted: we need the subject once, not ongoing access to
      // the user's Google account.
      access_type: "online",
      prompt: "select_account",
    });
  }

  async exchange({
    code,
    codeVerifier,
  }: {
    code: string;
    codeVerifier: string;
  }): Promise<FederatedProfile> {
    const oauth = client();

    const { tokens } = await oauth.getToken({ code, codeVerifier });
    if (!tokens.id_token)
      throw new UnauthorizedError("Google did not return an identity token");

    // Verifies the signature against Google's keys and checks aud/iss/exp.
    // Skipping this and trusting the payload would let anyone forge a sign-in.
    const ticket = await oauth.verifyIdToken({
      idToken: tokens.id_token,
      audience: env.GOOGLE_CLIENT_ID,
    });
    const payload = ticket.getPayload();

    if (!payload?.sub || !payload.email) {
      throw new UnauthorizedError("Google did not return an email address");
    }

    return {
      subject: payload.sub,
      email: payload.email,
      emailVerified: payload.email_verified === true,
      fullName: payload.name ?? null,
    };
  }
}

let provider: GoogleProvider = new RealGoogleProvider();

export const getGoogleProvider = (): GoogleProvider => provider;

/** Test seam — the linking rules are the part worth testing, not Google's OAuth. */
export const setGoogleProvider = (next: GoogleProvider): void => {
  provider = next;
};
