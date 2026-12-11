---
"@turnkey/crypto": patch
---

Fix `toDerSignature` to emit minimal DER. It now strips leading zero bytes from `r` and `s` before it adds the `0x00` sign byte, so strict DER parsers accept signatures whose `r` or `s` starts with a zero byte.
