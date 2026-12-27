import { IpHash } from "../src/balancer/algorithms/ipHash.js";
import { RandomSelection } from "../src/balancer/algorithms/random.js";
import { RoundRobin } from "../src/balancer/algorithms/roundRobin.js";
import type { Backend, LoadBalancingAlgorithm, RequestContext } from "../src/balancer/types.js";

const pool: Backend[] = [1, 2, 3, 4, 5].map((n) => ({
  id: `server-${n}`,
  url: new URL("http://127.0.0.1"),
}));

const contextFor = (clientIp: string): RequestContext => ({
  clientIp,
  activeConnections: () => 0,
  averageResponseTime: () => undefined,
});

function distribution(algorithm: LoadBalancingAlgorithm, requests: number): string {
  const counts = new Map(pool.map((b) => [b.id, 0]));
  for (let i = 0; i < requests; i++) {
    const id = algorithm.select(pool, contextFor("10.0.0.1"))!.id;
    counts.set(id, counts.get(id)! + 1);
  }
  return [...counts.values()].join(" / ");
}

console.log("Requests per server (1 to 5)");
for (const requests of [10, 100, 10_000]) {
  console.log(`${requests} requests`);
  console.log(`  round-robin: ${distribution(new RoundRobin(), requests)}`);
  console.log(`  random:      ${distribution(new RandomSelection(), requests)}`);
}

// How many clients change server when server-5 is removed?
const ipHash = new IpHash();
const clients = Array.from({ length: 10_000 }, (_, i) => `10.0.${Math.floor(i / 250)}.${i % 250}`);
const moved = clients.filter(
  (ip) =>
    ipHash.select(pool, contextFor(ip))!.id !== ipHash.select(pool.slice(0, 4), contextFor(ip))!.id,
).length;

console.log(`IP hash: ${(moved / 100).toFixed(1)}% of clients moved after removing 1 of 5 servers`);