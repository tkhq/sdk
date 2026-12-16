import * as crypto from "crypto";
import { signMlDsaApiKey, type ApiKeyAlgorithm } from "./mldsa";
import { convertTurnkeyApiKeyToJwk } from "./utils";

export const signWithApiKey = async (input: {
  content: string;
  publicKey: string;
  privateKey: string;
  algorithm?: ApiKeyAlgorithm | undefined;
}): Promise<string> => {
  // Noble works on every runtime. This branch is where Node's native ML-DSA can replace it.
  if (input.algorithm != null && input.algorithm !== "API_KEY_CURVE_P256") {
    return signMlDsaApiKey(input.algorithm, input);
  }

  const { content, publicKey, privateKey } = input;

  const privateKeyObject = crypto.createPrivateKey({
    // @ts-expect-error -- the key can be a JWK object since Node v15.12.0
    // https://nodejs.org/api/crypto.html#cryptocreateprivatekeykey
    key: convertTurnkeyApiKeyToJwk({
      uncompressedPrivateKeyHex: privateKey,
      compressedPublicKeyHex: publicKey,
    }),
    format: "jwk",
  });

  const sign = crypto.createSign("SHA256");
  sign.write(Buffer.from(content));
  sign.end();

  return sign.sign(privateKeyObject, "hex");
};
