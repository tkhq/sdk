---
"@turnkey/core": patch
---

Fixed an unexpected Face ID or Touch ID prompt on iOS when logging in or refreshing a session in apps that store their own biometric-protected keychain items. Applies to versions >= 10.0.0 of `react-native-keychain`.
