---
title: "API Key Stamper"
---

# @turnkey/api-key-stamper

[![npm](https://img.shields.io/npm/v/@turnkey/api-key-stamper?color=%234C48FF)](https://www.npmjs.com/package/@turnkey/api-key-stamper)

This package contains functions to stamp a Turnkey request. It is meant to be used with [`@turnkey/http`](https://www.npmjs.com/package/@turnkey/http)

Usage:

```ts
import { ApiKeyStamper } from "@turnkey/api-key-stamper";
import { TurnkeyClient } from "@turnkey/http";

const stamper = new ApiKeyStamper({
  apiPublicKey: "...",
  apiPrivateKey: "...",
});

const httpClient = new TurnkeyClient(
  { baseUrl: "https://api.turnkey.com" },
  stamper,
);
```

## ML-DSA-44 API keys

To stamp with a post-quantum ML-DSA-44 API key, set `algorithm`. The private key is the 32-byte seed in hex, and the public key is the 1312-byte public key in hex that you registered with Turnkey:

```ts
const stamper = new ApiKeyStamper({
  apiPublicKey: "...",
  apiPrivateKey: "...",
  algorithm: "API_KEY_CURVE_ML_DSA_44",
});
```

To make a new key, call `generateMlDsa44KeyPair()` from `@turnkey/crypto`. It returns `{ privateKey, publicKey }` in the same format.

Each stamp uses fresh randomness. ML-DSA-44 stamping needs Node 20.19 or later. In React Native, make sure a `crypto.getRandomValues` polyfill is installed.
