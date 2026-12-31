---
"@turnkey/core": patch
---

Pass the requested public key into `sign` from `signWithApiKey`. Overlapping calls no longer leave `temporaryPublicKey` set, so later requests keep using the active session key.
