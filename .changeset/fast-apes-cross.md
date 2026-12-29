---
"@turnkey/sdk-browser": minor
"@turnkey/sdk-server": minor
"@turnkey/sdk-types": minor
"@turnkey/core": minor
"@turnkey/http": minor
"@turnkey/react-wallet-kit": minor
"@turnkey/react-native-wallet-kit": minor
---

Sync generated clients and types with mono `main`.

**Breaking:** `getIpAllowlist` (on `@turnkey/http`, `@turnkey/sdk-browser`, `@turnkey/sdk-server`, and the core `httpClient`) now requires `allowlistType`. In the returned `allowlist`, `enforced` replaces `enabled`, and `onEvaluationError` is removed with no replacement.

Before:

```ts
const { allowlist } = await client.getIpAllowlist({ organizationId });
const isActive = allowlist.enabled;
```

After:

```ts
const { allowlist } = await client.getIpAllowlist({
  organizationId,
  allowlistType: "IP_ALLOWLIST_TYPE_ORGANIZATION",
});
const isActive = allowlist.enforced;
```

For an API key's allowlist, pass `allowlistType: "IP_ALLOWLIST_TYPE_API_KEY"` with its `publicKey`.
