// Note: consider these keys as test-only. Do not use in production settings.
// For our purposes, we use these as ephemeral (temporary) keys just for some of
// the unit tests in this repo. Again, do not use as long-lived credentials.

// Solana keys
export const SOLANA_PRIVATE_KEY = Uint8Array.from([
  211, 210, 189, 88, 227, 24, 212, 180, 118, 221, 163, 26, 10, 113, 98, 68, 251,
  128, 66, 133, 33, 72, 32, 199, 174, 34, 92, 252, 55, 89, 116, 49, 20, 121,
  240, 144, 55, 152, 6, 126, 192, 16, 88, 199, 71, 154, 99, 176, 97, 136, 104,
  215, 241, 127, 52, 227, 16, 2, 34, 191, 212, 5, 246, 127,
]);

export const SOLANA_PUBLIC_KEY_DECODED =
  "1479f0903798067ec01058c7479a63b0618868d7f17f34e3100222bfd405f67f";

// Ethereum keys
export const ETHEREUM_PRIVATE_KEY =
  "0x2396567365fbb1d936f80412ed0fe36d0ef3d99321322c6bfadde9ffbf79b6c3";

export const EXPECTED_COMPRESSED_PUBLIC_KEY =
  "02e5bcaaee8ed71402301af55cb1b3c8ab775d972572f227cf93584db181b7118d";

// Expected signatures over the message `"MESSAGE"`
export const EXPECTED_SIGNATURE =
  "0x7c2146540d271994379935719f7b62379b1195ccecc6d72ecb1260350885574d533bab33b8aa8c06831023cf71b26525e18375fe496ee4ccbdd63658e44245981c";
export const EXPECTED_DER_SIGNATURE =
  "304402207c2146540d271994379935719f7b62379b1195ccecc6d72ecb1260350885574d0220533bab33b8aa8c06831023cf71b26525e18375fe496ee4ccbdd63658e4424598";
