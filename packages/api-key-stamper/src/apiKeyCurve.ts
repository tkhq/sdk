import { createHash } from "sha256-uint8array";
import {
  uint8ArrayFromHexString,
  uint8ArrayToHexString,
} from "@turnkey/encoding";

export const ApiKeyCurve = {
  API_KEY_CURVE_P256: "API_KEY_CURVE_P256",
  API_KEY_CURVE_ML_DSA_44: "API_KEY_CURVE_ML_DSA_44",
} as const;

export type ApiKeyAlgorithm = (typeof ApiKeyCurve)[keyof typeof ApiKeyCurve];

export const isMlDsaAlgorithm = (
  algorithm: string,
): algorithm is typeof ApiKeyCurve.API_KEY_CURVE_ML_DSA_44 =>
  algorithm === ApiKeyCurve.API_KEY_CURVE_ML_DSA_44;

export const ApiKeyCurveParams = {
  [ApiKeyCurve.API_KEY_CURVE_P256]: {
    scheme: "SIGNATURE_SCHEME_TK_API_P256",
    stampPublicKey: (publicKey: string) => publicKey,
  },
  [ApiKeyCurve.API_KEY_CURVE_ML_DSA_44]: {
    scheme: "SIGNATURE_SCHEME_TK_API_ML_DSA_44",
    stampPublicKey: (publicKey: string) =>
      uint8ArrayToHexString(
        createHash().update(uint8ArrayFromHexString(publicKey)).digest(),
      ),
  },
} as const;
