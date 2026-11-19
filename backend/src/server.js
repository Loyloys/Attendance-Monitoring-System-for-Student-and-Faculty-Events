import { createApp } from './app.js';
import { connectDatabase, disconnectDatabase, ensureDatabaseIndexes } from './config/database.js';
import { env } from './config/env.js';
import { assertManilaOffsetIsStable } from './utils/eventTimeZone.js';
import { retryMongoStartup } from './utils/mongoStartupRetry.js';
import { archiveExpiredEvents } from './services/eventService.js';

async function start() {
  // Fails loudly if Asia/Manila ever stops being UTC+8, instead of quietly
  // storing every event eight hours out.
  assertManilaOffsetIsStable();
  const app = await retryMongoStartup(async () => {
    await connectDatabase();
    await ensureDatabaseIndexes();
    return createApp();
  });
  const server = app.listen(env.port, process.env.HOST || '127.0.0.1', () => {
    console.log(`University Attendance API listening on port ${env.port}`);
  });
  server.on('error', (error) => {
    if (error.code === 'EADDRINUSE') {
      console.error(
        `Cannot start the API: port ${env.port} is already in use. `
        + 'The backend may already be running; do not start a second instance.',
      );
    } else {
      console.error('The API could not bind its listening socket:', error);
    }
    process.exit(1);
  });

  // AD025: Auto-archive expired events on startup and every hour thereafter.
  // Idempotent: already-archived events are skipped, not-yet-expired events are
  // left untouched. A single scheduled timer; no duplicate jobs.
  void archiveExpiredEvents();
  setInterval(() => void archiveExpiredEvents(), 60 * 60 * 1000).unref();

  const shutdown = async (signal) => {
    console.log(`${signal} received; shutting down.`);
    server.close(async () => {
      await app.locals.sessionClient?.close();
      await disconnectDatabase();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

start().catch((error) => {
  console.error('Failed to start University Attendance API:', error);
  process.exit(1);
});
