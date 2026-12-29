/**
 * Turnkey holds the *classical* leg of the hybrid signature.
 *
 * Turnkey's enclaves sign secp256k1, ed25519 and P-256. They do not sign
 * Falcon-512 or ML-DSA-44, so in a TIP-899 hybrid transaction Turnkey signs the
 * ECDSA entry in `Transaction.signature` and the PQ entry in
 * `Transaction.pq_auth_sig` is produced by a separate PQ key.
 */
import { Turnkey } from '@turnkey/sdk-server';
import * as dotenv from 'dotenv';
import * as path from 'path';

dotenv.config({ path: path.resolve(process.cwd(), '.env.local') });

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`missing ${name} — copy .env.local.example to .env.local`);
  }
  return value;
}

export function turnkeyClient() {
  return new Turnkey({
    apiBaseUrl: process.env.BASE_URL ?? 'https://api.turnkey.com',
    apiPrivateKey: requireEnv('API_PRIVATE_KEY'),
    apiPublicKey: requireEnv('API_PUBLIC_KEY'),
    defaultOrganizationId: requireEnv('ORGANIZATION_ID'),
  });
}

/**
 * Sign a TRON transaction with a Turnkey secp256k1 account.
 *
 * TIP-899 keeps the existing signature target: `txid = SHA-256(Transaction.raw)`
 * for both ECDSA and PQ signatures, so this is the same call a non-PQ TRON
 * example makes.
 */
export async function signWithTurnkey(input: {
  rawDataHex: string;
  signWith: string;
}): Promise<string> {
  const client = turnkeyClient();
  const { r, s, v } = await client.apiClient().signRawPayload({
    organizationId: requireEnv('ORGANIZATION_ID'),
    signWith: input.signWith,
    payload: input.rawDataHex,
    encoding: 'PAYLOAD_ENCODING_HEXADECIMAL',
    hashFunction: 'HASH_FUNCTION_SHA256',
  });
  return r + s + v;
}
