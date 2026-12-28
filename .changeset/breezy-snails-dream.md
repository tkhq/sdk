---
"@turnkey/api-key-stamper": minor
"@turnkey/sdk-server": minor
"@turnkey/crypto": minor
---

Require Node 20.19 or later. `@turnkey/sdk-server` now supports ML-DSA-44 API keys: pass `stamperAlgorithm` to `Turnkey` or `apiClient()`. P-256 is still the default.
