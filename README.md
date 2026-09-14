# movieo-api

Backend for **MOVIEO** — movie discovery and cinema ticket booking. Pairs with
the [`movieo-usersite`](../movieo-usersite) React front end, which currently
runs entirely on generated mock data.

Currently: the scaffold (configuration, middleware, error handling, logging,
health probes, OpenAPI docs) and a **working auth module** — password and
passwordless sign-in, rotating refresh tokens with reuse detection, password
reset, and a sessions/devices list. Catalog and booking come next.

```bash
cp .env.example .env
npm install
npm run db:up      # Postgres + Redis in Docker
npm run dev        # http://localhost:4000
```

---

## Stack

|                |                                                        |
| -------------- | ------------------------------------------------------ |
| Runtime        | Node.js 22+, TypeScript (strict), CommonJS             |
| Framework      | Express 5                                              |
| ORM            | TypeORM 1 — DataSource + repositories, migrations only |
| Database       | PostgreSQL 17                                          |
| Cache / queues | Redis 7 (ioredis)                                      |
| Validation     | Zod 4                                                  |
| Logging        | pino + pino-http, with request correlation ids         |
| Tests          | Vitest + Supertest, against a real Postgres            |
| Tooling        | ESLint (type-checked) + Prettier                       |

## Scripts

| Script                       | What it does                          |
| ---------------------------- | ------------------------------------- |
| `npm run dev`                | Watch mode on `src/server.ts` via tsx |
| `npm run build`              | Type-check and emit to `dist/`        |
| `npm start`                  | Run the built server                  |
| `npm run typecheck`          | `tsc --noEmit`                        |
| `npm run lint` / `lint:fix`  | ESLint                                |
| `npm run format`             | Prettier                              |
| `npm test` / `test:watch`    | Vitest                                |
| `npm run test:setup`         | Recreate and migrate `movieo_test`    |
| `npm run db:up` / `db:down`  | Start / stop Postgres + Redis         |
| `npm run db:reset`           | Drop volumes and start fresh          |
| `npm run migration:generate` | Diff entities against the DB          |
| `npm run migration:run`      | Apply pending migrations              |
| `npm run migration:revert`   | Roll the last migration back          |

## Layout

```
src/
  config/
    env.ts            Zod-validated environment; the process exits on a bad config
    data-source.ts    TypeORM DataSource (synchronize is always false)
    redis.ts          ioredis client, lazily connected
  lib/
    errors.ts         AppError hierarchy — the only errors raised on purpose
    logger.ts         pino instance, pretty locally, JSON in production
  middleware/
    request-id.ts     Correlation id, echoed as x-request-id
    validate.ts       Zod request parsing
    error-handler.ts  The single place a failure response is shaped
    rate-limit.ts     Per-IP budgets
  modules/
    health/           Liveness and readiness
  routes/index.ts     The /api/v1 surface; feature routers mount here
  db/migrations/      Committed, versioned schema changes
  modules/users/      User entity
  modules/auth/       Session, refresh-token, verification and login-attempt entities
  app.ts              Express wiring, no port binding (so tests can drive it)
  server.ts           Bootstrap, dependency connect with retry, graceful shutdown
tests/
```

Each feature module will follow the same shape:

```
modules/bookings/
  booking.entity.ts  booking.repository.ts  booking.service.ts
  booking.controller.ts  booking.routes.ts  booking.schema.ts
```

## Endpoints

| Method | Path                        | Purpose                                            |
| ------ | --------------------------- | -------------------------------------------------- |
| GET    | `/health`                   | Bare liveness, for platform probes                 |
| GET    | `/api/v1`                   | Surface description                                |
| GET    | `/api/v1/health`            | Liveness — checks nothing external                 |
| GET    | `/api/v1/health/ready`      | Readiness — 200 only if Postgres and Redis respond |
| GET    | `/api/v1/docs`              | Swagger UI                                         |
| GET    | `/api/v1/docs/openapi.json` | The raw OpenAPI 3.1 document                       |

### Auth

| Method | Path                          | Purpose                                 |
| ------ | ----------------------------- | --------------------------------------- |
| POST   | `/auth/register`              | Create an account with a password       |
| POST   | `/auth/verify-email`          | Confirm an address                      |
| POST   | `/auth/login`                 | Sign in with email and password         |
| POST   | `/auth/code/request`          | Email a six-digit code (also signs up)  |
| POST   | `/auth/code/verify`           | Exchange the code for a session         |
| POST   | `/auth/refresh`               | Rotate the refresh token                |
| POST   | `/auth/logout`                | End this session                        |
| POST   | `/auth/logout-all`            | End every session everywhere 🔒         |
| POST   | `/auth/forgot-password`       | Email a reset link                      |
| POST   | `/auth/reset-password`        | Set a new password, ending all sessions |
| GET    | `/auth/sessions`              | List active devices 🔒                  |
| DELETE | `/auth/sessions/:sessionId`   | Sign out one device 🔒                  |
| GET    | `/auth/oauth/google`          | Begin Google sign-in                    |
| GET    | `/auth/oauth/google/callback` | Complete Google sign-in                 |

🔒 needs `Authorization: Bearer <accessToken>`.

Liveness and readiness are deliberately separate: a database outage should take
the instance out of the load balancer, not restart the container in a loop.

## API documentation

Swagger UI is served at **<http://localhost:4000/api/v1/docs>**, and the raw
document at `/api/v1/docs/openapi.json`. Set `DOCS_ENABLED=false` to withhold
both.

The spec is **generated from the same Zod schemas the routes validate with**, so
it cannot drift from what the API actually accepts. Zod 4 converts natively
(`z.toJSONSchema`), so there is no separate schema-definition library.

A route documents itself where it is mounted:

```ts
registerRoute({
  method: "get",
  path: "/movies/:movieId", // becomes {movieId} in the spec
  tags: ["Movies"],
  summary: "Fetch one movie",
  request: { params: movieParamsSchema },
  responses: withCommonErrors({
    200: { description: "The movie", schema: movieSchema },
    404: errorResponse("No movie with that id"),
  }),
});
moviesRouter.get("/:movieId", getMovie);
```

- `registerSchema("Movie", schema)` names a schema so the spec emits a `$ref`
  instead of inlining it on every operation that returns one.
- `withCommonErrors()` merges the 429 and 500 responses every route can produce.
- `secured: true` marks a route as requiring the bearer token, once auth lands.

`npm run openapi:export` writes `openapi.json` to the repo root. Because the
front end is a separate repo with no shared types, that file is the contract
between them — regenerate it when routes change and generate the client from it.

Swagger UI needs inline scripts and styles, which the global helmet policy
blocks. The docs router applies its own relaxed CSP rather than weakening the
policy for the whole API.

## The schema so far

Built from the [auth module design](https://claude.ai/code/artifact/14785b33-3e67-40fd-a160-8e7ac6c46d43)
(revision 3). Six tables so far:

| Table                    | Holds                                                       |
| ------------------------ | ----------------------------------------------------------- |
| `users`                  | Email-only identity, argon2id hash, status, `token_version` |
| `refresh_token_families` | One row per session — device, and **all** revocation state  |
| `refresh_tokens`         | The rotation chain; each row points at the one it replaced  |
| `verification_tokens`    | Every single-use secret sent to an inbox                    |
| `login_attempts`         | The durable audit trail behind "why am I locked out?"       |
| `user_identities`        | One federated login per row; unique on `(provider, sub)`    |

Three decisions the schema enforces rather than trusting services to remember:

**Revocation lives on the family, never on a token.** Ending a session is one
UPDATE on one row whatever the reason, and "a revoked token inside a live
family" becomes unrepresentable instead of merely discouraged.

**`verification_tokens.user_id` is nullable, with `email` beside it.** A login
code doubles as signup, so it is issued to an _address_, not to a row that
exists yet. Without this the passwordless flow would have to create the account
before anyone proved they could read the inbox — letting a stranger mint `users`
rows by typing addresses into a form.

**No unique index on `verification_tokens.token_hash`.** A 6-digit code has only
10^6 values: uniqueness there collides between users holding the same digits,
and a lookup by hash alone lets an attacker guessing at random hit _whichever_
user holds that code. Codes are stored as
`HMAC(server_key, email || purpose || code)` and always looked up scoped to the
address.

Constraints are named explicitly (`uq_users_email`,
`uq_refresh_tokens_previous`, …) rather than left to TypeORM's generated hashes,
because mapping a Postgres `23505` to a meaningful API error means matching on
the constraint name.

## How auth behaves

**Tokens.** A 15-minute access JWT in the response body, and a refresh secret as
an httpOnly cookie scoped to `/api/v1/auth` so it is not attached to the hundreds
of ordinary API calls that have no use for it. Claims are `sub`, `sid` (the
session), `tv`, `roles`, `jti`.

**Rotation and reuse.** Every refresh spends its token and issues a successor in
the same family. Presenting a token that was already spent means two parties hold
the same secret — the server cannot tell thief from victim, so it revokes the
whole family, including the honest user's live token. That is the point of
rotation, not a side effect.

**`token_version`.** Suspension, password change and logout-everywhere bump it,
so access tokens already handed out stop working on their _next request_ rather
than whenever their TTL runs out. It costs one Redis read per authenticated
request, with Postgres as the fallback and the source of truth.

**Endpoints that refuse to leak who has an account.** `register`,
`code/request` and `forgot-password` answer identically whether or not the
address exists — 202, same body. Registering an address that is already taken
emails the existing owner instead of reporting a conflict. Login returns one
message for every failure mode, and an unknown address still pays for an argon2
verify against a dummy hash, so response time alone cannot enumerate the
customer list.

**Login codes are always verified against a stated address.** The lookup is keyed
on `(email, purpose)`, never on the hash. Guessing six digits against a global
index would let an attacker hit whichever user happens to hold that code, and
per-email and per-IP limits would never see it.

**Lockout** is five failures in fifteen minutes, counted in Redis by email _and_
by IP, with `login_attempts` as the durable record. A password reset clears it.

**Every 429 says when to retry**, from both throttles — the per-IP rate limiter
and the per-account lockout. The message names a real wait ("Try again in 45
seconds", "Try again in 15 minutes"), `details.retryAfterSeconds` carries the
number for anything reading it programmatically, and the standard `Retry-After`
header is set and exposed through CORS. A bare "Too many requests" leaves
someone staring at a form with no idea whether to wait seconds or come back
tomorrow.

### Email

Delivery is behind one switch:

```
MAIL_ENABLED=false   # log the message, never send it  (default)
MAIL_ENABLED=true    # send it over SMTP
```

`false` is the default on purpose. On a laptop the addresses in your database
are typos and throwaways, so a real send is a real email to a real stranger.
Turning delivery on is a deliberate act, and the boot report tells you which
transport is live either way.

Switching it on requires `SMTP_HOST`; the process refuses to start without it
rather than failing at the first password reset. `SMTP_PORT` defaults to 587
(STARTTLS) — set `SMTP_SECURE=true` only for implicit TLS on 465. With Gmail,
`SMTP_PASS` must be an App Password, not the account password.

**Testing delivery without mailing anyone.** `npm run db:up` also starts
[Mailpit](http://localhost:8025), a local SMTP sink that catches everything and
shows the HTML part, the text part and the headers:

```
MAIL_ENABLED=true SMTP_HOST=localhost SMTP_PORT=1025 npm run dev
```

The transport is verified once at startup, so an unreachable SMTP server is a
boot warning rather than a surprise later.

**The messages** live in [`src/lib/email-templates.ts`](src/lib/email-templates.ts)
— confirm your email, sign-in code, password reset, and the notice sent when
someone tries to register an address that already exists. Each renders an HTML
part and a plain-text part; the text part is not a fallback afterthought, since
some clients render nothing else and HTML-only mail scores worse with spam
filters.

Email HTML is not web HTML: Outlook renders through Word and Gmail strips
`<style>` blocks, so the templates use tables for layout, inline every style,
and use literal hex colours rather than the app's oklch tokens.

The logo is attached inline (CID) rather than linked from a URL: there is
nowhere public to host it, remote images are blocked by default in most clients,
and base64 data URIs are stripped outright by Gmail and Outlook. Its `alt` text
is the brand name, so a client that blocks images still shows "MOVIEO" rather
than an empty box. `assets/movieo-logo.png` is 360px wide — twice the 180px it
renders at — and is copied into the Docker image explicitly, since tsc does not
copy assets into `dist`.

Mailpit's compatibility checker
scores the result at ~90% supported across 186 client tests, with the remainder
degrading gracefully (square corners in Outlook, not broken layout).

Bodies are never logged on the SMTP path — a login code in the log is a login
code in whatever ships the logs.

### Google sign-in

Set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and `GOOGLE_REDIRECT_URI` to turn
it on. Without them the routes stay mounted and answer 503, so a fresh clone runs
with no Google credentials at all.

`GET /auth/oauth/google` redirects to Google's consent screen carrying a
single-use `state` (held in Redis, deleted on use) and a PKCE challenge. Without
state, an attacker can feed the callback their own authorization code and land
the victim inside the attacker's account.

**The callback hands the session over as a cookie and redirects — it never puts
tokens in the URL.** Query strings leak through the `Referer` header, browser
history, and every proxy and access log in between. The front end receives
`/auth/callback?status=…` and calls `POST /auth/refresh` to pick up an access
token.

| `status`        | Meaning                                                                |
| --------------- | ---------------------------------------------------------------------- |
| `ok`            | Signed in; the refresh cookie is set                                   |
| `cancelled`     | The user declined at Google's consent screen                           |
| `link_required` | Matched a local account that cannot be safely linked                   |
| `error`         | `reason` is `invalid_state`, `missing_parameters` or `exchange_failed` |

**The linking rules are the part that matters.** Accounts are matched on the
provider's `sub`, never on the email — people change their Gmail address and the
subject is what stays stable. When the subject is unknown but the address already
belongs to a local account, the two are joined **only if the provider says the
address is verified and the local account has verified it too**. Otherwise the
answer is `link_required` and the user must prove ownership first.

That rule closes a cheap attack: register at MOVIEO with `victim@gmail.com`,
never verify it, then wait for the real owner to arrive via Google. Link on a
matching address alone and one of them walks into the other's account. An
unverified address is a claim, not a fact.

### Email is a console transport

Verification links and login codes are written to the log, not sent. Email-only
auth makes deliverability a hard dependency with no SMS fallback, so
[`src/lib/mailer.ts`](src/lib/mailer.ts) must get a real provider (Resend, SES)
behind its `Mailer` interface before anyone but you uses this.

## Logging

**Boot.** Startup prints one report: versions, where Postgres and Redis actually
are, how many entities and migrations are loaded, route and token settings, and
how long each connection took. Anything that is not an error but that someone
should know about — pending migrations, the console mailer, Google not
configured, docs exposed in production, a `SameSite=lax` cookie with a
cross-site CORS origin — is listed underneath as a preflight warning.

Locally that is a readable block. Everywhere else it is a single structured
record (`msg: "movieo-api started"`) with a `startup` object and a `warnings`
array, which is what a log shipper indexes on. Connection strings are printed
host-and-database only; passwords never reach the log.

**Requests.** One line locally — `POST /api/v1/auth/login 401 30ms`. Production
keeps the full `req`/`res` objects, with `authorization`, `cookie` and
`set-cookie` redacted. Health and docs requests are not logged at all.

**Errors.** The split is expected versus unexpected, not 4xx versus 5xx. An
`AppError` of any status is a deliberate answer and logs one line with its code
and request id; anything else is a bug and logs the full stack. A 503 saying
"Google sign-in is not configured" does not need a stack trace through the
router internals.

## Conventions worth knowing

**Errors.** Throw an `AppError` subclass (`NotFoundError`, `ConflictError`, …).
Every failure response has the same shape, and unexpected throws never leak
internals in production:

```json
{
  "error": {
    "code": "CONFLICT",
    "message": "Seats already held",
    "details": { "seats": ["A10"] },
    "requestId": "6f1c…"
  }
}
```

**Async handlers need no wrapper.** Express 5 forwards rejected promises to the
error handler on its own — no `asyncHandler` in sight.

**Validated input.** `req.query` and `req.params` are read-only getters in
Express 5, so `validate()` writes parsed values to `req.validated`. Read them
with `validatedQuery<T>(req)` / `validatedParams<T>(req)`. The body is also
written back to `req.body`.

**Declare column types explicitly** on entities — `@Column({ type: "varchar" })`,
not a bare `@Column()`. The dev runner (tsx/esbuild) does not emit decorator
metadata, so TypeORM cannot infer a column type from the TS type. Being explicit
keeps `npm run dev` and `npm run build` behaving identically.

**Generated migrations need one edit.** TypeORM's CLI emits
`import { MigrationInterface, QueryRunner } from "typeorm"` — a value import of
two type-only exports, which fails under the ESM loader Vitest uses. Change it
to `import type { … }` after generating.

**Tests run against a real Postgres**, not mocks — a constraint test against a
mock proves nothing. `npm run test:setup` recreates `movieo_test` and migrates
it; the suite truncates between cases. Testcontainers is the plan for CI, where
there is no compose stack already running.

**`synchronize` stays false.** In every environment, forever. Schema changes go
through committed migrations so they are reviewable and reversible.

**Entities are registered explicitly** in `data-source.ts`, not by glob — an
import that fails to resolve becomes a compile error instead of a table that
silently never gets created.

## Environment

See [`.env.example`](.env.example). The Docker ports are offset (Postgres
`5435`, Redis `6380`) so they do not collide with anything already running
locally.

## What's next

1. A real email provider behind the `Mailer` interface
2. Remaining P2 auth — `roles`, `permissions`, `role_permissions`,
   `user_roles`, and venue scope in the `roles` claim
3. Catalog entities — movies, cinemas, screens, seats, showtimes
4. Seeds ported from the front end's `src/data/` generators
5. Seat holds: a `seat_holds` table with a partial unique index on
   `(showtime_id, seat_id) WHERE released_at IS NULL`, so Postgres itself
   rejects the loser of a race with a `23505` mapped to `409 SEAT_UNAVAILABLE`
6. Bookings, Razorpay payments with webhook idempotency
7. BullMQ workers — expire abandoned holds, email tickets, release reminders
8. A typed client generated from `openapi.json` into the front end
