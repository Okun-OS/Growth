/**
 * Schadsoftware-Prüfung hochgeladener Dateien (U11) über einen ClamAV-Dienst (clamd, INSTREAM-Protokoll).
 * Ohne konfigurierten Dienst liefert der Kern den Status „nicht geprüft“ – niemals ein erfundenes „sauber“.
 */
import net from 'node:net';

export interface ScanResult {
  clean: boolean;
  signature: string | null;
  engine: string;
}

export interface MalwareScanner {
  id: string;
  scan(buf: Buffer): Promise<ScanResult>;
}

export function createClamavScanner(opts: { host: string; port: number; timeoutMs?: number }): MalwareScanner {
  return {
    id: 'clamav',
    scan(buf: Buffer) {
      return new Promise<ScanResult>((resolve, reject) => {
        const socket = net.createConnection({ host: opts.host, port: opts.port });
        const chunks: Buffer[] = [];
        let done = false;
        const fail = (err: Error) => {
          if (done) return;
          done = true;
          socket.destroy();
          reject(err);
        };
        socket.setTimeout(opts.timeoutMs ?? 30_000, () => fail(new Error('Virenprüfung: Zeitüberschreitung')));
        socket.on('error', (err) => fail(new Error(`Virenprüfung nicht erreichbar (${(err as NodeJS.ErrnoException).code ?? err.message})`)));
        socket.on('data', (c) => chunks.push(c));
        socket.on('end', () => {
          if (done) return;
          done = true;
          const reply = Buffer.concat(chunks).toString('utf8').replace(/\0/g, '').trim();
          if (/:\s*OK$/.test(reply)) return resolve({ clean: true, signature: null, engine: 'clamav' });
          const found = /:\s*(.+)\s+FOUND$/.exec(reply);
          if (found) return resolve({ clean: false, signature: found[1]!.slice(0, 200), engine: 'clamav' });
          reject(new Error(`Virenprüfung fehlgeschlagen: ${reply.slice(0, 200) || 'keine Antwort'}`));
        });
        socket.on('connect', () => {
          socket.write('zINSTREAM\0');
          const size = 64 * 1024;
          for (let i = 0; i < buf.length; i += size) {
            const part = buf.subarray(i, i + size);
            const len = Buffer.alloc(4);
            len.writeUInt32BE(part.length, 0);
            socket.write(len);
            socket.write(part);
          }
          socket.end(Buffer.alloc(4));
        });
      });
    },
  };
}
