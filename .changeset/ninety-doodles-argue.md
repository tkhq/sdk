---
"@turnkey/api-key-stamper": minor
---

Add ML-DSA-44 API keys. Pass `algorithm: "API_KEY_CURVE_ML_DSA_44"` to `ApiKeyStamper` to stamp with a post-quantum key. P-256 is the default.

This package now depends on `@noble/post-quantum`, which requires Node 20.19 or later. Package managers that enforce `engines`, such as Yarn 1, will not install it on older Node versions, even if you only use P-256 keys.
