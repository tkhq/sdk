/**
 * TIP-899 canonical FN-DSA-512 (Falcon-512) encodings.
 *
 * TIP-899 defines wire formats that differ from the Falcon reference
 * serialization that libraries emit, and it defines *two* different signature
 * encodings. Getting these wrong produces errors that are easy to misread, so
 * every rule below quotes the spec it comes from.
 *
 * Spec: https://github.com/tronprotocol/tips/issues/899
 */
import { falcon512 } from '@noble/post-quantum/falcon.js';
import { keccak_256 } from '@noble/hashes/sha3.js';
import bs58check from 'bs58check';

/** Reference Falcon-512 public key: `0x09 || h`. */
export const REFERENCE_PUBLIC_KEY_BYTES = 897;
/** TIP-899 wire public key: the bare 896-byte mod-q encoded polynomial `h`. */
export const WIRE_PUBLIC_KEY_BYTES = 896;
/** Header byte on a reference-encoded Falcon-512 public key. */
export const PUBLIC_KEY_TAG = 0x09;

/** Header byte on a Falcon compressed signature. */
export const SIGNATURE_HEADER = 0x39;
/** TIP-899 accepts a headed transaction signature of 617..667 bytes inclusive. */
export const SIGNATURE_MIN_BYTES = 617;
export const SIGNATURE_MAX_BYTES = 667;
/** The java-tron reference signer resamples at most 16 times. */
export const SIGNATURE_RESAMPLE_BUDGET = 16;

/** The TVM precompiles use a fixed, *headerless*, zero-padded 666-byte slot. */
export const PRECOMPILE_SIGNATURE_SLOT_BYTES = 666;

/** TRON mainnet/testnet address prefix. */
const ADDRESS_PREFIX = 0x41;

export interface FalconKeyPair {
  /** TIP-899 wire public key: 896 bytes, untagged. */
  publicKey: Uint8Array;
  /** Falcon-512 secret key as the library returns it. */
  secretKey: Uint8Array;
}

/**
 * Strip the reference `0x09` header to get the TIP-899 wire public key.
 *
 * Spec: "The Falcon reference/BouncyCastle serialization header `0x09` MUST NOT
 * be included. SDKs importing a 897-byte reference key `0x09 || h` MUST verify
 * the leading byte is `0x09`, strip it, and put only `h` in
 * `PQAuthSig.public_key`. A 897-byte tagged key is invalid on the TRON wire."
 */
export function toWirePublicKey(referencePublicKey: Uint8Array): Uint8Array {
  if (referencePublicKey.length === WIRE_PUBLIC_KEY_BYTES) {
    return referencePublicKey; // already canonical
  }
  if (referencePublicKey.length !== REFERENCE_PUBLIC_KEY_BYTES) {
    throw new Error(
      `expected a ${REFERENCE_PUBLIC_KEY_BYTES}-byte reference or ${WIRE_PUBLIC_KEY_BYTES}-byte wire public key, got ${referencePublicKey.length}`,
    );
  }
  if (referencePublicKey[0] !== PUBLIC_KEY_TAG) {
    throw new Error(
      `expected reference header 0x${PUBLIC_KEY_TAG.toString(16)}, got 0x${referencePublicKey[0]?.toString(16)}`,
    );
  }
  return referencePublicKey.subarray(1);
}

/** Re-attach the `0x09` header, for libraries that want the reference encoding. */
export function toReferencePublicKey(wirePublicKey: Uint8Array): Uint8Array {
  assertWirePublicKey(wirePublicKey);
  const tagged = new Uint8Array(REFERENCE_PUBLIC_KEY_BYTES);
  tagged[0] = PUBLIC_KEY_TAG;
  tagged.set(wirePublicKey, 1);
  return tagged;
}

export function assertWirePublicKey(publicKey: Uint8Array): void {
  if (publicKey.length !== WIRE_PUBLIC_KEY_BYTES) {
    throw new Error(
      `TIP-899 wire public key must be exactly ${WIRE_PUBLIC_KEY_BYTES} bytes, got ${publicKey.length}` +
        (publicKey.length === REFERENCE_PUBLIC_KEY_BYTES
          ? ' (this looks like a tagged reference key — strip the leading 0x09)'
          : ''),
    );
  }
}

/** Generate a keypair whose public key is already in TIP-899 wire form. */
export function generateKeyPair(): FalconKeyPair {
  const { publicKey, secretKey } = falcon512.keygen();
  return { publicKey: toWirePublicKey(publicKey), secretKey };
}

/**
 * Derive the TRON address that TIP-899 binds to a PQ public key.
 *
 * Spec: `pq_address = 0x41 || Keccak-256(h)[12..32]`, where `h` is the same
 * 896-byte untagged key that goes in `PQAuthSig.public_key` — explicitly *not*
 * `Keccak-256(0x09 || h)`.
 */
export function deriveAddress(wirePublicKey: Uint8Array): {
  base58: string;
  hex: string;
} {
  assertWirePublicKey(wirePublicKey);
  const raw = new Uint8Array(21);
  raw[0] = ADDRESS_PREFIX;
  raw.set(keccak_256(wirePublicKey).subarray(12, 32), 1);
  return {
    base58: bs58check.encode(raw),
    hex: Buffer.from(raw).toString('hex'),
  };
}

/**
 * Sign `message` and resample until the headed signature lands in the accepted
 * length window.
 *
 * Falcon's compressed encoding is variable length, and TIP-899 rejects anything
 * outside 617..667 bytes. Spec: "A signer MUST NOT emit a headed signature
 * outside 617-667 bytes. It MUST resample with fresh signing randomness until an
 * in-range signature is produced, and MUST fail rather than broadcast an
 * over-length signature if its finite retry budget is exhausted."
 */
export function sign(
  message: Uint8Array,
  secretKey: Uint8Array,
  budget: number = SIGNATURE_RESAMPLE_BUDGET,
): Uint8Array {
  const seen: number[] = [];
  for (let attempt = 0; attempt < budget; attempt++) {
    const signature = falcon512.sign(message, secretKey);
    if (isWireSignatureLength(signature.length)) {
      return signature;
    }
    seen.push(signature.length);
  }
  throw new Error(
    `could not produce a signature within ${SIGNATURE_MIN_BYTES}..${SIGNATURE_MAX_BYTES} bytes ` +
      `after ${budget} attempts (saw lengths: ${seen.join(', ')})`,
  );
}

export function isWireSignatureLength(length: number): boolean {
  return length >= SIGNATURE_MIN_BYTES && length <= SIGNATURE_MAX_BYTES;
}

export function verify(
  signature: Uint8Array,
  message: Uint8Array,
  wirePublicKey: Uint8Array,
): boolean {
  assertWirePublicKey(wirePublicKey);
  return falcon512.verify(signature, message, toReferencePublicKey(wirePublicKey));
}

/**
 * Convert a headed transaction signature into the headerless 666-byte slot the
 * TVM precompiles expect.
 *
 * Spec: "`VerifyFnDsa512`, `BatchValidateFnDsa512`, and `ValidateMultiPQSig` use
 * a distinct headerless 666-byte slot: `salt || s2_compressed || zero_padding`.
 * The first byte of `PQAuthSig.signature` is removed before precompile encoding
 * and restored before invoking the Falcon verifier. These two signature
 * encodings MUST NOT be interchanged."
 */
export function toPrecompileSlot(headedSignature: Uint8Array): Uint8Array {
  if (!isWireSignatureLength(headedSignature.length)) {
    throw new Error(
      `headed signature must be ${SIGNATURE_MIN_BYTES}..${SIGNATURE_MAX_BYTES} bytes, got ${headedSignature.length}`,
    );
  }
  if (headedSignature[0] !== SIGNATURE_HEADER) {
    throw new Error(
      `expected signature header 0x${SIGNATURE_HEADER.toString(16)}, got 0x${headedSignature[0]?.toString(16)}`,
    );
  }
  const body = headedSignature.subarray(1);
  const slot = new Uint8Array(PRECOMPILE_SIGNATURE_SLOT_BYTES); // zero-filled tail
  slot.set(body);
  return slot;
}

/**
 * Recover the headed signature from a precompile slot.
 *
 * The verifier finds the real length by scanning back for the first non-zero
 * byte. Spec: "Falcon's `compressed_s2` unary coding guarantees that the last
 * meaningful byte is never `0x00`."
 */
export function fromPrecompileSlot(slot: Uint8Array): Uint8Array {
  if (slot.length !== PRECOMPILE_SIGNATURE_SLOT_BYTES) {
    throw new Error(
      `precompile slot must be ${PRECOMPILE_SIGNATURE_SLOT_BYTES} bytes, got ${slot.length}`,
    );
  }
  let end = slot.length;
  while (end > 0 && slot[end - 1] === 0) {
    end--;
  }
  if (end === 0) {
    throw new Error('precompile slot is empty');
  }
  const headed = new Uint8Array(end + 1);
  headed[0] = SIGNATURE_HEADER;
  headed.set(slot.subarray(0, end), 1);
  return headed;
}
