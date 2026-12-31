# Load Balancer from Scratch

A Layer 7 HTTP reverse proxy and load balancer in Node.js and TypeScript. The routing, health checks, circuit breakers and rate limiting are implemented here rather than taken from a load balancing library.

## Architecture

```mermaid
flowchart LR
  C[Clients] --> LB[Balancer :8080]
  LB --> S[server-1 to server-6]
  LB --> R[(Redis: rate limits)]
  LB --> P[(PostgreSQL: settings, history)]
  D[Dashboard :8088] --> A[Admin API :9090]
  A --- LB
```

A request passes through rate limiting and validation, then the algorithm picks from servers that are healthy, enabled and not blocked by a circuit breaker. The request and response are streamed.

## Run it

Requires Docker Desktop. Create `.env`:

```
ADMIN_API_KEY=at-least-16-characters
POSTGRES_PASSWORD=letters-and-numbers
```

```bash
docker compose up -d --build
```

- Balancer: http://localhost:8080
- Dashboard: http://localhost:8088

Without Docker: `npm install`, then `npm run backends` and `npm run balancer`.

## Configuration

| Variable                             | Default       | Purpose                    |
| ------------------------------------ | ------------- | -------------------------- |
| `LB_ALGORITHM`                       | `round-robin` | Starting algorithm         |
| `RATE_LIMIT_RPS`, `RATE_LIMIT_BURST` | 10, 20        | Limit per client IP        |
| `RATE_LIMIT_ENABLED`                 | `true`        | Turn limiting off          |
| `REDIS_URL`                          | none          | Shared rate limits         |
| `DATABASE_URL`                       | none          | Saved settings and history |
| `ADMIN_API_KEY`                      | none          | Enables the admin API      |
| `TLS_CERT_FILE`, `TLS_KEY_FILE`      | none          | Serve HTTPS                |

Timeouts, size limits and thresholds are in `src/balancer/config.ts`. With a database, saved servers and algorithm take priority over defaults.

## Algorithms

| Name                   | How it chooses                   | Trade-off                                     |
| ---------------------- | -------------------------------- | --------------------------------------------- |
| `round-robin`          | Each server in turn              | Ignores how busy servers are                  |
| `weighted-round-robin` | In turn, by weight               | Weights are set by hand                       |
| `least-connections`    | Fewest requests in progress      | Ignores weights here                          |
| `ip-hash`              | Hash of the client IP            | Clients move when the pool changes            |
| `random`               | At random                        | Uneven over short periods                     |
| `least-response-time`  | Rolling average latency and load | Favours whichever server is currently fastest |

## Fault tolerance

- **Active health checks** call `/health`. Three failures mark a server down, two successes bring it back.
- **Passive checks** count connection errors, timeouts and 502-504 responses.
- **Circuit breakers** open after five failures in a row, wait 10 s, then allow trial requests.
- **Retries** apply only to `GET`, `HEAD` and `OPTIONS` without a body. `POST` is never retried.

## Admin API

All routes need `Authorization: Bearer <key>`.

| Route                                                  | Purpose                                |
| ------------------------------------------------------ | -------------------------------------- |
| `GET, POST /admin/servers`                             | List or add servers                    |
| `PATCH, DELETE /admin/servers/:id`                     | Change weight, enable, disable, remove |
| `GET, PATCH /admin/algorithms`                         | View or switch algorithm               |
| `GET /admin/health`, `/admin/circuit-breakers`         | Current state                          |
| `GET /admin/metrics`, `/admin/stream`, `/admin/events` | Metrics and history                    |

To add the sixth server:

```bash
docker compose --profile extra up -d server-6
```

Then `POST /admin/servers` with `{"id":"server-6","url":"http://server-6:3006"}`. Only allow-listed hosts and ports are accepted.

## Testing

```bash
npm test                      # database test runs when TEST_DATABASE_URL is set
npm run typecheck
npx tsx scripts/simulate.ts   # failure simulation against the running stack
```

Benchmarks:

```bash
docker compose -f docker-compose.yml -f docker-compose.bench.yml up -d --build
docker compose -f docker-compose.yml -f docker-compose.bench.yml run --rm --build bench
```

## Results

Measured twice on 31 December 2026 on one laptop (Intel i5-6300U, 4 CPUs), 10 s per run, with the load generator on the same machine. Latest tables: [benchmarks](reports/benchmark.md) and [failure simulation](reports/failure-report.md).

**Repeatable behaviour**

- `round-robin` split requests evenly and `weighted-round-robin` followed the 5:3:2:1:1 weights in most runs.
- `ip-hash` usually sent nearly all traffic to one server, because there is a single load generator.
- With server-1 slowed by 50 ms, at 100 connections it received 6% and 11% of requests under `least-response-time`, and 16% and 12% under `least-connections`, against an even share of 20%.

**Not conclusive**

- Throughput varied too much between identical runs to rank the algorithms. For example, `round-robin` at 100 connections measured 212 and 385 requests a second, and `weighted-round-robin` 177 and 626.
- A few runs at 1,000 connections had 32% to 89% errors, under different algorithms each time. One `ip-hash` run at 5,000 failed completely. The cause has not been confirmed.
- At 5,000 connections, P95 latency was above 10 s wherever requests completed. This is beyond what the test laptop can serve.

## Known limitations

- A slow server that still answers within the timeout is not detected.
- A frozen server can delay some requests by the full 10 s timeout.
- Benchmarks and simulations use `GET` only, and run on one machine.
- Run one balancer: admin changes are not synced between instances.
- WebSocket upgrades are not supported.
- Behind Docker or another proxy, clients may appear as one IP.
- The dashboard has no automated tests and shows no CPU or memory use.
- TLS setup is not included in the Compose file.

## Compared with Nginx and HAProxy

They use the same ideas (upstream pools, weights, least connections, health checks), with far more tuning, lower overhead and use of many CPU cores. This balancer runs on one Node.js thread and was built for learning.
