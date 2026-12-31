import { beforeEach, describe, expect, it, jest } from "@jest/globals";

jest.mock(
  "@polyfills/window",
  () => {
    const values = new Map<string, string>();
    return {
      __esModule: true,
      default: {
        localStorage: {
          getItem: (key: string) => values.get(key) ?? null,
          setItem: (key: string, value: string) => values.set(key, value),
          removeItem: (key: string) => values.delete(key),
          clear: () => values.clear(),
        },
      },
    };
  },
  { virtual: true },
);
jest.mock("@utils", () => jest.requireActual("../utils"), { virtual: true });

import WindowWrapper from "@polyfills/window";
import { TurnkeyClient } from "../__clients__/core";
import { CrossPlatformApiKeyStamper } from "../__stampers__/api/base";
import { WebStorageManager } from "../__storage__/web/storage";

function sessionToken(publicKey: string): string {
  const payload = Buffer.from(
    JSON.stringify({
      exp: Math.floor(Date.now() / 1000) + 900,
      public_key: publicKey,
      session_type: "SESSION_TYPE_READ_WRITE",
      user_id: "user-id",
      organization_id: "org-id",
    }),
  ).toString("base64");
  return `header.${payload}.signature`;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function createKeyStore() {
  const keys = new Set<string>();
  const signGates = new Map<string, Promise<void>>();
  return {
    keys,
    hold(publicKey: string) {
      const gate = deferred<void>();
      signGates.set(publicKey, gate.promise);
      return gate;
    },
    createKeyPair: jest.fn(async () => {
      const publicKey = `key-${keys.size + 1}`;
      keys.add(publicKey);
      return publicKey;
    }),
    listKeyPairs: jest.fn(async () => [...keys]),
    deleteKeyPair: jest.fn(async (publicKey: string) => {
      keys.delete(publicKey);
    }),
    sign: jest.fn(async (_payload: string, publicKey: string) => {
      const gate = signGates.get(publicKey);
      if (gate) {
        await gate;
      }
      if (!keys.has(publicKey)) {
        throw new Error(`Key not found for publicKey: ${publicKey}`);
      }
      return `signature:${publicKey}`;
    }),
    stamp: jest.fn(async (_payload: string, publicKey: string) => {
      if (!keys.has(publicKey)) {
        throw new Error(`Key not found for publicKey: ${publicKey}`);
      }
      return {
        stampHeaderName: "X-Stamp",
        stampHeaderValue: Buffer.from(JSON.stringify({ publicKey })).toString(
          "base64url",
        ),
      };
    }),
  };
}

function createClient(keyStore: ReturnType<typeof createKeyStore>) {
  const storage = new WebStorageManager();
  const stamper = new CrossPlatformApiKeyStamper(storage);
  (stamper as any).stamper = keyStore;
  const client = new TurnkeyClient({ organizationId: "org-id" }, stamper);
  (client as any).storageManager = storage;
  (client as any).passkeyStamper = {};
  (client as any).walletManager = { stamper: { setProvider: jest.fn() } };
  return { client, stamper };
}

describe("signWithApiKey concurrency", () => {
  beforeEach(() => {
    WindowWrapper.localStorage.clear();
  });

  it("leaves the temporary key unset after overlapping calls", async () => {
    const keyStore = createKeyStore();
    const { client, stamper } = createClient(keyStore);
    const sessionKey = await client.createApiKeyPair();
    const signingKey = await client.createApiKeyPair();
    await client.storeSession({ sessionToken: sessionToken(sessionKey) });

    const firstGate = keyStore.hold(signingKey);
    const secondStarted = deferred<void>();
    const originalSign = keyStore.sign.getMockImplementation()!;
    let calls = 0;
    keyStore.sign.mockImplementation(async (payload, publicKey) => {
      calls += 1;
      if (calls === 2) {
        secondStarted.resolve();
      }
      return originalSign(payload, publicKey);
    });

    const first = client.signWithApiKey({
      message: "first",
      publicKey: signingKey,
    });
    const second = client.signWithApiKey({
      message: "second",
      publicKey: signingKey,
    });
    await secondStarted.promise;
    firstGate.resolve();

    await expect(first).resolves.toBe(`signature:${signingKey}`);
    await expect(second).resolves.toBe(`signature:${signingKey}`);
    expect(stamper.getTemporaryPublicKey()).toBeUndefined();

    const stamp = await stamper.stamp("{}");
    const stampedKey = JSON.parse(
      Buffer.from(stamp.stampHeaderValue, "base64url").toString("utf8"),
    ).publicKey;
    expect(stampedKey).toBe(sessionKey);
  });

  it("does not clear a temporary key that was already set", async () => {
    const keyStore = createKeyStore();
    const { client, stamper } = createClient(keyStore);
    const sessionKey = await client.createApiKeyPair();
    const temporaryKey = await client.createApiKeyPair();
    const signingKey = await client.createApiKeyPair();
    await client.storeSession({ sessionToken: sessionToken(sessionKey) });
    stamper.setTemporaryPublicKey(temporaryKey);

    await expect(
      client.signWithApiKey({ message: "message", publicKey: signingKey }),
    ).resolves.toBe(`signature:${signingKey}`);
    expect(stamper.getTemporaryPublicKey()).toBe(temporaryKey);
  });
});
