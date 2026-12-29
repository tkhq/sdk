---
"@turnkey/crypto": minor
---

Add `generateMlDsa44KeyPair`, which makes a post-quantum ML-DSA-44 API key. It returns the 32-byte seed as `privateKey` and the 1312-byte public key as `publicKey`, both in hex. Register the public key with `API_KEY_CURVE_ML_DSA_44`, then pass both to `ApiKeyStamper` with `algorithm: "API_KEY_CURVE_ML_DSA_44"`. Needs Node 20.19 or later.

This package now depends on `@noble/post-quantum`, which requires Node 20.19 or later. Package managers that enforce `engines`, such as Yarn 1, will not install it on older Node versions, even if you only use P-256 keys.
