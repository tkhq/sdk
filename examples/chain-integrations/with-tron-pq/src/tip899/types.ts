/**
 * TIP-899 wire types.
 *
 * ```protobuf
 * message PQAuthSig {
 *   PQScheme scheme     = 1;
 *   bytes    public_key = 2;
 *   bytes    signature  = 3;
 * }
 * message Transaction {
 *   repeated bytes     signature   = 2;
 *   repeated PQAuthSig pq_auth_sig = 6;
 * }
 * ```
 */

/** `PQScheme`. `UNKNOWN_PQ_SCHEME = 0` is rejected at verification. */
export type PQScheme = 'FN_DSA_512' | 'ML_DSA_44';

/**
 * A `PQAuthSig` entry as the node's HTTP API expects it: hex-encoded bytes.
 *
 * The JSON key on `Transaction` is the snake_case `pq_auth_sig`. A camelCase
 * `pqAuthSig` is silently ignored by the node, which makes the transaction look
 * unsigned rather than producing a useful error — see the README.
 */
export interface PQAuthSigJson {
  scheme: PQScheme;
  /** Hex, no `0x`. FN_DSA_512: 896 bytes untagged. ML_DSA_44: 1312 bytes. */
  public_key: string;
  /** Hex, no `0x`. FN_DSA_512: headed `0x39 || salt || s2`, 617..667 bytes. */
  signature: string;
}

/** Per-scheme length constraints, strictly enforced at verification. */
export const SCHEME_LENGTHS: Record<
  PQScheme,
  { publicKey: number; signature: { min: number; max: number } }
> = {
  FN_DSA_512: { publicKey: 896, signature: { min: 617, max: 667 } },
  ML_DSA_44: { publicKey: 1312, signature: { min: 2420, max: 2420 } },
};

/** Governance proposals that gate each scheme. Both are off by default. */
export const SCHEME_CHAIN_PARAMETER: Record<PQScheme, string> = {
  FN_DSA_512: 'getAllowFnDsa512',
  ML_DSA_44: 'getAllowMlDsa44',
};

/** TVM precompiles added by TIP-899. */
export const PRECOMPILES = {
  VerifyFnDsa512: { address: '0x02000016', energy: 3000 },
  BatchValidateFnDsa512: { address: '0x02000017', energyPerSig: 2400, maxSize: 16 },
  VerifyMlDsa44: { address: '0x02000018', energy: 3000 },
  BatchValidateMlDsa44: { address: '0x02000019', energyPerSig: 2400, maxSize: 16 },
  ValidateMultiPQSig: {
    address: '0x0200001a',
    energyPerPqSig: 2400,
    energyPerEcdsaSig: 1500,
    maxSize: 5,
  },
} as const;
