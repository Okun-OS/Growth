/**
 * Bündelt die Browser-Skripte (Formular, Landingpage) einmal pro Prozess (esbuild) und liefert sie mit
 * Inhalts-Hash für unveränderliches Caching aus. Quellen: ./client/*.ts (nutzen @okun/shared).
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

const cache = new Map<string, Promise<ClientBundle>>();

function bundle(name: 'form-client' | 'page-client'): Promise<ClientBundle> {
  let p = cache.get(name);
  if (!p) {
    p = (async () => {
      const here = path.dirname(fileURLToPath(import.meta.url));
      const out = await build({
        entryPoints: [path.join(here, 'client', `${name}.ts`)],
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
      return { code, hash, fileName: `${name}.${hash}.js` };
    })();
    cache.set(name, p);
  }
  return p;
}

export const formClientBundle = () => bundle('form-client');
export const pageClientBundle = () => bundle('page-client');
