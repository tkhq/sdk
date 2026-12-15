---
"@turnkey/react-wallet-kit": patch
"@turnkey/react-native-wallet-kit": patch
---

Fix a crash on startup when the Auth Proxy config has no enabled providers (for example, only a custom OIDC provider with email and SMS OTP turned off). The Auth Proxy omits `enabledProviders` from its response when the list is empty, which made `TurnkeyProvider` throw `Cannot read properties of undefined (reading 'includes')`. A missing list is now treated as empty.
