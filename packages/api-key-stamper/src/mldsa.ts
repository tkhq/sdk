import { createHash } from "sha256-uint8array";
import {
  hexStringToBase64url,
  uint8ArrayFromHexString,
  uint8ArrayToHexString,
} from "@turnkey/encoding";

const ML_DSA_SEED_LENGTH = 32;

// Each ML-DSA algorithm Turnkey accepts, with its signature scheme and @noble/post-quantum implementation.
const ML_DSA_PARAMS = {
  API_KEY_CURVE_ML_DSA_44: {
    scheme: "SIGNATURE_SCHEME_TK_API_ML_DSA_44",
    noble: "ml_dsa44",
  },
} as const;

export type MlDsaAlgorithm = keyof typeof ML_DSA_PARAMS;

export type ApiKeyAlgorithm = "API_KEY_CURVE_P256" | MlDsaAlgorithm;

export const isMlDsaAlgorithm = (
  algorithm: string,
): algorithm is MlDsaAlgorithm =>
  Object.prototype.hasOwnProperty.call(ML_DSA_PARAMS, algorithm);

/**
 * Signs `content` with an ML-DSA API key and returns the raw signature as hex.
 * The caller encodes it and chooses the stamp public key.
 */
export const signMlDsaApiKey = async (
  algorithm: MlDsaAlgorithm,
  input: {
    content: string;
    publicKey: string;
    privateKey: string;
  },
): Promise<string> => {
  const { noble } = ML_DSA_PARAMS[algorithm];
  // @noble/post-quantum is ESM-only; a dynamic import keeps the CommonJS build from require()-ing it.
  const mlDsa = (await import("@noble/post-quantum/ml-dsa.js"))[noble];

  const seed = uint8ArrayFromHexString(input.privateKey);
  if (seed.length != ML_DSA_SEED_LENGTH) {
    throw new Error(
      `Bad API key. Expected a ${ML_DSA_SEED_LENGTH}-byte ${algorithm} private key, got ${seed.length} bytes`,
    );
  }

  const { publicKey, secretKey } = mlDsa.keygen(seed);
  const publicKeyString = uint8ArrayToHexString(publicKey);

  if (publicKeyString != input.publicKey) {
    throw new Error(
      `Bad API key. Expected to get public key ${input.publicKey}, got ${publicKeyString}`,
    );
  }

  // Hedged by default: noble mixes fresh randomness into each signature.
  const signature = mlDsa.sign(
    new TextEncoder().encode(input.content),
    secretKey,
  );

  return uint8ArrayToHexString(signature);
};

/**
 * Stamp fields for an ML-DSA signature. `publicKey` is the key ID (SHA-256 of the public key)
 * and `signature` is the unpadded base64url encoding of the raw signature.
 */
export const mlDsaStampFields = (
  algorithm: MlDsaAlgorithm,
  publicKeyHex: string,
  signatureHex: string,
): { publicKey: string; scheme: string; signature: string } => {
  const { scheme } = ML_DSA_PARAMS[algorithm];
  return {
    publicKey: uint8ArrayToHexString(
      createHash().update(uint8ArrayFromHexString(publicKeyHex)).digest(),
    ),
    scheme,
    signature: hexStringToBase64url(signatureHex),
  };
};
