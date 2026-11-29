/**
 * Bündelt das Browser-Skript des Formulars einmal pro Prozess (esbuild) und liefert es mit Inhalts-Hash
 * für unveränderliches Caching aus. Quelle: ./client/form-client.ts (nutzt @okun/shared/forms).
 */
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

export interface ClientBundle {
  code: string;
  hash: string;
  fileName: string;
}

let cached: Promise<ClientBundle> | null = null;

export function formClientBundle(): Promise<ClientBundle> {
  cached ??= (async () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const out = await build({
      entryPoints: [path.join(here, 'client', 'form-client.ts')],
      bundle: true,
      minify: true,
      format: 'iife',
      target: ['es2020', 'safari14'],
      platform: 'browser',
      write: false,
      legalComments: 'none',
      logLevel: 'silent',
    });
    const code = out.outputFiles[0]!.text;
    const hash = createHash('sha256').update(code).digest('hex').slice(0, 16);
    return { code, hash, fileName: `form-client.${hash}.js` };
  })();
  return cached;
}
