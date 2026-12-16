import { p256 } from "@noble/curves/p256";
import { randomBytes } from "@noble/hashes/utils";

import {
  uint8ArrayToHexString,
  uint8ArrayFromHexString,
  normalizePadding,
} from "@turnkey/encoding";

import { modSqrt, testBit } from "./math";
import type { P256KeyPair } from "./crypto";

type Curve = "CURVE_SECP256K1" | "CURVE_P256";

/**
 * Get PublicKey function
 * Derives public key from Uint8Array or hexstring private key
 *
 * @param {Uint8Array | string} privateKey - The Uint8Array or hexstring representation of a compressed private key.
 * @param {boolean} isCompressed - Specifies whether to return a compressed or uncompressed public key. Defaults to true.
 * @returns {Uint8Array} - The public key in Uin8Array representation.
 */
export const getPublicKey = (
  privateKey: Uint8Array | string,
  isCompressed: boolean = true,
): Uint8Array => {
  return p256.getPublicKey(privateKey, isCompressed);
};

/**
 * Generate a P-256 key pair. Contains the hexed privateKey, publicKey, and Uncompressed publicKey
 *
 * @returns {P256KeyPair} - The generated key pair.
 */
export const generateP256KeyPair = (): P256KeyPair => {
  const privateKey = randomBytes(32);
  const publicKey = getPublicKey(privateKey, true);
  const publicKeyUncompressed = uint8ArrayToHexString(
    uncompressRawPublicKey(publicKey),
  );
  return {
    privateKey: uint8ArrayToHexString(privateKey),
    publicKey: uint8ArrayToHexString(publicKey),
    publicKeyUncompressed,
  };
};

/**
 * Accepts a private key Uint8Array in the PKCS8 format, and returns the encapsulated private key.
 *
 * @param {Uint8Array} privateKey - A PKCS#8 private key structured with the key data at a specific position. The actual key starts at byte 36 and is 32 bytes long.
 * @return {Uint8Array} - The private key.
 */
export const extractPrivateKeyFromPKCS8Bytes = (
  privateKey: Uint8Array,
): Uint8Array => {
  return privateKey.slice(36, 36 + 32);
};

/**
 * Accepts a public key Uint8Array, and returns a Uint8Array with the compressed version of the public key.
 *
 * @param {Uint8Array} rawPublicKey - The raw public key.
 * @return {Uint8Array} – The compressed public key.
 */
export const compressRawPublicKey = (rawPublicKey: Uint8Array): Uint8Array => {
  const len = rawPublicKey.byteLength;

  // Drop the y coordinate
  // Uncompressed key is in the form 0x04||x||y
  // `len >>> 1` is a more concise way to write `floor(len/2)`
  var compressedBytes = rawPublicKey.slice(0, (1 + len) >>> 1);

  // Encode the parity of `y` in first bit
  // `BYTE & 0x01` tests for parity and returns 0x00 when even, or 0x01 when odd
  // Then `0x02 | <parity test result>` yields either 0x02 (even case) or 0x03 (odd).
  compressedBytes[0] = 0x02 | (rawPublicKey[len - 1]! & 0x01);
  return compressedBytes;
};

/**
 * Accepts a public key array buffer, and returns a buffer with the uncompressed version of the public key
 * @param {Uint8Array} rawPublicKey - The public key.
 * @return {Uint8Array} - The uncompressed public key.
 */
export const uncompressRawPublicKey = (
  rawPublicKey: Uint8Array,
  curve: Curve = "CURVE_P256",
): Uint8Array => {
  if (rawPublicKey.length !== 33) {
    throw new Error("failed to uncompress raw public key: invalid length");
  }

  if (!(rawPublicKey[0] === 2 || rawPublicKey[0] === 3)) {
    throw new Error("failed to uncompress raw public key: invalid prefix");
  }

  // point[0] must be 2 (false) or 3 (true).
  // this maps to the initial "02" or "03" prefix
  const lsb = rawPublicKey[0] === 3;
  const x = BigInt("0x" + uint8ArrayToHexString(rawPublicKey.subarray(1)));

  let p: bigint, a: bigint, b: bigint;
  if (curve === "CURVE_P256") {
    // p-256 domain parameters
    // https://nvlpubs.nist.gov/nistpubs/FIPS/NIST.FIPS.186-4.pdf (Appendix D).
    p = BigInt(
      "115792089210356248762697446949407573530086143415290314195533631308867097853951",
    );
    b = BigInt(
      "0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604b",
    );
    a = p - BigInt(3);
  } else {
    // secp256k1 domain parameters
    // https://www.secg.org/sec2-v2.pdf (Section 2.4.1).
    p = BigInt(
      "0xfffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2f",
    );
    a = BigInt(0);
    b = BigInt(7);
  }

  // Now compute y based on x
  const rhs = ((x * x + a) * x + b) % p;
  let y = modSqrt(rhs, p);
  if (lsb !== testBit(y, 0)) {
    y = (p - y) % p;
  }

  if (x < BigInt(0) || x >= p) {
    throw new Error("x is out of range");
  }

  if (y < BigInt(0) || y >= p) {
    throw new Error("y is out of range");
  }

  var uncompressedHexString = "04" + bigIntToHex(x, 64) + bigIntToHex(y, 64);
  return uint8ArrayFromHexString(uncompressedHexString);
};

/**
 * Convert a BigInt to a hexadecimal string of a specific length.
 */
const bigIntToHex = (num: bigint, length: number): string => {
  const hexString = num.toString(16);
  if (hexString.length > length) {
    throw new Error(
      `number cannot fit in a hex string of ${length} characters`,
    );
  }
  return hexString.padStart(length, "0");
};

/**
 * Converts an ASN.1 DER-encoded ECDSA signature to the raw format used for verification.
 *
 * @param {string} derSignature - The DER-encoded signature.
 * @returns {Uint8Array} - The raw signature.
 */
export const fromDerSignature = (derSignature: string): Uint8Array => {
  const derSignatureBuf = uint8ArrayFromHexString(derSignature);

  // Check minimum length
  if (derSignatureBuf.length < 2) {
    throw new Error(
      "failed to convert DER-encoded signature: insufficient length",
    );
  }

  // Check SEQUENCE tag (0x30 at first byte)
  if (derSignatureBuf[0] !== 0x30) {
    throw new Error(
      "failed to convert DER-encoded signature: invalid format (missing SEQUENCE tag)",
    );
  }

  // Check second byte, start of length field
  let index = 1;
  const lengthByte = derSignatureBuf[index]!;
  if (lengthByte <= 0x7f) {
    // Short form: single byte length

    // directly take the consumed value as length and check against buffer
    // buffer length: initial header bytes + claimed remaining length
    if (derSignatureBuf.length < 1 + 1 + lengthByte) {
      throw new Error(
        "failed to convert DER-encoded signature: inconsistent message length header",
      );
    }

    // continue parsing
    index += 1;
  } else {
    // Multi-byte DER length header
    // Invalid DER values: lengthByte 0x80 and 0xff
    // Valid DER values: lengthByte > 0x80, < 0xff
    //
    // We do not expect signature data in the Long form notation
    // -> reject all such inputs
    //
    // More complex parsing for longer signature sequences can be implemented once needed
    throw new Error(
      "failed to convert DER-encoded signature: unexpectedly large or invalid signature length",
    );
  }

  // Parse 'r' and check for integer tag (0x02)
  if (derSignatureBuf[index] !== 0x02) {
    throw new Error(
      "failed to convert DER-encoded signature: invalid tag for r",
    );
  }

  index++; // Move past the INTEGER tag
  const rLength = derSignatureBuf[index]!;

  // Allow up to 32 data bytes + 1 byte 0-padding prefix
  if (rLength > 33) {
    throw new Error(
      "failed to convert DER-encoded signature: unexpected length for r",
    );
  }

  index++; // Move past the length byte
  const r = derSignatureBuf.slice(index, index + rLength);
  index += rLength; // Move to the start of s

  // Parse 's' and check for integer tag (0x02)
  if (derSignatureBuf[index] !== 0x02) {
    throw new Error(
      "failed to convert DER-encoded signature: invalid tag for s",
    );
  }

  index++; // Move past the INTEGER tag
  const sLength = derSignatureBuf[index]!;

  // Allow up to 32 data bytes + 1 byte 0-padding prefix
  if (sLength > 33) {
    throw new Error(
      "failed to convert DER-encoded signature: unexpected length for s",
    );
  }

  index++; // Move past the length byte
  const s = derSignatureBuf.slice(index, index + sLength);

  // Normalize 'r' and 's' to 32 bytes each
  const rPadded = normalizePadding(r, 32);
  const sPadded = normalizePadding(s, 32);

  // Concatenate and return the raw signature
  return new Uint8Array([...rPadded, ...sPadded]);
};

/**
 * Converts a raw ECDSA signature to DER-encoded format.
 *
 * This function takes a raw ECDSA signature, which is a concatenation of two 32-byte integers (r and s),
 * and converts it into the DER-encoded format. DER (Distinguished Encoding Rules) is a binary encoding
 * for data structures described by ASN.1.
 *
 * @param {string} rawSignature - The raw signature in hexadecimal string format.
 * @returns {string} - The DER-encoded signature in hexadecimal string format.
 *
 * @throws {Error} - Throws an error if the input signature is invalid or if the encoding process fails.
 *
 * @example
 * // Example usage:
 * const rawSignature = "0x487cdb8a88f2f4044b701cbb116075c4cabe5fe4657a6358b395c0aab70694db3453a8057e442bd1aff0ecabe8a82c831f0edd7f2158b7c1feb3de9b1f20309b1c";
 * const derSignature = toDerSignature(rawSignature);
 * console.log(derSignature); // Outputs the DER-encoded signature as a hex string
 * // "30440220487cdb8a88f2f4044b701cbb116075c4cabe5fe4657a6358b395c0aab70694db02203453a8057e442bd1aff0ecabe8a82c831f0edd7f2158b7c1feb3de9b1f20309b"
 */
export const toDerSignature = (rawSignature: string) => {
  const rawSignatureBuf = uint8ArrayFromHexString(rawSignature);

  // Split raw signature into r and s, each 32 bytes
  const r = rawSignatureBuf.slice(0, 32);
  const s = rawSignatureBuf.slice(32, 64);

  // Helper function to encode an integer with DER structure
  const encodeDerInteger = (integer?: Uint8Array): Uint8Array => {
    // Check if integer is defined and has at least one byte
    if (
      integer === undefined ||
      integer.length === 0 ||
      integer[0] === undefined
    ) {
      throw new Error("Invalid integer: input is undefined or empty.");
    }

    // Add a leading zero if the integer's most significant byte is >= 0x80
    const needsPadding = integer[0] & 0x80;
    const paddedInteger = needsPadding
      ? new Uint8Array([0x00, ...integer])
      : integer;

    // Prepend the integer tag (0x02) and length
    return new Uint8Array([0x02, paddedInteger.length, ...paddedInteger]);
  };

  // DER encode r and s
  const rEncoded = encodeDerInteger(r);
  const sEncoded = encodeDerInteger(s);

  // Combine as a DER sequence: 0x30, total length, rEncoded, sEncoded
  const derSignature = new Uint8Array([
    0x30,
    rEncoded.length + sEncoded.length,
    ...rEncoded,
    ...sEncoded,
  ]);

  return uint8ArrayToHexString(derSignature);
};
