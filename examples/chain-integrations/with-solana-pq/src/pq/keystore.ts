/**
 * Local storage for the example's post-quantum key and attestation bundle.
 *
 * These are plain software keys. Turnkey's enclaves do not sign post-quantum
 * schemes, so there is nowhere better to put them in this example — see the
 * README. Both files are gitignored.
 */
import * as fs from 'fs';
import * as path from 'path';

import type { AttestationBundle } from './attestation';
import type { SchemeId } from './schemes';

export interface StoredKey {
  scheme: SchemeId;
  publicKey: string;
  secretKey: string;
}

function resolve(file: string, override?: string): string {
  return path.resolve(process.cwd(), override ?? file);
}

export function keyPath(): string {
  return resolve('.pq-key.json', process.env.PQ_KEY_PATH);
}

export function bundlePath(): string {
  return resolve('.pq-attestation.json', process.env.PQ_BUNDLE_PATH);
}

export function saveKey(key: StoredKey): void {
  fs.writeFileSync(keyPath(), `${JSON.stringify(key, null, 2)}\n`, {
    mode: 0o600,
  });
}

export function loadKey(): StoredKey {
  const file = keyPath();
  if (!fs.existsSync(file)) {
    throw new Error(`no PQ key at ${file} — run \`pnpm run generate-pq-key\` first`);
  }
  return JSON.parse(fs.readFileSync(file, 'utf8')) as StoredKey;
}

export function saveBundle(bundle: AttestationBundle): void {
  fs.writeFileSync(bundlePath(), `${JSON.stringify(bundle, null, 2)}\n`);
}

export function loadBundle(): AttestationBundle {
  const file = bundlePath();
  if (!fs.existsSync(file)) {
    throw new Error(
      `no attestation bundle at ${file} — run \`pnpm run publish-attestation\` first`,
    );
  }
  return JSON.parse(fs.readFileSync(file, 'utf8')) as AttestationBundle;
}
