/**
 * Startpunkt im gehosteten Betrieb (Docker/Railway). OKUN_PROCESS wählt den Prozess:
 *  - api (Standard): HTTP-API inkl. Auslieferung der Web-App
 *  - worker: Job-Worker (Veröffentlichung, Synchronisierung, Setter, Wartung)
 *  - all: beide in einem Container (z. B. eine Railway-Instanz mit Volume für lokalen Speicher)
 * Beendet sich ein Prozess, werden die übrigen gestoppt und der Container endet – der Hoster startet neu.
 */
import { spawn } from 'node:child_process';

const TARGETS = { api: ['apps/api/src/main.ts'], worker: ['apps/worker/src/main.ts'], all: ['apps/api/src/main.ts', 'apps/worker/src/main.ts'] };
const mode = process.env.OKUN_PROCESS ?? 'api';
const files = TARGETS[mode];
if (!files) {
  console.error(`OKUN_PROCESS muss api, worker oder all sein (erhalten: ${mode}).`);
  process.exit(1);
}

let stopping = false;
const children = files.map((file) => {
  const child = spawn(process.execPath, ['--import', 'tsx', file], { stdio: 'inherit', env: process.env });
  child.on('exit', (code, signal) => {
    if (stopping) return;
    stopping = true;
    console.error(`[start] ${file} beendet (${signal ?? code}) – stoppe übrige Prozesse.`);
    for (const c of children) if (c !== child && c.exitCode === null) c.kill('SIGTERM');
    process.exitCode = typeof code === 'number' && code !== 0 ? code : 1;
  });
  return child;
});

for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    stopping = true;
    for (const c of children) if (c.exitCode === null) c.kill(sig);
  });
}
