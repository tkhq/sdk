import { randomBytes } from "@noble/hashes/utils";
import { uint8ArrayToHexString } from "@turnkey/encoding";

import type { KeyPair } from "./crypto";

/**
 * Generate an ML-DSA-44 API key pair.
 * `privateKey` is the 32-byte seed in hex: pass it to `ApiKeyStamper` as `apiPrivateKey`.
 * `publicKey` is the 1312-byte public key in hex: register it with Turnkey as an `API_KEY_CURVE_ML_DSA_44` key.
 *
 * @returns {Promise<KeyPair>} - The generated key pair.
 */
export const generateMlDsa44KeyPair = async (): Promise<KeyPair> => {
  // @noble/post-quantum is ESM-only; a dynamic import keeps the CommonJS build from require()-ing it.
  const { ml_dsa44 } = await import("@noble/post-quantum/ml-dsa.js");

  const seed = randomBytes(32);
  const { publicKey } = ml_dsa44.keygen(seed);

  return {
    privateKey: uint8ArrayToHexString(seed),
    publicKey: uint8ArrayToHexString(publicKey),
  };
};
