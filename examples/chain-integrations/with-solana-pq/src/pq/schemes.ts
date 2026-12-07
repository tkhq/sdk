/**
 * Post-quantum signature schemes, with the sizes that decide whether they fit
 * in a Solana transaction.
 *
 * Every size here is measured from `@noble/post-quantum`, not copied from a
 * table — `pnpm run size-budget` re-measures them at runtime so they cannot
 * drift from the library this example actually uses.
 */
import { falcon512, falcon1024 } from '@noble/post-quantum/falcon.js';
import { ml_dsa44, ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { slh_dsa_sha2_128f, slh_dsa_sha2_128s } from '@noble/post-quantum/slh-dsa.js';

/**
 * Solana's current maximum transaction size: one IPv6 MTU minus headers.
 * This is the number that makes post-quantum signatures awkward today.
 */
export const MAX_TRANSACTION_BYTES = 1232;

/**
 * The maximum under the v1 transaction format (SIMD-0296), which is a
 * prerequisite for native post-quantum signatures: the compact PQ schemes do not
 * fit in 1232 bytes.
 */
export const MAX_TRANSACTION_BYTES_V1 = 4096;

export interface Signer {
  keygen: () => { publicKey: Uint8Array; secretKey: Uint8Array };
  sign: (message: Uint8Array, secretKey: Uint8Array) => Uint8Array;
  verify: (signature: Uint8Array, message: Uint8Array, publicKey: Uint8Array) => boolean;
}

export interface SchemeInfo {
  id: SchemeId;
  /** How the scheme is referred to in standards documents. */
  standard: string;
  signer: Signer;
  /** Signature length is variable for Falcon; this notes that. */
  variableLengthSignature: boolean;
}

export type SchemeId =
  | 'ML-DSA-44'
  | 'ML-DSA-65'
  | 'FALCON-512'
  | 'FALCON-1024'
  | 'SLH-DSA-SHA2-128S'
  | 'SLH-DSA-SHA2-128F';

export const SCHEMES: Record<SchemeId, SchemeInfo> = {
  'ML-DSA-44': {
    id: 'ML-DSA-44',
    standard: 'FIPS 204 (final)',
    signer: ml_dsa44,
    variableLengthSignature: false,
  },
  'ML-DSA-65': {
    id: 'ML-DSA-65',
    standard: 'FIPS 204 (final)',
    signer: ml_dsa65,
    variableLengthSignature: false,
  },
  'FALCON-512': {
    id: 'FALCON-512',
    standard: 'FIPS 206 / FN-DSA (draft)',
    signer: falcon512,
    variableLengthSignature: true,
  },
  'FALCON-1024': {
    id: 'FALCON-1024',
    standard: 'FIPS 206 / FN-DSA (draft)',
    signer: falcon1024,
    variableLengthSignature: true,
  },
  'SLH-DSA-SHA2-128S': {
    id: 'SLH-DSA-SHA2-128S',
    standard: 'FIPS 205 (final)',
    signer: slh_dsa_sha2_128s,
    variableLengthSignature: false,
  },
  'SLH-DSA-SHA2-128F': {
    id: 'SLH-DSA-SHA2-128F',
    standard: 'FIPS 205 (final)',
    signer: slh_dsa_sha2_128f,
    variableLengthSignature: false,
  },
};

/** The scheme this example binds by default. */
export const DEFAULT_SCHEME: SchemeId = 'ML-DSA-44';

export function requireScheme(id: string): SchemeInfo {
  const scheme = SCHEMES[id as SchemeId];
  if (!scheme) {
    throw new Error(`unknown scheme "${id}" — one of: ${Object.keys(SCHEMES).join(', ')}`);
  }
  return scheme;
}

/** Measure a scheme's real key and signature sizes. */
export function measure(scheme: SchemeInfo): {
  publicKey: number;
  secretKey: number;
  signature: number;
} {
  const { publicKey, secretKey } = scheme.signer.keygen();
  const signature = scheme.signer.sign(new Uint8Array(32).fill(1), secretKey);
  return {
    publicKey: publicKey.length,
    secretKey: secretKey.length,
    signature: signature.length,
  };
}
