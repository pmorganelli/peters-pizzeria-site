import { Redis } from '@upstash/redis';

// One client per function instance, shared by every storage module. Each call
// used to build its own, which defeated the SDK's auto-pipelining: parallel
// commands only travel as one HTTP request when they come from the same client.
// The admin board's takedown poll looks up one photo per report that way. (Not
// every command batches — the SDK sends HGETALL and LRANGE on their own.)
let client = null;

export function redisClient() {
  client ??= new Redis({
    url: process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL,
    token: process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN,
  });
  return client;
}
