import {
  hexStringToBase64url,
  uint8ArrayFromHexString,
  uint8ArrayToHexString,
} from "@turnkey/encoding";
import { ApiKeyCurve } from "../apiKeyCurve";
import { equalBytes } from "../utils";

const ML_DSA_SEED_LENGTH = 32;

const ML_DSA_44 = {
  noble: "ml_dsa44",
} as const;

/**
 * Signs `content` with an ML-DSA-44 API key and returns the unpadded
 * base64url encoding of the raw signature.
 */
export const signWithApiKeyMldsa = async (input: {
  content: string;
  publicKey: string;
  privateKey: string;
}): Promise<string> => {
  // @noble/post-quantum is ESM-only; a dynamic import keeps the CommonJS build from require()-ing it.
  const mlDsa = (await import("@noble/post-quantum/ml-dsa.js"))[
    ML_DSA_44.noble
  ];

  const seed = uint8ArrayFromHexString(input.privateKey);
  if (seed.length != ML_DSA_SEED_LENGTH) {
    throw new Error(
      `Bad API key. Expected a ${ML_DSA_SEED_LENGTH}-byte ${ApiKeyCurve.API_KEY_CURVE_ML_DSA_44} private key, got ${seed.length} bytes`,
    );
  }

  const { publicKey, secretKey } = mlDsa.keygen(seed);
  const expectedPublicKey = uint8ArrayFromHexString(input.publicKey);

  if (!equalBytes(publicKey, expectedPublicKey)) {
    throw new Error(
      `Bad API key. Expected to get public key ${input.publicKey}, got ${uint8ArrayToHexString(publicKey)}`,
    );
  }

  // Hedged by default: noble mixes fresh randomness into each signature.
  const signature = mlDsa.sign(
    new TextEncoder().encode(input.content),
    secretKey,
  );

  return hexStringToBase64url(uint8ArrayToHexString(signature));
};
