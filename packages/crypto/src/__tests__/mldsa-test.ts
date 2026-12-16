import { test, expect } from "@jest/globals";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import {
  uint8ArrayFromHexString,
  uint8ArrayToHexString,
} from "@turnkey/encoding";
import { generateMlDsa44KeyPair } from "../";

test("generateMlDsa44KeyPair returns a seed and the public key derived from it", async function () {
  const keyPair = await generateMlDsa44KeyPair();
  const seed = uint8ArrayFromHexString(keyPair.privateKey);
  const publicKey = uint8ArrayFromHexString(keyPair.publicKey);

  expect(seed.length).toBe(32);
  expect(publicKey.length).toBe(1312);
  expect(uint8ArrayToHexString(ml_dsa44.keygen(seed).publicKey)).toBe(
    keyPair.publicKey,
  );

  const message = new TextEncoder().encode("hello from TKHQ!");
  const signature = ml_dsa44.sign(message, ml_dsa44.keygen(seed).secretKey);
  expect(ml_dsa44.verify(signature, message, publicKey)).toBe(true);
});

test("generateMlDsa44KeyPair returns a new key each time", async function () {
  const first = await generateMlDsa44KeyPair();
  const second = await generateMlDsa44KeyPair();

  expect(first.privateKey).not.toBe(second.privateKey);
  expect(first.publicKey).not.toBe(second.publicKey);
});
