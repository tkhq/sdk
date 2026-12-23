import { test, expect } from "@jest/globals";
import { createHash, randomBytes } from "crypto";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import { ApiKeyStamper, SignatureFormat } from "../index";

// A fresh key for each run; the stamp's publicKey is the key ID (SHA-256 of the public key).
const seed = randomBytes(32);
const privateKey = seed.toString("hex");
const publicKeyBytes = ml_dsa44.keygen(seed).publicKey;
const publicKey = Buffer.from(publicKeyBytes).toString("hex");
const keyId = createHash("sha256").update(publicKeyBytes).digest("hex");

const decodeStamp = (stampHeaderValue: string) =>
  JSON.parse(Buffer.from(stampHeaderValue, "base64url").toString());

test("ML-DSA-44 stamps verify and use fresh signatures for the same body", async function () {
  const stamper = new ApiKeyStamper({
    apiPublicKey: publicKey,
    apiPrivateKey: privateKey,
    algorithm: "API_KEY_CURVE_ML_DSA_44",
  });
  const messageToSign = "hello from TKHQ!";

  const stamps = [
    await stamper.stamp(messageToSign),
    await stamper.stamp(messageToSign),
  ];
  const signatures = stamps.map((stamp) => {
    expect(stamp.stampHeaderName).toBe("X-Stamp");
    const decodedStamp = decodeStamp(stamp.stampHeaderValue);
    expect(decodedStamp["publicKey"]).toBe(keyId);
    expect(decodedStamp["scheme"]).toBe("SIGNATURE_SCHEME_TK_API_ML_DSA_44");

    const signature = Buffer.from(decodedStamp["signature"], "base64url");
    expect(signature.length).toBe(2420);
    expect(
      ml_dsa44.verify(
        signature,
        new TextEncoder().encode(messageToSign),
        publicKeyBytes,
      ),
    ).toBe(true);
    return decodedStamp["signature"];
  });

  expect(signatures[0]).not.toBe(signatures[1]);
});

test("ML-DSA-44 stamper accepts an uppercase public key", async function () {
  const stamper = new ApiKeyStamper({
    apiPublicKey: publicKey.toUpperCase(),
    apiPrivateKey: privateKey,
    algorithm: "API_KEY_CURVE_ML_DSA_44",
  });

  const decodedStamp = decodeStamp(
    (await stamper.stamp("hello from TKHQ!")).stampHeaderValue,
  );
  expect(decodedStamp["publicKey"]).toBe(keyId);
});

test("ML-DSA-44 stamper rejects a mismatched public key", async function () {
  const otherPublicKey = Buffer.from(ml_dsa44.keygen().publicKey).toString(
    "hex",
  );
  const stamper = new ApiKeyStamper({
    apiPublicKey: otherPublicKey,
    apiPrivateKey: privateKey,
    algorithm: "API_KEY_CURVE_ML_DSA_44",
  });

  await expect(stamper.stamp("hello")).rejects.toThrow("Bad API key");
});

test("ML-DSA-44 stamper rejects a wrong-length private key", async function () {
  const stamper = new ApiKeyStamper({
    apiPublicKey: publicKey,
    apiPrivateKey: privateKey.slice(2),
    algorithm: "API_KEY_CURVE_ML_DSA_44",
  });

  await expect(stamper.stamp("hello")).rejects.toThrow("31 bytes");
});

test("sign rejects ML-DSA-44 API keys", async function () {
  const stamper = new ApiKeyStamper({
    apiPublicKey: publicKey,
    apiPrivateKey: privateKey,
    algorithm: "API_KEY_CURVE_ML_DSA_44",
  });

  await expect(stamper.sign("hello", SignatureFormat.Raw)).rejects.toThrow(
    "sign only supports P-256 API keys",
  );
});

test("stamper rejects an unsupported algorithm", function () {
  expect(
    () =>
      new ApiKeyStamper({
        apiPublicKey: publicKey,
        apiPrivateKey: privateKey,
        algorithm: "API_KEY_CURVE_SECP256K1" as any,
      }),
  ).toThrow("Unsupported API key algorithm");
});

test("a key from generateMlDsa44KeyPair stamps", async function () {
  const { generateMlDsa44KeyPair } = await import("@turnkey/crypto");
  const keyPair = await generateMlDsa44KeyPair();
  const stamper = new ApiKeyStamper({
    apiPublicKey: keyPair.publicKey,
    apiPrivateKey: keyPair.privateKey,
    algorithm: "API_KEY_CURVE_ML_DSA_44",
  });
  const messageToSign = "hello from TKHQ!";

  const decodedStamp = decodeStamp(
    (await stamper.stamp(messageToSign)).stampHeaderValue,
  );
  const generatedPublicKey = Buffer.from(keyPair.publicKey, "hex");
  expect(decodedStamp["publicKey"]).toBe(
    createHash("sha256").update(generatedPublicKey).digest("hex"),
  );
  expect(
    ml_dsa44.verify(
      Buffer.from(decodedStamp["signature"], "base64url"),
      new TextEncoder().encode(messageToSign),
      generatedPublicKey,
    ),
  ).toBe(true);
});
