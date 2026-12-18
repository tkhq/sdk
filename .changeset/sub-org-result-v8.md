---
"@turnkey/core": patch
"@turnkey/sdk-server": patch
"@turnkey/sdk-browser": patch
"@turnkey/react-wallet-kit": patch
"@turnkey/react-native-wallet-kit": patch
---

Fix `createSubOrganization` resolving without `subOrganizationId` and `rootUserIds`. It submits `ACTIVITY_TYPE_CREATE_SUB_ORGANIZATION_V8` but read `createSubOrganizationResultV9`; it now reads `createSubOrganizationResultV8`, the result the API returns for V8. The sub-organization was always created; only the returned fields were missing.
