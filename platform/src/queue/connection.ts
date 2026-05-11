import type { ConnectionOptions } from "bullmq";
import { config } from "../config.js";

// BullMQ accepts ConnectionOptions and constructs its own ioredis client
// internally. Sharing a single IORedis instance across Queue and Worker is
// disallowed in BullMQ v5; passing options instead lets each side own its
// connection without coordination.
export function redisConnectionOptions(): ConnectionOptions {
  const url = new URL(config.REDIS_URL);
  const port = url.port ? Number.parseInt(url.port, 10) : 6379;
  const dbStr = url.pathname.replace(/^\//, "");
  const dbNum = dbStr ? Number.parseInt(dbStr, 10) : 0;
  return {
    host: url.hostname,
    port,
    db: Number.isFinite(dbNum) ? dbNum : 0,
    ...(url.password ? { password: decodeURIComponent(url.password) } : {}),
    ...(url.username ? { username: decodeURIComponent(url.username) } : {}),
    // Required by BullMQ for the Worker side; Queue side tolerates it.
    maxRetriesPerRequest: null,
  };
}
