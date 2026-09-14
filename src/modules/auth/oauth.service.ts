import { createHash, randomBytes } from "node:crypto";

import { AppDataSource } from "../../config/data-source.js";
import { redis } from "../../config/redis.js";
import { UnauthorizedError } from "../../lib/errors.js";
import { User } from "../users/user.entity.js";
import type { RequestContext } from "./auth.service.js";
import { completeFederatedLogin } from "./auth.service.js";
import type { FederatedProfile } from "./google.provider.js";
import type { IssuedSession } from "./token.service.js";
import { UserIdentity, type IdentityProvider } from "./user-identity.entity.js";

const STATE_PREFIX = "auth:oauth:state:";
const STATE_TTL_SECONDS = 600;

export interface PendingFlow {
  state: string;
  codeVerifier: string;
  codeChallenge: string;
}

/**
 * The `state` value is single-use and server-side: without it, an attacker can
 * feed the callback their own authorization code and land the victim in the
 * attacker's account. The PKCE verifier rides along so an intercepted code
 * cannot be redeemed by anyone else.
 */
export async function startFlow(): Promise<PendingFlow> {
  const state = randomBytes(32).toString("base64url");
  const codeVerifier = randomBytes(32).toString("base64url");
  const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");

  await redis.set(`${STATE_PREFIX}${state}`, codeVerifier, "EX", STATE_TTL_SECONDS);

  return { state, codeVerifier, codeChallenge };
}

/** Consumes the state, returning its verifier. A replay finds nothing. */
export async function consumeState(state: string): Promise<string | null> {
  const key = `${STATE_PREFIX}${state}`;
  const verifier = await redis.get(key);
  if (verifier === null) return null;
  await redis.del(key);
  return verifier;
}

export type LinkOutcome =
  | { kind: "session"; session: IssuedSession }
  /**
   * The provider asserts an address that already belongs to a local account,
   * but one side has not verified it. Linking here would be account takeover.
   */
  | { kind: "link_requires_proof"; email: string };

/**
 * Resolves a verified provider profile to a session, following the linking
 * rules in the design doc.
 *
 *   1. Known (provider, subject) -> sign in. The ordinary path.
 *   2. Unknown subject, unknown email -> create the user and the identity.
 *   3. Unknown subject, known email -> link ONLY when the provider says the
 *      address is verified AND the local account has verified it too.
 *   4. Otherwise refuse, and make the user prove ownership first.
 *
 * Rule 3 is the whole point. The attack is cheap: register at MOVIEO with
 * victim@gmail.com, never verify it, then wait for the real owner to use Google
 * sign-in. Link on a matching email alone and the real owner walks into the
 * attacker's account — or the attacker into theirs, depending who arrived first.
 * An unverified address is a claim, not a fact.
 */
export async function resolveFederatedLogin(
  provider: IdentityProvider,
  profile: FederatedProfile,
  context: RequestContext,
): Promise<LinkOutcome> {
  const email = profile.email.toLowerCase();

  const resolution = await AppDataSource.transaction<{ userId: string } | { blocked: true }>(
    async (manager) => {
      const identities = manager.getRepository(UserIdentity);
      const users = manager.getRepository(User);

      // 1. Matched on the subject, never on the email — people change their Gmail
      //    address and `sub` is what stays stable.
      const existing = await identities.findOne({
        where: { provider, providerUserId: profile.subject },
      });

      if (existing) {
        await identities.update(
          { id: existing.id },
          {
            lastUsedAt: new Date(),
            providerEmail: email,
            emailVerified: profile.emailVerified,
          },
        );
        return { userId: existing.userId };
      }

      const local = await users.findOne({
        where: { email },
        select: { id: true, status: true, emailVerifiedAt: true },
      });

      // 2. Nobody holds this address: the provider vouching for it is enough to
      //    create an account with no password at all.
      if (!local) {
        const created = await users.save(
          users.create({
            email,
            fullName: profile.fullName,
            emailVerifiedAt: profile.emailVerified ? new Date() : null,
          }),
        );
        await identities.insert({
          userId: created.id,
          provider,
          providerUserId: profile.subject,
          providerEmail: email,
          emailVerified: profile.emailVerified,
        });
        return { userId: created.id };
      }

      if (local.status !== "active") return { blocked: true };

      // 3 and 4. Both sides must have verified the address before these accounts
      //    are joined.
      if (!profile.emailVerified || !local.emailVerifiedAt) return { blocked: true };

      await identities.insert({
        userId: local.id,
        provider,
        providerUserId: profile.subject,
        providerEmail: email,
        emailVerified: profile.emailVerified,
      });
      return { userId: local.id };
    },
  );

  if ("blocked" in resolution) return { kind: "link_requires_proof", email };

  return {
    kind: "session",
    session: await completeFederatedLogin(resolution.userId, email, context),
  };
}

export function assertState(state: unknown): asserts state is string {
  if (typeof state !== "string" || state.length === 0) {
    throw new UnauthorizedError("Missing or malformed OAuth state");
  }
}
