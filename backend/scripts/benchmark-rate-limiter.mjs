import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import express from 'express';
import { MongoClient } from 'mongodb';
import { assertSafeTestDatabaseUri } from '../tests/support/testDatabaseGuard.js';
import { createMongoRateLimitStore, createRateLimiter } from '../src/middleware/rateLimits.js';

const uri = process.env.TEST_MONGODB_URI;
let approved;
try {
  approved = assertSafeTestDatabaseUri(uri);
} catch {
  throw new Error('Set TEST_MONGODB_URI to an approved throwaway database on a non-27017 port.');
}
const requestCount = Number(process.env.RATE_LIMIT_BENCH_REQUESTS || 1_000);
const concurrency = Number(process.env.RATE_LIMIT_BENCH_CONCURRENCY || 25);

if (!Number.isSafeInteger(requestCount) || requestCount < 1 || requestCount > 5_000) {
  throw new Error('RATE_LIMIT_BENCH_REQUESTS must be an integer from 1 through 5000.');
}
if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 100) {
  throw new Error('RATE_LIMIT_BENCH_CONCURRENCY must be an integer from 1 through 100.');
}

const client = new MongoClient(uri, { monitorCommands: true });
const database = client.db(approved.database);
const collectionName = `rate_limit_bench_${randomUUID().replaceAll('-', '')}`;
const collection = database.collection(collectionName);
let mongoWrites = 0;
client.on('commandStarted', (event) => {
  if (event.commandName === 'findAndModify' && event.databaseName === approved.database) {
    mongoWrites += 1;
  }
});

const app = express();
const store = createMongoRateLimitStore(collection);
const limiter = createRateLimiter({
  group: 'benchmark-api',
  windowMs: 10 * 60_000,
  limit: requestCount + 1,
  identities: (request) => [{ type: 'ip', value: request.ip }],
  store,
});
app.get('/unlimited', (_request, response) => response.sendStatus(204));
app.get('/limited', limiter, (_request, response) => response.sendStatus(204));

const server = createServer(app);
let connected = false;

function percentile(samples, fraction) {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1)];
}

async function runRequests(url) {
  const samples = [];
  let next = 0;
  const start = performance.now();
  await Promise.all(Array.from({ length: Math.min(concurrency, requestCount) }, async () => {
    while (next < requestCount) {
      const index = next;
      next += 1;
      const requestStart = performance.now();
      const response = await fetch(url);
      if (!response.ok) throw new Error(`Benchmark request returned HTTP ${response.status}.`);
      samples[index] = performance.now() - requestStart;
    }
  }));
  return { samples, elapsedMs: performance.now() - start };
}

try {
  try {
    await client.connect();
    connected = true;
  } catch {
    throw new Error('Could not connect to the configured isolated benchmark database.');
  }
  await store.ready;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  const origin = `http://127.0.0.1:${port}`;
  await fetch(`${origin}/unlimited`);
  await fetch(`${origin}/limited`);

  mongoWrites = 0;
  const baseline = await runRequests(`${origin}/unlimited`);
  const limited = await runRequests(`${origin}/limited`);
  const writeCount = mongoWrites;
  const baselineP95 = percentile(baseline.samples, 0.95);
  const limitedP95 = percentile(limited.samples, 0.95);

  console.log(JSON.stringify({
    requests: requestCount,
    concurrency,
    database: approved.database,
    baseline: {
      elapsedMs: Math.round(baseline.elapsedMs),
      p50Ms: Number(percentile(baseline.samples, 0.50).toFixed(2)),
      p95Ms: Number(baselineP95.toFixed(2)),
    },
    limited: {
      elapsedMs: Math.round(limited.elapsedMs),
      p50Ms: Number(percentile(limited.samples, 0.50).toFixed(2)),
      p95Ms: Number(limitedP95.toFixed(2)),
      addedP95Ms: Number((limitedP95 - baselineP95).toFixed(2)),
      mongoWrites: writeCount,
      writesPerSecond: Number((writeCount / (limited.elapsedMs / 1_000)).toFixed(2)),
    },
  }, null, 2));
} finally {
  if (server.listening) {
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
  if (connected) {
    await database.dropCollection(collectionName).catch((error) => {
      if (error.codeName !== 'NamespaceNotFound') throw error;
    });
    await client.close();
  }
}
