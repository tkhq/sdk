import { p256 } from "@noble/curves/p256";
import { createHash } from "sha256-uint8array";
import {
  uint8ArrayFromHexString,
  uint8ArrayToHexString,
} from "@turnkey/encoding";
import { equalBytes } from "../utils";

export const signWithApiKey = async (input: {
  content: string;
  publicKey: string;
  privateKey: string;
}): Promise<string> => {
  const publicKey = p256.getPublicKey(input.privateKey, true);
  const expectedPublicKey = uint8ArrayFromHexString(input.publicKey);

  if (!equalBytes(publicKey, expectedPublicKey)) {
    throw new Error(
      `Bad API key. Expected to get public key ${input.publicKey}, got ${uint8ArrayToHexString(publicKey)}`,
    );
  }

  const hash = createHash().update(input.content).digest();
  const signature = p256.sign(hash, input.privateKey);
  return signature.toDERHex();
};
