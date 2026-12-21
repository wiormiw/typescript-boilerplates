# Modular backend: one core, two runtimes

A multi-tenant SaaS backend that runs on **Node 26** and **Bun 1.5**. Only `apps/*` know which: each registers its runtime parts
(driver, hashing, WebSocket, listening) into the shared [InferDI](https://inferdi.com) container, and a missing or
mistyped part is a compile error.

```
apps/node, apps/bun        what a runtime supplies: database, Redis, hashing, listening
        |
packages/server            composition root (an InferDI container), lifecycle, worker
        |
packages/http        Hono, auth, middleware, route table, SSE, WebSocket
packages/postgres    Drizzle, row-level security, outbox, inbox, job queue
packages/redis       rate limit, two-level cache, realtime fan-out
packages/messaging   RabbitMQ, Kafka or in-process
packages/system      crypto, TOTP, signatures, SSRF guard, disk blobs
        |
packages/core              domain, use cases, ports
packages/lib               Result, lifecycle, retry, breaker, singleflight, telemetry
```

`tests/architecture.test.ts` fails when an import points the wrong way.

## Run

```
pnpm install && cp .env.example .env
pnpm db:up && pnpm db:migrate
pnpm dev:node        # or dev:bun
pnpm check           # typecheck, lint, tests (stop dev servers first: they share the queues)
pnpm obs:up          # Grafana on http://127.0.0.1:4730
pnpm kafka:up        # optional: Kafka on 127.0.0.1:4792; set KAFKA_BROKERS instead of AMQP_URL
```

<!-- <feature:node> -->

In containers, as production runs it: `pnpm app:up` builds `apps/node/Dockerfile`, migrates, then starts the
API (http://127.0.0.1:4700) and the worker as separate containers (`ROLE=api`, `ROLE=worker`). More workers:
add `--scale worker=3`. Stop dev servers first: they use the same port and queues.
<!-- </feature> -->

API description: `GET /openapi.json`, browsable at `GET /docs`. The sign-in endpoints (better-auth) are at `GET /auth/reference`. All three are served only with `API_DOCS=true`.

**Lost in the files? Start at [docs/map.md](docs/map.md).** Signing in, 2FA, one-time codes, Google, and OAuth2 vs OIDC in plain words: [docs/auth.md](docs/auth.md). How several instances behave (cache, realtime, broker): [docs/several-pods.md](docs/several-pods.md).

<!-- <feature:todos> -->

How a request travels, with real traces: [docs/follow-a-request.md](docs/follow-a-request.md).
<!-- </feature> -->

## Where each concept lives

| Concept                                                                | Place                                                                                                          |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Aggregate, value object, domain event                                  | `core/src/todos/domain`, `core/src/billing/money.ts`                                                           |
| Domain event vs integration event                                      | `toIntegrationEvent` in `core/src/todos/application/commands.ts`: one is internal, one is a versioned contract |
| CQRS                                                                   | `todos/application/{commands,queries}.ts`, separate write and read ports                                       |
| Behaviour pipeline without a mediator library                          | `core/src/kernel/use-case.ts`                                                                                  |
| Middleware order                                                       | `http/src/app.ts`                                                                                              |
| Multitenancy                                                           | row-level security in `postgres/migrations/001_platform.sql`, `inTenant`                                       |
| Authentication, 2FA, one-time codes, Google                            | `packages/auth` (better-auth), `core/src/identity` (tenants, roles); see `docs/auth.md`                        |
| Authorization                                                          | `core/src/kernel/permissions.ts`, `authorized`                                                                 |
| Outbox, inbox, jobs                                                    | `postgres/src/{database,queue}.ts`, `server/src/worker.ts`                                                     |
| Message broker: RabbitMQ, Kafka or in-process; retry, then dead letter | `messaging/src`; chosen by `AMQP_URL` or `KAFKA_BROKERS`, contract in `messaging/test/broker.test.ts`          |
| Idempotency                                                            | `idempotent` in `http/src/middleware/idempotent.ts`                                                            |
| Caching and request coalescing                                         | `redis/src` (`hybridCache`), `todos/application/caching.ts`                                                    |
| Feature flags                                                          | `core/src/flags`                                                                                               |
| Audit (the EF interceptor's job)                                       | database triggers                                                                                              |
| Webhooks, both directions                                              | `core/src/webhooks`, `system/src/webhook-sender.ts`, `/hooks/payments`                                         |
| Files                                                                  | `core/src/files`                                                                                               |
| SSE, WebSocket                                                         | `/stream/notifications`, `/ws` (send the token as the first message)                                           |
| Localization                                                           | messages in `locales/<language>.json`, looked up by `http/src/i18n.ts` (add a language by adding a file)       |
| Resilience                                                             | `lib` retry and circuit breaker, deadlines, fail-open cache and limiter                                        |
| Telemetry                                                              | `lib/src/{telemetry,tracing,runtime-metrics}.ts`                                                               |
| CORS, HSTS, body limits                                                | `http/src/app.ts`                                                                                              |

## CLI

```
pnpm cli new ../my-app                                   # asks which features and runtime
pnpm cli new ../my-app --features todos,billing --runtime bun
pnpm cli add product --fields name:text,price:int,active:bool,due:date
pnpm cli enable webhooks                                 # in a generated project: turn on what you left out
```

**`new`** copies this project without what you did not pick. Optional: `todos` (the sample), `notifications`,
`webhooks`, `files`, `billing`. Sign-in (better-auth), tenancy, mail, outbox, flags, audit and telemetry are always in.
It never changes the source, and the copy gets its own compose project name. In a terminal it asks;
with `--features` and `--runtime` it does not. It also writes `.starter.json`, which remembers where it came from.

**`enable`** adds a feature or runtime you left out, later. It generates the template twice (with what the project
has, and with the new feature) and merges each file against yours, so your edits stay: a file you never touched
is replaced, one the feature does not change is left alone, and one you both changed is merged line by line, with
`<<<<<<<` markers where it cannot decide (the command then exits non-zero). It needs the template checkout (the path
in `.starter.json`, or `--template <path>`) and `git` (for the merge). Run it on a clean `git` tree, then read
`git diff`.

**`add`** writes a feature under your name into the current project: create, read, list, update and delete,
tenant isolation, permissions, audit, a `<name>_created` event (which notifies the owner and can be sent to
webhooks), a migration, a unit test and an end-to-end test. Then `pnpm db:migrate && pnpm check`.
It gives you the slice; the business rules are yours to add in `core/src/<names>/module.ts`.

How removal works: a feature owns some files (`tools/cli/features.ts`) and tags its wiring lines
`<feature:name>` elsewhere. `// cli:` lines are where `add` inserts, so leave them in place.
When you write a feature by hand, follow the same pattern. A project made without a feature still
has this table; skip the rows that are not there.

## How the code is written

One pattern, everywhere. The starred rules fail the build when broken (`pnpm lint`, `tests/architecture.test.ts`).

- **A port is a type in `core`** saying what a use case needs: `Cache`, `Mailer`, `WebhookStore`, `AuditReader`.
  It belongs to whoever uses it, never to whoever implements it.
- **An adapter is a function that returns a port**, written `export function name(deps): Port`. ★ Its private
  state lives in the closure, so there is no `this` to lose when a method is passed as a callback, and a test
  fake is a plain object. TypeScript checks the shape of what it returns, so nothing `extends` anything:
  `openPostgres` returns a `DatabaseResource`, which is a `Resource`, because it has `start`, `check` and
  `[Symbol.asyncDispose]`.
- **Exported functions in adapter code name their types** (`explicit-module-boundary-types`). ★
- **A class is for a small stateful building block in `packages/lib`** (`CircuitBreaker`, `Singleflight`,
  `Lifecycle`, `Resources`), or an `Error` subclass, which needs `instanceof`. Nowhere else. ★
- **An arrow is for a value whose type says what it is**: a use-case handler declared `UseCase<…>`, a middleware,
  a decorator, a runtime module declared `RuntimeModule`, or a callback.
- **Wiring happens in one place**, `packages/server/src/container.ts`, as an InferDI graph. A runtime plugs in
  as a typed module (`packages/server/src/runtime.ts`), so a missing part is a compile error in its `main.ts`.
- **Resources** are built by the container, which releases them newest first. `Resources` starts them under the
  startup deadline, drains them before release, and runs the readiness checks.

## Before production

Not built:

- Email: no address verification, password reset or invitation. There is no mailer.
- Social login, API keys, removing a member or changing a role.
- Kafka. S3 storage (files are on the local disk, so one instance only). File deletion.
- Invoice renewal and a real payment provider.
- Alerts, database backups, load testing.

Built, with limits you should know:

- The anonymous rate limit uses the socket address. **Behind a proxy or load balancer set
  `TRUSTED_PROXY_HOPS`** (how many proxies append to `X-Forwarded-For`), or every client shares one bucket.
- A session is checked in the database on every request, so signing out or a changed role applies at once.
- Accounts are looked up before a tenant is known, so `users` and the auth library's tables have no row-level security.
- SSE and WebSocket connections are not rate limited.
- The broker does not reconnect: readiness fails and the orchestrator must restart the process.
- On Kafka, a consumer that has never run starts at the oldest retained event, so a newly added consumer replays history (seven days by default). RabbitMQ's new queue starts empty.
- `TEST_BROKER=kafka KAFKA_BROKERS=127.0.0.1:4792 pnpm test` runs the whole suite on Kafka. Without `KAFKA_BROKERS` the Kafka contract tests are skipped.
- Failed jobs are kept forever for inspection.
- Lists use offset pages, not keyset.
- GC pauses are reported on Node only. Bun 1.5 exposes none to `PerformanceObserver`.
- Change a migration only until it has been applied somewhere you care about.
