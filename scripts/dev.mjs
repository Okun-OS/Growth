#!/usr/bin/env node
/**
 * Startet API, Worker und Web-App parallel (lokale Entwicklung).
 * Voraussetzung: pnpm db:setup && pnpm db:reset && pnpm db:seed
 */
import { spawn } from 'node:child_process';

const procs = [
  ['api', ['--filter', '@okun/api', 'dev']],
  ['worker', ['--filter', '@okun/worker', 'dev']],
  ['web', ['--filter', '@okun/web', 'dev']],
];

const children = procs.map(([name, args]) => {
  const child = spawn('pnpm', args, { stdio: ['ignore', 'pipe', 'pipe'], env: process.env });
  const prefix = `[${name}]`.padEnd(9);
  child.stdout.on('data', (d) => process.stdout.write(d.toString().split('\n').filter(Boolean).map((l) => `${prefix} ${l}`).join('\n') + '\n'));
  child.stderr.on('data', (d) => process.stderr.write(d.toString().split('\n').filter(Boolean).map((l) => `${prefix} ${l}`).join('\n') + '\n'));
  child.on('exit', (code) => console.log(`${prefix} beendet (${code})`));
  return child;
});

const stop = () => {
  for (const c of children) c.kill('SIGTERM');
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
