/**
 * Local storage for the example's Falcon-512 key.
 *
 * This key is generated and held in plain software, because Turnkey's enclaves
 * do not sign Falcon — see the README. It is a *demo* key for Nile testnet, and
 * the file it lives in is gitignored. Do not reuse this pattern for a key that
 * guards anything you care about.
 */
import * as fs from 'fs';
import * as path from 'path';

import { deriveAddress, toWirePublicKey, WIRE_PUBLIC_KEY_BYTES } from './falcon';
import type { FalconKeyPair } from './falcon';

const DEFAULT_PATH = path.resolve(process.cwd(), '.pq-key.json');

/**
 * TIP-899 describes a `localPqWitness` JSON key file as
 * `{ scheme, privateKey, publicKey }` with hex-encoded material. We use the same
 * shape here so the file is recognizable, noting that FN_DSA_512 must carry the
 * public key explicitly: "BouncyCastle cannot derive a public key from the
 * private key."
 */
interface KeyFile {
  scheme: 'FN_DSA_512';
  privateKey: string;
  publicKey: string;
}

export function keyPath(): string {
  return process.env.PQ_KEY_PATH
    ? path.resolve(process.cwd(), process.env.PQ_KEY_PATH)
    : DEFAULT_PATH;
}

export function save(keyPair: FalconKeyPair, file: string = keyPath()): void {
  const contents: KeyFile = {
    scheme: 'FN_DSA_512',
    privateKey: Buffer.from(keyPair.secretKey).toString('hex'),
    publicKey: Buffer.from(keyPair.publicKey).toString('hex'),
  };
  fs.writeFileSync(file, `${JSON.stringify(contents, null, 2)}\n`, {
    mode: 0o600,
  });
}

export function load(file: string = keyPath()): FalconKeyPair {
  if (!fs.existsSync(file)) {
    throw new Error(`no PQ key at ${file} — run \`pnpm run generate-pq-key\` first`);
  }
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as KeyFile;
  if (parsed.scheme !== 'FN_DSA_512') {
    throw new Error(`unsupported scheme in key file: ${parsed.scheme}`);
  }
  const publicKey = toWirePublicKey(Buffer.from(parsed.publicKey, 'hex'));
  if (publicKey.length !== WIRE_PUBLIC_KEY_BYTES) {
    throw new Error(`key file public key is ${publicKey.length} bytes`);
  }
  return { publicKey, secretKey: Buffer.from(parsed.privateKey, 'hex') };
}

export function loadWithAddress(file?: string) {
  const keyPair = load(file);
  return { ...keyPair, address: deriveAddress(keyPair.publicKey) };
}
