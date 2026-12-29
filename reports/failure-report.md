# Failure simulation, 2026-12-29T22:39:20.703Z

20s per scenario at 8 requests per second, round robin.

## Baseline

- Status codes: 200: 160
- Answered by: server-1: 27, server-2: 27, server-3: 27, server-4: 27, server-5: 26, server-6: 26
- P95 latency: 34 ms
- Balancer noticed: nothing
- Recovery after fixing: 0s

## server-2 stopped (connection failures)

- Status codes: 200: 160
- Answered by: server-1: 31, server-3: 33, server-4: 32, server-5: 31, server-6: 33
- P95 latency: 35 ms
- Balancer noticed: server-2 DOWN CLOSED
- Recovery after fixing: 4s

## server-3 frozen (timeouts)

- Status codes: 200: 160
- Answered by: server-1: 31, server-2: 32, server-4: 33, server-5: 32, server-6: 32
- P95 latency: 10025 ms
- Balancer noticed: server-3 DOWN CLOSED | server-3 DOWN OPEN
- Recovery after fixing: 5s

## server-2 returns HTTP 500

- Status codes: 200: 154, 500: 6
- Answered by: server-1: 31, server-2: 6, server-3: 29, server-4: 32, server-5: 31, server-6: 31
- P95 latency: 24 ms
- Balancer noticed: server-2 OPEN
- Recovery after fixing: 5s

## server-4 fails half the time (503)

- Status codes: 200: 160
- Answered by: server-1: 32, server-2: 32, server-3: 32, server-4: 3, server-5: 25, server-6: 36
- P95 latency: 33 ms
- Balancer noticed: server-4 DOWN CLOSED | server-4 OPEN | server-4 DOWN OPEN
- Recovery after fixing: 12s

## server-1 slow (2s delay)

- Status codes: 200: 160
- Answered by: server-1: 27, server-2: 27, server-3: 26, server-4: 26, server-5: 27, server-6: 27
- P95 latency: 2022 ms
- Balancer noticed: nothing
- Recovery after fixing: 0s
