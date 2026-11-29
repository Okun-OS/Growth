/**
 * Kryptografische Hilfsfunktionen.
 *  - Passwörter: Argon2id (OWASP-Mindestparameter m=19 MiB, t=2, p=1)
 *  - Einmal-Tokens/Session-Tokens: nur HMAC-SHA256-Hash (mit Pfeffer) wird gespeichert
 *  - Geheimnisse (OAuth-Tokens, TOTP-Secrets): AES-256-GCM mit Schlüssel-ID für Rotation
 */
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { hash as argonHash, verify as argonVerify, type Algorithm } from '@node-rs/argon2';

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export function sha256Hex(data: string | Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

export function hmacHex(secret: string | Buffer, data: string): string {
  return createHmac('sha256', secret).update(data).digest('hex');
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/** Stabile, sortierte JSON-Serialisierung für Hashes (Freigabe-Snapshots, Idempotenz). */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`;
}

export class Crypto {
  private readonly keys: Map<string, Buffer>;
  private readonly activeKeyId: string;
  private readonly pepper: Buffer;
  private readonly signingSecret: Buffer;

  constructor(opts: { encryptionKeys: string; hashPepper: string; urlSigningSecret: string }) {
    this.keys = new Map();
    const parts = opts.encryptionKeys.split(',').map((s) => s.trim()).filter(Boolean);
    for (const part of parts) {
      const [id, b64] = part.split(':');
      if (!id || !b64) throw new Error('ENCRYPTION_KEYS: Format "id:base64" erwartet');
      const key = Buffer.from(b64, 'base64');
      if (key.length !== 32) throw new Error(`ENCRYPTION_KEYS: Schlüssel ${id} muss 32 Byte haben`);
      this.keys.set(id, key);
    }
    const first = parts[0]?.split(':')[0];
    if (!first) throw new Error('ENCRYPTION_KEYS: mindestens ein Schlüssel erforderlich');
    this.activeKeyId = first;
    this.pepper = Buffer.from(opts.hashPepper, 'base64');
    this.signingSecret = Buffer.from(opts.urlSigningSecret, 'base64');
  }

  /** Hash eines Tokens zur Speicherung (Sessions, Einladungen, Reset-Links, API-Schlüssel). */
  hashToken(token: string): string {
    return hmacHex(this.pepper, token);
  }

  /** Pseudonymisierter Hash (z. B. IP-Adressen in Sitzungen) – nicht umkehrbar. */
  pseudonymize(value: string): string {
    return hmacHex(this.pepper, `pseudo:${value}`).slice(0, 32);
  }

  encrypt(plaintext: string): string {
    const key = this.keys.get(this.activeKeyId)!;
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return [this.activeKeyId, iv.toString('base64url'), tag.toString('base64url'), ct.toString('base64url')].join('.');
  }

  decrypt(payload: string): string {
    const [keyId, ivB64, tagB64, ctB64] = payload.split('.');
    if (!keyId || !ivB64 || !tagB64 || ctB64 === undefined) throw new Error('Ungültiges Chiffrat');
    const key = this.keys.get(keyId);
    if (!key) throw new Error(`Unbekannte Schlüssel-ID ${keyId}`);
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64url'));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
    return Buffer.concat([decipher.update(Buffer.from(ctB64, 'base64url')), decipher.final()]).toString('utf8');
  }

  /** Muss nach Schlüsselrotation neu verschlüsselt werden? */
  needsReencryption(payload: string): boolean {
    return !payload.startsWith(`${this.activeKeyId}.`);
  }

  /** Signierte, ablaufende URL-Parameter (Vorschau-Links, Asset-Downloads). */
  sign(data: string, expiresAtEpochSec: number): string {
    const sig = createHmac('sha256', this.signingSecret).update(`${data}|${expiresAtEpochSec}`).digest('base64url');
    return `${expiresAtEpochSec}.${sig}`;
  }

  verifySignature(data: string, signature: string, nowEpochSec = Math.floor(Date.now() / 1000)): boolean {
    const [expStr, sig] = signature.split('.');
    const exp = Number(expStr);
    if (!sig || !Number.isFinite(exp) || exp < nowEpochSec) return false;
    const expected = createHmac('sha256', this.signingSecret).update(`${data}|${exp}`).digest('base64url');
    return safeEqual(sig, expected);
  }
}

// ---------------------------------------------------------------- Passwörter

// Algorithm.Argon2id = 2 (const enum, daher als Zahl)
const ARGON_OPTS = { algorithm: 2 as Algorithm, memoryCost: 19456, timeCost: 2, parallelism: 1 };

export async function hashPassword(password: string): Promise<string> {
  return argonHash(password, ARGON_OPTS);
}

export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  try {
    return await argonVerify(hash, password);
  } catch {
    return false;
  }
}

/** Passwortregeln: Länge statt Zeichenklassen-Zwang (NIST SP 800-63B). */
export function passwordProblems(password: string, email?: string): string[] {
  const problems: string[] = [];
  if (password.length < 10) problems.push('Mindestens 10 Zeichen');
  if (password.length > 200) problems.push('Höchstens 200 Zeichen');
  if (email && password.toLowerCase().includes(email.split('@')[0]!.toLowerCase())) problems.push('Darf nicht die E-Mail-Adresse enthalten');
  if (/^(.)\1+$/.test(password)) problems.push('Darf nicht aus einem wiederholten Zeichen bestehen');
  return problems;
}

// ---------------------------------------------------------------- TOTP (RFC 6238)

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(input: string): Buffer {
  const clean = input.replace(/=+$/, '').toUpperCase().replace(/\s/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = B32.indexOf(ch);
    if (idx < 0) throw new Error('Ungültiges Base32');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function generateTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

export function totpCode(secretB32: string, timeStepSec = Math.floor(Date.now() / 1000 / 30)): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(timeStepSec));
  const mac = createHmac('sha1', base32Decode(secretB32)).update(counter).digest();
  const offset = mac[mac.length - 1]! & 0x0f;
  const bin = ((mac[offset]! & 0x7f) << 24) | (mac[offset + 1]! << 16) | (mac[offset + 2]! << 8) | mac[offset + 3]!;
  return String(bin % 1_000_000).padStart(6, '0');
}

/** Prüft mit ±1 Zeitfenster Toleranz. */
export function verifyTotp(secretB32: string, code: string, nowSec = Math.floor(Date.now() / 1000)): boolean {
  if (!/^\d{6}$/.test(code)) return false;
  const step = Math.floor(nowSec / 30);
  return [step - 1, step, step + 1].some((s) => safeEqual(totpCode(secretB32, s), code));
}

export function totpUri(secretB32: string, account: string, issuer = 'OKUN Growth'): string {
  return `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secretB32}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}
