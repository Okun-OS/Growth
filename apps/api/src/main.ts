/**
 * Startpunkt der API. Lädt die Konfiguration (Produktionsschutz inklusive), baut den Server und
 * beendet sauber bei SIGTERM/SIGINT.
 */
import { createCore, loadConfig } from '@okun/core';
import { buildServer } from './server.js';

async function main() {
  const config = loadConfig();
  const deps = createCore(config);
  const app = await buildServer(deps);
  deps.log.info = (msg, meta) => app.log.info(meta ?? {}, msg);
  deps.log.warn = (msg, meta) => app.log.warn(meta ?? {}, msg);
  deps.log.error = (msg, meta) => app.log.error(meta ?? {}, msg);
  const shutdown = async () => {
    await app.close();
    await deps.db.close();
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  await app.listen({ port: config.port, host: '0.0.0.0' });
  app.log.info(`OKUN Growth API (${config.stage}) lauscht auf Port ${config.port}`);
  const sandbox = Object.entries(config.adapterModes).filter(([, m]) => m !== 'live').map(([k]) => k);
  if (sandbox.length) app.log.warn(`Testmodus/nicht konfiguriert: ${sandbox.join(', ')}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
