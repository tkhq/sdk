/// <reference lib="dom" />
// Turnkey-specific cryptographic utilities
import { bs58check } from "@turnkey/encoding";
import { bs58 } from "@turnkey/encoding";
import {
  uint8ArrayToHexString,
  uint8ArrayFromHexString,
  hexToAscii,
} from "@turnkey/encoding";

import {
  PRODUCTION_NOTARIZER_SIGN_PUBLIC_KEY,
  PRODUCTION_ON_RAMP_CREDENTIALS_ENCRYPTION_PUBLIC_KEY,
  PRODUCTION_SIGNER_SIGN_PUBLIC_KEY,
  PRODUCTION_TLS_FETCHER_ENCRYPT_PUBLIC_KEY,
  PRODUCTION_TLS_FETCHER_SIGN_PUBLIC_KEY,
} from "./constants";
import {
  formatHpkeBuf,
  hpkeDecrypt,
  hpkeEncrypt,
  quorumKeyEncrypt,
} from "./hpke";
import { fromDerSignature, uncompressRawPublicKey } from "./p256";

import { p256 } from "@noble/curves/p256";
import { ed25519 } from "@noble/curves/ed25519";
import type { ProjPointType } from "@noble/curves/abstract/weierstrass";
import { sha256 } from "@noble/hashes/sha256";

interface DecryptExportBundleParams {
  exportBundle: string;
  organizationId: string;
  embeddedKey: string;
  dangerouslyOverrideSignerPublicKey?: string; // Optional override for signer key
  keyFormat?: "SOLANA" | "HEXADECIMAL";
  returnMnemonic: boolean;
}
interface EncryptPrivateKeyToBundleParams {
  privateKey: string;
  keyFormat: string;
  importBundle: string;
  userId: string;
  organizationId: string;
  dangerouslyOverrideSignerPublicKey?: string; // Optional override for signer key
}

interface EncryptWalletToBundleParams {
  mnemonic: string;
  importBundle: string;
  userId: string;
  organizationId: string;
  dangerouslyOverrideSignerPublicKey?: string; // Optional override for signer key
}

// Server-side format for activity fingerprints: the hash name, then the hex
// digest. Only SHA-256 is used today.
const ACTIVITY_FINGERPRINT_PREFIX = "sha256:";

export enum Enclave {
  NOTARIZER = "notarizer",
  SIGNER = "signer",
  EVM_PARSER = "evm-parser",
  TLS_FETCHER = "tls-fetcher",
  UMP = "ump",
}

/**
 * Decrypt an encrypted email auth/recovery or oauth credential bundle.
 *
 * @param {string} credentialBundle - The encrypted credential bundle.
 * @param {string} embeddedKey - The private key for decryption.
 * @returns {string} - The decrypted data or null if decryption fails.
 * @throws {Error} - If unable to decrypt the credential bundle
 */
export const decryptCredentialBundle = (
  credentialBundle: string,
  embeddedKey: string,
): string => {
  try {
    const bundleBytes = bs58check.decode(credentialBundle);
    if (bundleBytes.byteLength <= 33) {
      throw new Error(
        `Bundle size ${bundleBytes.byteLength} is too low. Expecting a compressed public key (33 bytes) and an encrypted credential.`,
      );
    }

    const compressedEncappedKeyBuf = bundleBytes.slice(0, 33);
    const ciphertextBuf = bundleBytes.slice(33);
    const encappedKeyBuf = uncompressRawPublicKey(compressedEncappedKeyBuf);
    const decryptedData = hpkeDecrypt({
      ciphertextBuf,
      encappedKeyBuf,
      receiverPriv: embeddedKey,
    });

    return uint8ArrayToHexString(decryptedData);
  } catch (error) {
    throw new Error(`"Error decrypting bundle:", ${error}`);
  }
};

/**
 * Decrypt an encrypted export bundle (such as a private key or wallet account bundle).
 *
 * This function verifies the enclave signature to ensure the authenticity of the encrypted data.
 * It uses HPKE (Hybrid Public Key Encryption) to decrypt the contents of the bundle and returns
 * either the decrypted mnemonic or the decrypted data in hexadecimal format, based on the
 * `returnMnemonic` flag.
 *
 * @param {DecryptExportBundleParams} params - An object containing the following properties:
 *   - exportBundle {string}: The encrypted export bundle in JSON format.
 *   - organizationId {string}: The expected organization ID to verify against the signed data.
 *   - embeddedKey {string}: The private key used for decrypting the data.
 *   - dangerouslyOverrideSignerPublicKey {string} [Optional]: Optionally override the default signer public key used for verifying the signature. This should only be done for testing
 *   - returnMnemonic {boolean}: If true, returns the decrypted data as a mnemonic string; otherwise, returns it in hexadecimal format.
 * @returns {Promise<string>} - A promise that resolves to the decrypted mnemonic or decrypted hexadecimal data.
 * @throws {Error} - If decryption or signature verification fails, throws an error with details.
 */
export const decryptExportBundle = async ({
  exportBundle,
  embeddedKey,
  organizationId,
  dangerouslyOverrideSignerPublicKey,
  keyFormat,
  returnMnemonic,
}: DecryptExportBundleParams): Promise<string> => {
  try {
    const parsedExportBundle = JSON.parse(exportBundle);
    const verified = await verifyEnclaveSignature(
      parsedExportBundle.enclaveQuorumPublic,
      parsedExportBundle.dataSignature,
      parsedExportBundle.data,
      dangerouslyOverrideSignerPublicKey,
    );
    if (!verified) {
      throw new Error(
        `failed to verify enclave signature: ${parsedExportBundle}`,
      );
    }

    const signedData = JSON.parse(
      new TextDecoder().decode(
        uint8ArrayFromHexString(parsedExportBundle.data),
      ),
    );

    if (
      !signedData.organizationId ||
      signedData.organizationId !== organizationId
    ) {
      throw new Error(
        `organization id does not match expected value. Expected: ${organizationId}. Found: ${signedData.organizationId}.`,
      );
    }
    if (!signedData.encappedPublic) {
      throw new Error('missing "encappedPublic" in bundle signed data');
    }

    const encappedKeyBuf = uint8ArrayFromHexString(signedData.encappedPublic);
    const ciphertextBuf = uint8ArrayFromHexString(signedData.ciphertext);
    const decryptedData = hpkeDecrypt({
      ciphertextBuf,
      encappedKeyBuf,
      receiverPriv: embeddedKey,
    });

    if (keyFormat === "SOLANA" && !returnMnemonic) {
      if (decryptedData.length !== 32) {
        throw new Error(
          `invalid private key length. Expected 32 bytes. Got ${decryptedData.length}.`,
        );
      }
      const publicKeyBytes = ed25519.getPublicKey(decryptedData);
      if (publicKeyBytes.length !== 32) {
        throw new Error(
          `invalid public key length. Expected 32 bytes. Got ${publicKeyBytes.length}.`,
        );
      }
      const concatenatedBytes = new Uint8Array(64);
      concatenatedBytes.set(decryptedData, 0);
      concatenatedBytes.set(publicKeyBytes, 32);
      return bs58.encode(concatenatedBytes);
    }

    const decryptedDataHex = uint8ArrayToHexString(decryptedData);
    return returnMnemonic ? hexToAscii(decryptedDataHex) : decryptedDataHex;
  } catch (error) {
    throw new Error(`Error decrypting bundle: ${error}`);
  }
};

interface StaticProperty {
  key: string;
  value: string;
}

interface EncryptSecretToBundleParams {
  plaintext: string;
  ingressTargetBundle: string;
  organizationId: string;
  /** The secret's name, as sent in ImportSecretParams.name. */
  name: string | undefined;
  /** The secret's static properties, in the order sent in ImportSecretParams.staticProperties. */
  staticProperties: StaticProperty[];
  dangerouslyOverrideSignerPublicKey?: string; // Optional override for signer key
}

interface DecryptSecretBundleParams {
  secretPayload: string;
  /** Hex-encoded ephemeral private key (e.g. from generateP256KeyPair). */
  embeddedPrivateKey: string;
  organizationId: string;
  dangerouslyOverrideSignerPublicKey?: string; // Optional override for signer key
}

const IMPORT_SECRETS_PURPOSE = "ENCRYPTED_INGRESS_PURPOSE_IMPORT_SECRETS";
const OAUTH2_AUTHENTICATE_PURPOSE =
  "ENCRYPTED_INGRESS_PURPOSE_OAUTH2_AUTHENTICATE";

/** A named request field bound into a ciphertext by {@link encodePurposeBinding}. */
export interface PurposeBindingField {
  key: string;
  value: string;
}

/**
 * Accumulates big-endian length prefixes and fields, then concatenates them into one purpose binding.
 */
class BindingEncoder {
  private readonly textEncoder = new TextEncoder();
  private readonly chunks: Uint8Array[] = [];
  private length = 0;

  /** Appends `u32be(len(value)) || value`, with `value` encoded as UTF-8. */
  field(value: string): this {
    const bytes = this.textEncoder.encode(value);
    return this.uint32(bytes.length).append(bytes);
  }

  /** Appends `value` as a big-endian u32. */
  uint32(value: number): this {
    if (!Number.isInteger(value) || value < 0 || value > 0xffffffff) {
      throw new Error("purpose binding field is longer than u32::MAX bytes");
    }
    const bytes = new Uint8Array(4);
    new DataView(bytes.buffer).setUint32(0, value, false);
    return this.append(bytes);
  }

  /** Returns the concatenated binding. */
  finish(): Uint8Array {
    const binding = new Uint8Array(this.length);
    let offset = 0;
    for (const chunk of this.chunks) {
      binding.set(chunk, offset);
      offset += chunk.length;
    }
    return binding;
  }

  private append(bytes: Uint8Array): this {
    this.chunks.push(bytes);
    this.length += bytes.length;
    return this;
  }
}

/**
 * Encodes the length-prefixed `purpose`, the field count, and each length-prefixed key and value, in order.
 *
 * Matches `turnkey_enclave_encrypt::purpose_binding::encode`. `purpose` is the `EncryptedIngressPurpose`
 * proto enum string name; ImportSecrets uses {@link importSecretsPurposeBinding} instead.
 *
 * @param {string} purpose - The `EncryptedIngressPurpose` proto enum string name.
 * @param {PurposeBindingField[]} fields - The bound request fields, in order.
 * @returns {Uint8Array} - The purpose binding.
 */
export const encodePurposeBinding = (
  purpose: string,
  fields: PurposeBindingField[],
): Uint8Array => {
  const encoder = new BindingEncoder().field(purpose).uint32(fields.length);
  fields.forEach(({ key, value }) => encoder.field(key).field(value));
  return encoder.finish();
};

/**
 * Encodes the AAD suffix that binds an `import_secrets` ciphertext to its name
 * and static properties, in order. A missing name encodes as the empty string.
 *
 * @param {string} name - The secret's name.
 * @param {StaticProperty[]} staticProperties - The secret's static properties, in order.
 * @returns {Uint8Array} - The purpose binding.
 */
export const importSecretsPurposeBinding = (
  name: string | undefined,
  staticProperties: StaticProperty[],
): Uint8Array => {
  const encoder = new BindingEncoder()
    .field(IMPORT_SECRETS_PURPOSE)
    .field(name ?? "")
    .uint32(staticProperties.length);
  staticProperties.forEach(({ key, value }) => encoder.field(key).field(value));
  return encoder.finish();
};

/**
 * Encodes the AAD suffix that binds an `oauth2_authenticate` ciphertext to its OAuth 2.0 credential ID,
 * the canonical lowercase hyphenated UUID sent in the activity.
 *
 * @param {string} oauth2CredentialId - The OAuth 2.0 credential ID.
 * @returns {Uint8Array} - The purpose binding.
 */
export const oauth2AuthenticatePurposeBinding = (
  oauth2CredentialId: string,
): Uint8Array =>
  encodePurposeBinding(OAUTH2_AUTHENTICATE_PURPOSE, [
    { key: "oauth2_credential_id", value: oauth2CredentialId },
  ]);

/**
 * Encrypts a secret to an ingress target bundle returned by the
 * `init_import_secrets` activity, bound to the secret's name and static
 * properties.
 *
 * Verifies the signer enclave quorum key signature on the bundle and checks
 * the signed organization ID before trusting the embedded target public key,
 * then HPKE-encrypts the plaintext to that key. The `import_secrets` activity
 * must send the same name and static properties in the same order, with
 * `TRANSPORT_ENCRYPTION_SUITE_ENCLAVE_ENCRYPT_V2`.
 *
 * @param {EncryptSecretToBundleParams} params - An object containing the following properties:
 *   - plaintext {string}: The secret material to encrypt.
 *   - ingressTargetBundle {string}: A JSON-encoded ServerTargetMsg entry from InitImportSecretsResult.enclaveTargetMessages.
 *   - organizationId {string}: The expected organization ID to verify against the signed data.
 *   - name {string}: The secret's name.
 *   - staticProperties {StaticProperty[]}: The secret's static properties, in order.
 *   - dangerouslyOverrideSignerPublicKey {string} [Optional]: Override the default signer public key for verification. Testing only.
 * @returns {Promise<{secretPayload: string; targetPublicKey: string}>} - The encryption-suite payload for ImportSecretParams.secretPayload and the verified target public key.
 * @throws {Error} - If signature verification or validation fails.
 */
export const encryptSecretToBundle = async ({
  plaintext,
  ingressTargetBundle,
  organizationId,
  name,
  staticProperties,
  dangerouslyOverrideSignerPublicKey,
}: EncryptSecretToBundleParams): Promise<{
  secretPayload: string;
  targetPublicKey: string;
}> => {
  const parsedBundle = JSON.parse(ingressTargetBundle);
  const verified = await verifyEnclaveSignature(
    parsedBundle.enclaveQuorumPublic,
    parsedBundle.dataSignature,
    parsedBundle.data,
    dangerouslyOverrideSignerPublicKey,
  );
  if (!verified) {
    throw new Error(
      `failed to verify enclave signature on ingress target bundle`,
    );
  }

  const signedData = JSON.parse(
    new TextDecoder().decode(uint8ArrayFromHexString(parsedBundle.data)),
  );

  if (
    !signedData.organizationId ||
    signedData.organizationId !== organizationId
  ) {
    throw new Error(
      `organization id does not match expected value. Expected: ${organizationId}. Found: ${signedData.organizationId}.`,
    );
  }
  if (!signedData.targetPublic) {
    throw new Error('missing "targetPublic" in bundle signed data');
  }

  const plainTextBuf = new TextEncoder().encode(plaintext);
  const targetKeyBuf = uint8ArrayFromHexString(signedData.targetPublic);
  const encrypted = hpkeEncrypt({
    plainTextBuf,
    targetKeyBuf,
    purposeBinding: importSecretsPurposeBinding(name, staticProperties),
  });

  return {
    secretPayload: formatHpkeBuf(encrypted),
    targetPublicKey: signedData.targetPublic,
  };
};

/**
 * The confidential `oauth2_authenticate` inputs encrypted to the TLS Fetcher.
 * `organizationId`, `oauth2CredentialId`, `clientId`, and `provider` must match the
 * authenticating organization's OAuth 2.0 credential.
 */
export interface Oauth2AuthenticationBundle {
  organizationId: string;
  oauth2CredentialId: string;
  clientId: string;
  /** The OAuth 2.0 provider enum name, such as `OAUTH2_PROVIDER_X`. */
  provider: string;
  authCode: string;
  codeVerifier: string;
  redirectUri: string;
  /** The lowercase hex SHA-256 digest bound into the issued OIDC token. */
  nonce: string;
  /** Optionally receives the provider bearer token, encrypted to this uncompressed P-256 public key. */
  bearerTokenTargetPublicKey?: string | undefined;
}

interface EncryptOAuth2ToBundleParams {
  bundle: Oauth2AuthenticationBundle;
  /** The TLS Fetcher-signed target from `init_oauth2_authenticate`. */
  enclaveTargetMessage: string;
  dangerouslyOverrideTlsFetcherPublicKey?: string; // Optional override for TLS Fetcher signer key
}

/**
 * Encrypts OAuth 2.0 authentication inputs to the TLS Fetcher target returned by
 * `init_oauth2_authenticate`, bound to `bundle.oauth2CredentialId`.
 *
 * Verifies the TLS Fetcher quorum key signature on the target, checks that it was
 * signed for `bundle.organizationId` with no user, then HPKE-encrypts the inputs to the
 * target key. The init request must use `TRANSPORT_ENCRYPTION_SUITE_ENCLAVE_ENCRYPT_V2`,
 * and the `oauth2_authenticate` request must send the same credential ID.
 *
 * @param {EncryptOAuth2ToBundleParams} params - An object containing the following properties:
 *   - bundle {Oauth2AuthenticationBundle}: The OAuth 2.0 authentication inputs.
 *   - enclaveTargetMessage {string}: The TLS Fetcher-signed target from `init_oauth2_authenticate`.
 *   - dangerouslyOverrideTlsFetcherPublicKey {string} [Optional]: Override the default TLS Fetcher signer public key for verification. Testing only.
 * @returns {Promise<{encryptedMessage: string; targetPublicKey: string}>} - The `encryptedMessage` and `targetPublicKey` for `oauth2_authenticate`.
 * @throws {Error} - If signature verification or validation fails.
 */
export const encryptOauth2ToBundle = async ({
  bundle,
  enclaveTargetMessage,
  dangerouslyOverrideTlsFetcherPublicKey,
}: EncryptOAuth2ToBundleParams): Promise<{
  encryptedMessage: string;
  targetPublicKey: string;
}> => {
  const parsedTarget = JSON.parse(enclaveTargetMessage);
  const verified = await verifyEnclaveSignature(
    parsedTarget.enclaveQuorumPublic,
    parsedTarget.dataSignature,
    parsedTarget.data,
    dangerouslyOverrideTlsFetcherPublicKey ??
      PRODUCTION_TLS_FETCHER_SIGN_PUBLIC_KEY,
  );
  if (!verified) {
    throw new Error("failed to verify enclave signature on OAuth 2.0 target");
  }

  const signedData = JSON.parse(
    new TextDecoder().decode(uint8ArrayFromHexString(parsedTarget.data)),
  );
  if (
    !signedData.organizationId ||
    signedData.organizationId !== bundle.organizationId
  ) {
    throw new Error(
      `organization id does not match expected value. Expected: ${bundle.organizationId}. Found: ${signedData.organizationId}.`,
    );
  }
  if (signedData.userId) {
    throw new Error(
      `OAuth 2.0 target user id must be empty. Found: ${signedData.userId}.`,
    );
  }
  if (!signedData.targetPublic) {
    throw new Error('missing "targetPublic" in target signed data');
  }

  const plainTextBuf = new TextEncoder().encode(
    JSON.stringify({
      organization_id: bundle.organizationId,
      oauth2_credential_id: bundle.oauth2CredentialId,
      client_id: bundle.clientId,
      provider: bundle.provider,
      auth_code: bundle.authCode,
      code_verifier: bundle.codeVerifier,
      redirect_uri: bundle.redirectUri,
      nonce: bundle.nonce,
      ...(bundle.bearerTokenTargetPublicKey && {
        bearer_token_target_public_key: bundle.bearerTokenTargetPublicKey,
      }),
    }),
  );
  try {
    const encrypted = hpkeEncrypt({
      plainTextBuf,
      targetKeyBuf: uint8ArrayFromHexString(signedData.targetPublic),
      purposeBinding: oauth2AuthenticatePurposeBinding(
        bundle.oauth2CredentialId,
      ),
    });

    return {
      encryptedMessage: formatHpkeBuf(encrypted),
      targetPublicKey: signedData.targetPublic,
    };
  } finally {
    plainTextBuf.fill(0);
  }
};

/**
 * Decrypts one entry of ExportSecretsResult.secretPayloads (a JSON-encoded
 * ServerSendMsg) with the client-side ephemeral private key.
 *
 * Verifies the signer enclave quorum key signature and the signed
 * organization ID before decrypting.
 *
 * @param {DecryptSecretBundleParams} params - An object containing the following properties:
 *   - secretPayload {string}: One entry of ExportSecretsResult.secretPayloads.
 *   - embeddedPrivateKey {string}: The hex-encoded ephemeral private key the export was encrypted to.
 *   - organizationId {string}: The expected organization ID to verify against the signed data.
 *   - dangerouslyOverrideSignerPublicKey {string} [Optional]: Override the default signer public key for verification. Testing only.
 * @returns {Promise<string>} - The decrypted secret.
 * @throws {Error} - If decryption or signature verification fails.
 */
export const decryptSecretBundle = async ({
  secretPayload,
  embeddedPrivateKey,
  organizationId,
  dangerouslyOverrideSignerPublicKey,
}: DecryptSecretBundleParams): Promise<string> => {
  const parsedPayload = JSON.parse(secretPayload);
  const verified = await verifyEnclaveSignature(
    parsedPayload.enclaveQuorumPublic,
    parsedPayload.dataSignature,
    parsedPayload.data,
    dangerouslyOverrideSignerPublicKey,
  );
  if (!verified) {
    throw new Error(`failed to verify enclave signature on secret payload`);
  }

  const signedData = JSON.parse(
    new TextDecoder().decode(uint8ArrayFromHexString(parsedPayload.data)),
  );

  if (
    !signedData.organizationId ||
    signedData.organizationId !== organizationId
  ) {
    throw new Error(
      `organization id does not match expected value. Expected: ${organizationId}. Found: ${signedData.organizationId}.`,
    );
  }
  if (!signedData.encappedPublic) {
    throw new Error('missing "encappedPublic" in payload signed data');
  }

  const decryptedData = hpkeDecrypt({
    ciphertextBuf: uint8ArrayFromHexString(signedData.ciphertext),
    encappedKeyBuf: uint8ArrayFromHexString(signedData.encappedPublic),
    receiverPriv: embeddedPrivateKey,
  });

  return new TextDecoder().decode(decryptedData);
};

/**
 * Computes the activity fingerprint for a Turnkey request body.
 *
 * The fingerprint is how the server identifies an activity independently of
 * who submitted it, so any party holding the exact request bytes can derive
 * it locally — to look up an activity they did not submit, or to check that
 * co-signers of a consensus activity are all voting on the same bytes.
 *
 * Byte-sensitive by design: the digest is taken over `requestBody` as given,
 * so a re-serialized body (different key order or whitespace) yields a
 * different fingerprint and, server-side, a different activity.
 *
 * @param {string} requestBody - The exact serialized request body that is (or was) submitted.
 * @returns {string} - The fingerprint, formatted as "sha256:<hex digest>".
 */
export const computeActivityFingerprint = (requestBody: string): string => {
  const digest = sha256(new TextEncoder().encode(requestBody));
  return `${ACTIVITY_FINGERPRINT_PREFIX}${uint8ArrayToHexString(digest)}`;
};

/**
 * Verifies a signature from a Turnkey stamp using ECDSA and SHA-256.
 *
 * @param {string} publicKey - The public key of the authenticator (e.g. WebAuthn or P256 API key).
 * @param {string} signature - The ECDSA signature in DER format.
 * @param {string} signedData - The data that was signed (e.g. JSON-stringified Turnkey request body).
 * @returns {Promise<boolean>} - Returns true if the signature is valid, otherwise throws an error.
 *
 * @example
 *
 * const stampedRequest = await turnkeyClient.stampGetWhoami(...);
 * const decodedStampContents = atob(stampedRequest.stamp.stampHeaderValue);
 * const parsedStampContents = JSON.parse(decodedStampContents);
 * const signature = parsedStampContents.signature;
 *
 * await verifyStampSignature(publicKey, signature, stampedRequest.body)
 */
export const verifyStampSignature = async (
  publicKey: string,
  signature: string,
  signedData: string,
): Promise<boolean> => {
  const publicKeyBuffer = uint8ArrayFromHexString(publicKey);
  const loadedPublicKey = loadPublicKey(publicKeyBuffer);
  if (!loadedPublicKey) {
    throw new Error("failed to load public key");
  }

  // Convert the ASN.1 DER-encoded signature for verification
  const publicSignatureBuf = fromDerSignature(signature);
  const signedDataBuf = new TextEncoder().encode(signedData);
  const hashedData = sha256(signedDataBuf);

  return p256.verify(publicSignatureBuf, hashedData, loadedPublicKey.toHex());
};

/**
 * Verifies a signature from a Turnkey enclave using ECDSA and SHA-256.
 *
 * @param {string} enclaveQuorumPublic - The public key of the enclave signer.
 * @param {string} publicSignature - The ECDSA signature in DER format.
 * @param {string} signedData - The data that was signed.
 * @param {Environment} dangerouslyOverrideSignerPublicKey - (optional) an enum (PROD or PREPROD) to verify against the correct signer enclave key.
 * @returns {Promise<boolean>} - Returns true if the signature is valid, otherwise throws an error.
 */
const verifyEnclaveSignature = async (
  enclaveQuorumPublic: string,
  publicSignature: string,
  signedData: string,
  dangerouslyOverrideSignerPublicKey?: string,
): Promise<boolean> => {
  const expectedSignerPublicKey =
    dangerouslyOverrideSignerPublicKey || PRODUCTION_SIGNER_SIGN_PUBLIC_KEY;
  if (enclaveQuorumPublic != expectedSignerPublicKey) {
    throw new Error(
      `expected signer key ${
        dangerouslyOverrideSignerPublicKey ?? PRODUCTION_SIGNER_SIGN_PUBLIC_KEY
      } does not match signer key from bundle: ${enclaveQuorumPublic}`,
    );
  }

  const encryptionQuorumPublicBuf = new Uint8Array(
    uint8ArrayFromHexString(enclaveQuorumPublic),
  );
  const quorumKey = loadPublicKey(encryptionQuorumPublicBuf);
  if (!quorumKey) {
    throw new Error("failed to load quorum key");
  }

  // Convert the ASN.1 DER-encoded signature for verification
  const publicSignatureBuf = fromDerSignature(publicSignature);
  const signedDataBuf = uint8ArrayFromHexString(signedData);
  const hashedData = sha256(signedDataBuf);

  return p256.verify(publicSignatureBuf, hashedData, quorumKey.toHex());
};

/**
 * Loads an ECDSA public key from a raw format for signature verification.
 *
 * @param {Uint8Array} publicKey - The raw P-256 public key bytes.
 * @returns {ProjPointType<bigint>} - The parsed ECDSA public key.
 * @throws {Error} - If the public key is invalid.
 */
const loadPublicKey = (publicKey: Uint8Array): ProjPointType<bigint> => {
  return p256.ProjectivePoint.fromHex(uint8ArrayToHexString(publicKey));
};

/**
 * Decodes a private key based on the specified format.
 *
 * @param {string} privateKey - The private key to decode.
 * @param {string} keyFormat - The format of the private key (e.g., "SOLANA", "HEXADECIMAL").
 * @returns {Uint8Array} - The decoded private key.
 */
const decodeKey = (privateKey: string, keyFormat: any): Uint8Array => {
  switch (keyFormat) {
    case "SOLANA":
      const decodedKeyBytes = bs58.decode(privateKey);
      if (decodedKeyBytes.length !== 64) {
        throw new Error(
          `invalid key length. Expected 64 bytes. Got ${decodedKeyBytes.length}.`,
        );
      }
      return decodedKeyBytes.subarray(0, 32);
    case "HEXADECIMAL":
      if (privateKey.startsWith("0x")) {
        return uint8ArrayFromHexString(privateKey.slice(2));
      }
      return uint8ArrayFromHexString(privateKey);
    default:
      console.warn(
        `invalid key format: ${keyFormat}. Defaulting to HEXADECIMAL.`,
      );
      if (privateKey.startsWith("0x")) {
        return uint8ArrayFromHexString(privateKey.slice(2));
      }
      return uint8ArrayFromHexString(privateKey);
  }
};

/**
 * Encrypts a private key bundle using HPKE and verifies the enclave signature.
 *
 * @param {EncryptPrivateKeyToBundleParams} params - An object containing the private key, key format, bundle, user, and organization details. Optionally, you can override the default signer key (for testing purposes)
 * @returns {Promise<string>} - A promise that resolves to a JSON string representing the encrypted bundle.
 * @throws {Error} - If enclave signature verification or any other validation fails.
 */
export const encryptPrivateKeyToBundle = async ({
  privateKey,
  keyFormat,
  importBundle,
  userId,
  organizationId,
  dangerouslyOverrideSignerPublicKey,
}: EncryptPrivateKeyToBundleParams): Promise<string> => {
  const parsedImportBundle = JSON.parse(importBundle);
  const plainTextBuf = decodeKey(privateKey, keyFormat);
  const verified = await verifyEnclaveSignature(
    parsedImportBundle.enclaveQuorumPublic,
    parsedImportBundle.dataSignature,
    parsedImportBundle.data,
    dangerouslyOverrideSignerPublicKey,
  );
  if (!verified) {
    throw new Error(`failed to verify enclave signature: ${importBundle}`);
  }

  const signedData = JSON.parse(
    new TextDecoder().decode(uint8ArrayFromHexString(parsedImportBundle.data)),
  );

  if (
    !signedData.organizationId ||
    signedData.organizationId !== organizationId
  ) {
    throw new Error(
      `organization id does not match expected value. Expected: ${organizationId}. Found: ${signedData.organizationId}.`,
    );
  }
  if (!signedData.userId || signedData.userId !== userId) {
    throw new Error(
      `user id does not match expected value. Expected: ${userId}. Found: ${signedData.userId}.`,
    );
  }

  if (!signedData.targetPublic) {
    throw new Error('missing "targetPublic" in bundle signed data');
  }

  // Load target public key generated from enclave
  const targetKeyBuf = uint8ArrayFromHexString(signedData.targetPublic);
  const privateKeyBundle = hpkeEncrypt({ plainTextBuf, targetKeyBuf });
  return formatHpkeBuf(privateKeyBundle);
};

/**
  /**
   * Encrypts a mnemonic wallet bundle using HPKE and verifies the enclave signature.
   *
   * @param {EncryptWalletToBundleParams} params - An object containing the mnemonic, bundle, user, and organization details. Optionally, you can override the default signer key (for testing purposes).
   * @returns {Promise<string>} - A promise that resolves to a JSON string representing the encrypted wallet bundle.
   * @throws {Error} - If enclave signature verification or any other validation fails.
   */
export const encryptWalletToBundle = async ({
  mnemonic,
  importBundle,
  userId,
  organizationId,
  dangerouslyOverrideSignerPublicKey,
}: EncryptWalletToBundleParams): Promise<string> => {
  const parsedImportBundle = JSON.parse(importBundle);
  const plainTextBuf = new TextEncoder().encode(mnemonic);
  const verified = await verifyEnclaveSignature(
    parsedImportBundle.enclaveQuorumPublic,
    parsedImportBundle.dataSignature,
    parsedImportBundle.data,
    dangerouslyOverrideSignerPublicKey,
  );
  if (!verified) {
    throw new Error(`failed to verify enclave signature: ${importBundle}`);
  }

  const signedData = JSON.parse(
    new TextDecoder().decode(uint8ArrayFromHexString(parsedImportBundle.data)),
  );

  if (
    !signedData.organizationId ||
    signedData.organizationId !== organizationId
  ) {
    throw new Error(
      `organization id does not match expected value. Expected: ${organizationId}. Found: ${signedData.organizationId}.`,
    );
  }
  if (!signedData.userId || signedData.userId !== userId) {
    throw new Error(
      `user id does not match expected value. Expected: ${userId}. Found: ${signedData.userId}.`,
    );
  }

  if (!signedData.targetPublic) {
    throw new Error('missing "targetPublic" in bundle signed data');
  }

  // Load target public key generated from enclave
  const targetKeyBuf = uint8ArrayFromHexString(signedData.targetPublic);
  const privateKeyBundle = hpkeEncrypt({ plainTextBuf, targetKeyBuf });
  return formatHpkeBuf(privateKeyBundle);
};

/**
 * Verifies that a **session JWT** was signed by Turnkey’s
 * notarizer key (P-256 / ES256, compact 64-byte r‖s signature).
 *
 * How it works
 * ------------
 * 1.  Split the JWT into `header.payload.signature`.
 * 2.  **Double-hash** the string `"header.payload"`:
 *        `h1 = sha256(header.payload)`
 *        `msg = sha256(h1)`
 *     (The Rust signer feeds `h1` into `SigningKey::sign`, which hashes once
 *     more internally, yielding `msg`.)
 * 3.  Base64-URL-decode the signature (`r||s`, 64 bytes).
 * 4.  Import the notarizer public key (hex `04‖X‖Y` → `Uint8Array`).
 * 5.  Call `p256.verify(signature, msg, publicKey)`; noble treats the 32-byte
 *     `msg` as a pre-hashed digest and performs ECDSA verification.
 *
 * @param jwt   The session JWT to validate.
 * @param dangerouslyOverrideNotarizerPublicKey *(optional)* Hex-encoded
 *              uncompressed P-256 public key to verify against (use only in
 *              tests).  Defaults to the production notarizer key.
 * @returns `true` if the signature is valid for the given key, else `false`.
 * @throws  If the JWT is malformed.
 */
export const verifySessionJwtSignature = async (
  jwt: string,
  dangerouslyOverrideNotarizerPublicKey?: string,
): Promise<boolean> => {
  const notarizerKeyHex =
    dangerouslyOverrideNotarizerPublicKey ??
    PRODUCTION_NOTARIZER_SIGN_PUBLIC_KEY;

  /* 1. split JWT -------------------------------------------------------- */
  const [headerB64, payloadB64, signatureB64] = jwt.split(".");
  if (!signatureB64) throw new Error("invalid JWT: need 3 parts");
  const signingInput = `${headerB64}.${payloadB64}`;

  /* 2. sha256(sha256(header.payload)) ----------------------------------- */
  const h1 = sha256(new TextEncoder().encode(signingInput));
  const msgDigest = sha256(h1); // 32-byte Uint8Array

  /* 3. base64-url decode signature -------------------------------------- */
  const toB64 = (u: string) =>
    (u = u.replace(/-/g, "+").replace(/_/g, "/")).padEnd(
      u.length + ((4 - (u.length % 4)) % 4),
      "=",
    );
  const signature = Uint8Array.from(
    atob(toB64(signatureB64))
      .split("")
      .map((c) => c.charCodeAt(0)),
  ); // 64 bytes

  /* 4. load public key -------------------------------------------------- */
  const publicKey = uint8ArrayFromHexString(notarizerKeyHex);

  /* 5. verify ----------------------------------------------------------- */
  return p256.verify(signature, msgDigest, publicKey);
};

/** Decode an unpadded base64url string to raw bytes. */
const base64UrlToBytes = (b64url: string): Uint8Array => {
  const b64 = b64url
    .replace(/-/g, "+")
    .replace(/_/g, "/")
    .padEnd(b64url.length + ((4 - (b64url.length % 4)) % 4), "=");
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
};

export interface VerificationTokenClaims {
  id: string;
  verification_type: string;
  contact: string;
  organization_id: string;
  public_key: string;
  /**
   * Expiration as a millisecond-epoch string (NOT RFC 7519 NumericDate seconds).
   * Enforced by `verifyOtpVerificationToken` against the current clock.
   */
  exp: string;
}

const REQUIRED_VERIFICATION_TOKEN_CLAIMS = [
  "id",
  "verification_type",
  "contact",
  "organization_id",
  "public_key",
  "exp",
] as const satisfies readonly (keyof VerificationTokenClaims)[];

/**
 * Verify an OTP verification token JWT signature and return the decoded claims.
 *
 * OTP verification tokens are standard ES256 JWTs (unlike session JWTs which use
 * a custom double SHA-256 scheme). They are issued by the enclave OTP flow and
 * signed with the TLS fetcher signing key.
 *
 * This verifies the signature, the presence of the required claims, and that the
 * token has not expired (`exp` is a millisecond-epoch string, checked against
 * `Date.now()`).
 *
 * @param jwt - The OTP verification token JWT string to verify.
 * @param dangerouslyOverrideSignerPublicKey - Optional override for the P-256
 *              signing public key to verify against (use only in tests/preprod).
 *              Defaults to the production TLS fetcher signing key.
 * @returns The decoded JWT claims if the token is valid and unexpired.
 * @throws If the JWT is malformed, the signature is invalid, a required claim is
 *         missing, or the token has expired.
 */
export const verifyOtpVerificationToken = async (
  jwt: string,
  dangerouslyOverrideSignerPublicKey?: string,
): Promise<VerificationTokenClaims> => {
  const otpVerificationKeyHex =
    dangerouslyOverrideSignerPublicKey ??
    PRODUCTION_TLS_FETCHER_SIGN_PUBLIC_KEY;

  /* 1. split JWT + verify header (standard ES256 JWT) ------------------- */
  const parts = jwt.split(".");
  if (parts.length !== 3) throw new Error("invalid JWT: need 3 parts");
  const headerB64 = parts[0]!;
  const payloadB64 = parts[1]!;
  const signatureB64 = parts[2]!;
  const signingInput = `${headerB64}.${payloadB64}`;

  // Pin the algorithm/type so a token issued with a different `alg` (e.g. "none"
  // or "HS256") is rejected with a clear error rather than relying on the ES256
  // signature check to fail closed.
  const header = JSON.parse(
    new TextDecoder().decode(base64UrlToBytes(headerB64)),
  ) as { alg?: string; typ?: string };
  if (header.alg !== "ES256") {
    throw new Error(
      `OTP verification token has unsupported alg (expected 'ES256'): ${header.alg}`,
    );
  }
  if (header.typ !== "JWT") {
    throw new Error(
      `OTP verification token has unsupported typ (expected 'JWT'): ${header.typ}`,
    );
  }

  /* 2. sha256(header.payload) - standard ES256, single hash ------------- */
  const msgDigest = sha256(new TextEncoder().encode(signingInput)); // 32-byte Uint8Array

  /* 3. base64-url decode signature -------------------------------------- */
  const signature = base64UrlToBytes(signatureB64);

  /* 4. load signing public key (p256.verify accepts compressed or uncompressed) */
  const publicKey = uint8ArrayFromHexString(otpVerificationKeyHex);

  /* 5. verify ----------------------------------------------------------- */
  const isValid = p256.verify(signature, msgDigest, publicKey);
  if (!isValid) {
    throw new Error("OTP verification token signature is invalid");
  }

  /* 6. decode and validate claims --------------------------------------- */
  const payloadJson = new TextDecoder().decode(base64UrlToBytes(payloadB64));
  const claims = JSON.parse(payloadJson) as VerificationTokenClaims;

  for (const field of REQUIRED_VERIFICATION_TOKEN_CLAIMS) {
    if (!claims[field] || typeof claims[field] !== "string") {
      throw new Error(
        `OTP verification token missing required '${field}' claim`,
      );
    }
  }

  /* 7. enforce expiry (exp is a millisecond-epoch string) --------------- */
  const expMs = Number(claims.exp);
  if (!Number.isFinite(expMs)) {
    throw new Error("OTP verification token has an invalid 'exp' claim");
  }
  if (expMs < Date.now()) {
    throw new Error("OTP verification token has expired");
  }

  return claims;
};

/**
 * Encrypts a message to an uncompressed P256 public key
 * The function takes in standard strings and converts them
 * to Uint8Arrays to be used by the lower level quorumKeyEncrypt
 * function. More details about how the encryption works is described
 * in that function's documentation.
 *
 * @param targetPublicKeyUncompressed A hex string uncompressed public key to encrypt a message to
 * @param message A standard string message to encrypt, does not have to be hex encoded
 * @returns {Promise<Uint8Array>} A borsh serialized envelope with the encrypted message (more details found in quorumKeyEncrypt)
 */
export const encryptToEnclave = async (
  targetPublicKeyUncompressed: string,
  message: string,
): Promise<Uint8Array> => {
  return await quorumKeyEncrypt(
    uint8ArrayFromHexString(targetPublicKeyUncompressed),
    new TextEncoder().encode(message),
  );
};

/**
 * Encrypts an OTP code and a client public key to the target encryption key
 * provided by the enclave during initOtp. The resulting encrypted bundle is
 * sent to verifyOtpV2 so the enclave can decrypt it, verify the OTP code,
 * and issue a verification token bound to the client's public key.
 *
 * Verifies the enclave signature on the target bundle before encrypting.
 *
 * @param otpCode - The OTP code entered by the user.
 * @param otpEncryptionTargetBundle - The signed target encryption bundle returned from initOtp.
 * @param publicKey - Compressed hex public key to embed in the encrypted bundle.
 * @param dangerouslyOverrideSignerPublicKey - Optional override for the TLS fetcher signing key used to verify the bundle signature. Only use in test/preprod environments.
 * @returns A promise resolving to the encrypted OTP bundle string.
 */
export const encryptOtpCodeToBundle = async (
  otpCode: string,
  otpEncryptionTargetBundle: string,
  publicKey: string,
  dangerouslyOverrideSignerPublicKey?: string,
): Promise<string> => {
  const parsedBundle = JSON.parse(otpEncryptionTargetBundle);

  const verified = await verifyEnclaveSignature(
    parsedBundle.enclaveQuorumPublic,
    parsedBundle.dataSignature,
    parsedBundle.data,
    dangerouslyOverrideSignerPublicKey ??
      PRODUCTION_TLS_FETCHER_SIGN_PUBLIC_KEY,
  );
  if (!verified) {
    throw new Error(
      "OTP encryption target bundle signature verification failed",
    );
  }

  const signedData = JSON.parse(
    new TextDecoder().decode(uint8ArrayFromHexString(parsedBundle.data)),
  );
  const targetKeyBuf = uint8ArrayFromHexString(signedData.targetPublic);

  const plainTextBuf = new TextEncoder().encode(
    JSON.stringify({ otp_code: otpCode, public_key: publicKey }),
  );

  const encryptedBuf = hpkeEncrypt({ plainTextBuf, targetKeyBuf });
  return formatHpkeBuf(encryptedBuf);
};

/**
 * Helper function used specifically to encrypt a client secret to
 * TLS Fetchers quorum key. This is used for client_secret upload
 * when enabling authentication with an OAuth 2.0 provider
 *
 * @param client_secret The client secret issued by the OAuth 2.0 provider
 * @param dangerouslyOverrideTlsFetcherPublicKey *(optional)* Hex-encoded
 *              uncompressed P-256 public key to encrypt to (use only in
 *              tests/dev environment).  Defaults to the production TLS Fetcher key.
 * @returns {Promise<string>} A hex encoded borsh serialized envelope with the encrypted client
 *                            secret meant to be passed to the CreateOauth2Credential Activity
 */
export const encryptOauth2ClientSecret = async (
  client_secret: string,
  dangerouslyOverrideTlsFetcherPublicKey?: string,
): Promise<string> => {
  return uint8ArrayToHexString(
    await encryptToEnclave(
      dangerouslyOverrideTlsFetcherPublicKey ??
        PRODUCTION_TLS_FETCHER_ENCRYPT_PUBLIC_KEY,
      client_secret,
    ),
  );
};

/**
 * Helper function used specifically to encrypt your on ramp private/secret api keys
 * to the on ramp encryption public key. This is used before uploading your on ramp
 * credentials to Turnkey via the CreateFiatOnRampCredential activity
 *
 * @param secret The private/secret api key issued by the on ramp provider
 * @param dangerouslyOverrideOnRampEncryptionPublicKey *(optional)* Hex-encoded
 *              uncompressed P-256 public key to encrypt to (use only in
 *              tests/dev environment).  Defaults to the production on ramp encryption public key.
 * @returns {Promise<string>} A base58check encoded borsh serialized envelope with the encrypted secret
 *                            meant to be passed to the CreateFiatOnRampCredential activity
 */
export const encryptOnRampSecret = (
  secret: string,
  dangerouslyOverrideOnRampEncryptionPublicKey?: string,
): string => {
  return bs58check.encode(
    hpkeEncrypt({
      plainTextBuf: new TextEncoder().encode(secret),
      targetKeyBuf: uncompressRawPublicKey(
        uint8ArrayFromHexString(
          dangerouslyOverrideOnRampEncryptionPublicKey ??
            PRODUCTION_ON_RAMP_CREDENTIALS_ENCRYPTION_PUBLIC_KEY,
        ),
      ),
    }),
  );
};
