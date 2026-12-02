import { EthereumWallet, WalletStamper } from "..";
import { TurnkeyClient } from "@turnkey/http";
import { ApiKeyStamper } from "@turnkey/api-key-stamper";
import { Keypair } from "@solana/web3.js";
import { generatePrivateKey } from "viem/accounts";

import { MockSolanaWallet } from "./wallet-interfaces";

// Import necessary Jest functions
import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";

import { setupEthereumMock } from "./utils";

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Set ${name} to run this test`);
  }
  return value;
}

const BASE_URL = requireEnv("BASE_URL");
const ORGANIZATION_ID = requireEnv("ORGANIZATION_ID");

// Every test run should automatically clean up these ephemeral keys.
// In the case that something fails midway, they'll expire after 15 min (fallback).
const TEST_KEY_EXPIRATION_SECONDS = "900";

const solanaWallet = new MockSolanaWallet(Keypair.generate());
setupEthereumMock(generatePrivateKey());

const adminClient = new TurnkeyClient(
  { baseUrl: BASE_URL },
  new ApiKeyStamper({
    apiPublicKey: requireEnv("API_PUBLIC_KEY"),
    apiPrivateKey: requireEnv("API_PRIVATE_KEY"),
  }),
);

// This map is populated after both keys are added.
// To be used by `afterAll` (to know what to delete)
let registered: { userId: string; apiKeyIds: string[] } | undefined;

beforeAll(async () => {
  const { userId } = await adminClient.getWhoami({
    organizationId: ORGANIZATION_ID,
  });

  const suffix = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const { activity } = await adminClient.createApiKeys({
    type: "ACTIVITY_TYPE_CREATE_API_KEYS_V2",
    timestampMs: Date.now().toString(),
    organizationId: ORGANIZATION_ID,
    parameters: {
      userId,
      apiKeys: [
        {
          apiKeyName: `wallet-stamper-test-solana-${suffix}`,
          publicKey: await solanaWallet.getPublicKey(),
          curveType: "API_KEY_CURVE_ED25519",
          expirationSeconds: TEST_KEY_EXPIRATION_SECONDS,
        },
        {
          apiKeyName: `wallet-stamper-test-ethereum-${suffix}`,
          publicKey: await new EthereumWallet().getPublicKey(),
          curveType: "API_KEY_CURVE_SECP256K1",
          expirationSeconds: TEST_KEY_EXPIRATION_SECONDS,
        },
      ],
    },
  });

  const apiKeyIds = activity.result.createApiKeysResult?.apiKeyIds ?? [];
  if (
    activity.status !== "ACTIVITY_STATUS_COMPLETED" ||
    apiKeyIds.length !== 2
  ) {
    throw new Error(
      `Couldn't add the test keys: activity ${activity.id} is ${activity.status} and returned ${apiKeyIds.length} key(s)`,
    );
  }
  registered = { userId, apiKeyIds };
});

afterAll(async () => {
  if (!registered) return;

  await adminClient.deleteApiKeys({
    type: "ACTIVITY_TYPE_DELETE_API_KEYS",
    timestampMs: Date.now().toString(),
    organizationId: ORGANIZATION_ID,
    parameters: registered,
  });
});

describe("Wallet stamper tests", () => {
  it("Solana Wallet - Should list wallets using wallet to stamp the request", async () => {
    const walletStamper = new WalletStamper(solanaWallet);

    const client = new TurnkeyClient({ baseUrl: BASE_URL }, walletStamper);

    const { wallets } =
      (await client.getWallets({
        organizationId: ORGANIZATION_ID,
      })) ?? {};

    expect(wallets?.length).toBeGreaterThan(0);
  });

  it("Ethereum Wallet - Should create a read only session using wallet to stamp the request", async () => {
    const ethereumWallet = new EthereumWallet();
    const stamper = new WalletStamper(ethereumWallet);
    const client = new TurnkeyClient({ baseUrl: BASE_URL }, stamper);

    const session = await client.createReadOnlySession({
      organizationId: ORGANIZATION_ID,
      type: "ACTIVITY_TYPE_CREATE_READ_ONLY_SESSION",
      timestampMs: Date.now().toString(),
      parameters: {},
    });

    expect(session).toBeDefined();
    expect(session.activity.status).toBe("ACTIVITY_STATUS_COMPLETED");
  });
});
