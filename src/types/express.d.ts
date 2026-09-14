import type { AccessClaims } from "../modules/auth/token.service.js";

declare global {
  namespace Express {
    interface Request {
      /**
       * Output of the `validate` middleware. `req.query` and `req.params` are
       * read-only getters in Express 5, so parsed values land here instead of
       * overwriting them.
       *
       * Note: `req.id` (the correlation id set by the requestId middleware) is
       * already declared on IncomingMessage by pino-http, so it is not
       * redeclared here.
       */
      validated: {
        body?: unknown;
        query?: unknown;
        params?: unknown;
      };

      /** Claims from a verified access token. Set by requireAuth; absent elsewhere. */
      auth?: AccessClaims;
    }
  }
}

export {};
