# Load Balancer from Scratch

A Layer 7 HTTP reverse proxy and load balancer in Node.js and TypeScript.

## Features so far

- Reverse proxy with request and response streaming
- Round Robin, Weighted Round Robin, Least Connections, IP Hash, Random, Least Response Time
- Connect and response timeouts
- Five Express backend servers for testing

## Run

```bash
npm install
npm run backends   # terminal 1
npm run balancer   # terminal 2
npm test
```

Choose an algorithm with the `LB_ALGORITHM` environment variable.

## Not yet built

Health checks, circuit breakers, retries, rate limiting, TLS and the dashboard.
