/**
 * A post-quantum key attestation for a Solana account.
 *
 * ## What this is for
 *
 * Solana's native post-quantum signatures are not here yet. The useful thing an
 * ed25519 account can do today is make a timestamped, on-chain statement of
 * which post-quantum key it intends to be recognized by, while its classical key
 * is still trustworthy. If a quantum adversary later forges ed25519 signatures,
 * a binding published *before* that point is evidence that predates the forgery.
 *
 * ## Why the full public key is not on chain
 *
 * It does not fit. An ML-DSA-44 public key is 1312 bytes and a signature is 2420
 * bytes, against a 1232-byte transaction limit — see `pnpm run size-budget`. So
 * the on-chain record carries a 32-byte *commitment* to the public key, and the
 * key itself lives in an off-chain bundle that anyone can check against the
 * commitment.
 *
 * ## Two signatures, two different jobs
 *
 * - The **ed25519 signature** (from Turnkey) proves the Solana account authorized
 *   this binding. Without it anyone could claim any account.
 * - The **post-quantum signature** proves possession of the PQ private key.
 *   Without it you could bind a public key you do not control, which would let
 *   you grief someone else's migration.
 *
 * Both sign the same canonical payload.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { PublicKey } from '@solana/web3.js';

import type { SchemeId } from './schemes';
import { requireScheme } from './schemes';

/** Magic prefix, so a payload can never be mistaken for another message. */
export const DOMAIN = 'solana-pq-attestation-v1';

export interface Attestation {
  version: 1;
  scheme: SchemeId;
  /** The Solana account making the statement, base58. */
  account: string;
  /** `sha256(pq_public_key)`, hex. */
  publicKeyCommitment: string;
  /** Unix seconds. */
  issuedAt: number;
  /** 16 random bytes, hex, so two attestations are never byte-identical. */
  nonce: string;
}

/** The attestation plus the material the on-chain record only commits to. */
export interface AttestationBundle {
  attestation: Attestation;
  /** Full PQ public key, hex. */
  publicKey: string;
  /** PQ proof-of-possession over the canonical payload, hex. */
  pqSignature: string;
  /** ed25519 signature over the canonical payload, hex. */
  ed25519Signature: string;
}

/**
 * The exact bytes both keys sign.
 *
 * Length-prefixed fields, so no two different attestations can serialize to the
 * same payload.
 */
export function canonicalPayload(attestation: Attestation): Uint8Array {
  const parts: Uint8Array[] = [];
  const push = (bytes: Uint8Array) => {
    const length = new Uint8Array(2);
    new DataView(length.buffer).setUint16(0, bytes.length, false);
    parts.push(length, bytes);
  };
  const text = (value: string) => push(new TextEncoder().encode(value));

  text(DOMAIN);
  parts.push(new Uint8Array([attestation.version]));
  text(attestation.scheme);
  push(new PublicKey(attestation.account).toBytes());
  push(hexToBytes(attestation.publicKeyCommitment));
  const issuedAt = new Uint8Array(8);
  new DataView(issuedAt.buffer).setBigUint64(0, BigInt(attestation.issuedAt), false);
  parts.push(issuedAt);
  push(hexToBytes(attestation.nonce));

  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const payload = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    payload.set(part, offset);
    offset += part.length;
  }
  return payload;
}

export function commitToPublicKey(publicKey: Uint8Array): string {
  return bytesToHex(sha256(publicKey));
}

export function buildAttestation(input: {
  scheme: SchemeId;
  account: string;
  pqPublicKey: Uint8Array;
  issuedAt?: number;
  nonce?: Uint8Array;
}): Attestation {
  const nonce = input.nonce ?? crypto.getRandomValues(new Uint8Array(16));
  return {
    version: 1,
    scheme: input.scheme,
    account: input.account,
    publicKeyCommitment: commitToPublicKey(input.pqPublicKey),
    issuedAt: input.issuedAt ?? Math.floor(Date.now() / 1000),
    nonce: bytesToHex(nonce),
  };
}

/**
 * The compact record that goes on chain.
 *
 * `scheme|account|commitment|issuedAt|nonce|ed25519Signature`, base64. The PQ
 * public key and PQ signature are deliberately absent: they do not fit.
 */
export function encodeOnChainRecord(
  attestation: Attestation,
  ed25519Signature: Uint8Array,
): string {
  const record = [
    DOMAIN,
    attestation.scheme,
    attestation.account,
    attestation.publicKeyCommitment,
    String(attestation.issuedAt),
    attestation.nonce,
    bytesToHex(ed25519Signature),
  ].join('|');
  return Buffer.from(record, 'utf8').toString('base64');
}

export function decodeOnChainRecord(base64: string): {
  attestation: Attestation;
  ed25519Signature: Uint8Array;
} {
  const fields = Buffer.from(base64, 'base64').toString('utf8').split('|');
  const [domain, scheme, account, commitment, issuedAt, nonce, signature] = fields;
  if (domain !== DOMAIN) {
    throw new Error(`not a ${DOMAIN} record`);
  }
  if (!scheme || !account || !commitment || !issuedAt || !nonce || !signature) {
    throw new Error(`malformed record: expected 7 fields, got ${fields.length}`);
  }
  return {
    attestation: {
      version: 1,
      scheme: scheme as SchemeId,
      account,
      publicKeyCommitment: commitment,
      issuedAt: Number(issuedAt),
      nonce,
    },
    ed25519Signature: hexToBytes(signature),
  };
}

/** Verify the post-quantum proof of possession in a bundle. */
export function verifyProofOfPossession(bundle: AttestationBundle): boolean {
  const scheme = requireScheme(bundle.attestation.scheme);
  const publicKey = hexToBytes(bundle.publicKey);
  if (commitToPublicKey(publicKey) !== bundle.attestation.publicKeyCommitment) {
    return false;
  }
  return scheme.signer.verify(
    hexToBytes(bundle.pqSignature),
    canonicalPayload(bundle.attestation),
    publicKey,
  );
}
