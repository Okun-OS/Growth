/**
 * Worker-Prozess: verarbeitet die dauerhafte Job-Warteschlange und plant wiederkehrende Jobs.
 * Mehrere Instanzen sind möglich (SKIP LOCKED); Abbruch per SIGTERM beendet sauber.
 */
import os from 'node:os';
import { buildJobHandlers, createCore, JobWorker, loadConfig } from '@okun/core';

async function main() {
  const config = loadConfig();
  const deps = createCore(config);
  const handlers = buildJobHandlers(deps);
  const worker = new JobWorker(deps.db.system, handlers, {
    workerId: `${os.hostname()}-${process.pid}`,
    pollIntervalMs: 1000,
    batchSize: 5,
    // Lange Aufträge (mehrere KI-Bilder, Uploads zu Werbeplattformen) nicht vorzeitig erneut vergeben
    lockSeconds: 1200,
    log: (level, msg, meta) => (level === 'error' ? console.error : level === 'warn' ? console.warn : console.log)(`[worker] ${msg}`, meta ?? ''),
  });
  worker.start();
  console.log(`[worker] gestartet – Queues: ${Object.keys(handlers).join(', ')}`);
  const stop = async () => {
    worker.stop();
    await deps.db.close();
    process.exit(0);
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
