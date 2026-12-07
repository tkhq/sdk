# Bunker mode on Solana

Part of the [bunker-mode example](../../README.md). This page explains why bunker mode can't hide a Solana key, and what the example does on Solana anyway.

## Why it doesn't work

A Solana address is its ed25519 public key. The key is public from the moment the address exists, so no fresh-address approach can hide it. `pnpm status` reports Solana accounts as "public by design".

## What the example still does

- **Two of three root users** must approve any signature, the same as on the other chains, so the account is controlled even though it isn't hidden.
- **The account lives in a seed-derived HD wallet.** That matters for Solana's announced migration path:
  - Anza's plan lets a wallet derive post-quantum keys from the seed phrase it already has and register them onchain with a signature from the current key, with phase 1 due by March 31, 2027 ([Anza, December 2026](https://www.anza.xyz/blog/solanas-post-quantum-path-in-the-ai-era)). On Solana that signature reveals nothing new.
  - Anza has also described letting a user prove knowledge of the seed behind an existing ed25519 account, to bind it to a new post-quantum key even after ed25519 signing is disabled ([Anza, April 2026](https://www.anza.xyz/blog/securing-solana-against-a-powerful-quantum-adversary)).

  Both depend on the key coming from a seed. Turnkey wallet accounts are derived from the wallet's seed; imported private keys are not. That is a reason to keep Solana holdings in HD wallet accounts. This example doesn't derive or register post-quantum keys.

## Exit

`pnpm exit` sends one transfer of the whole SOL balance minus the fee. The bunker pays its own fee: its key is already public, so there is nothing extra to protect. It skips the transfer if the balance is too small to open a new destination account (0.00089088 SOL). SPL tokens are not covered: the example moves SOL only.

The code is in [`src/solana.ts`](./src/solana.ts) and [`src/exit.ts`](./src/exit.ts).

## Hash-based vaults

Hash-based vault programs exist, such as the Solana Winternitz Vault, which Google Quantum AI's paper describes as an experimental feature ([arXiv 2603.28846](https://arxiv.org/abs/2603.28846), section VI). The `solana-winternitz` 0.1.x library that the vault was built on lacked a checksum and must not be used; versions 0.2.0 and 0.3.0 replace it with a new, incompatible scheme, and the library describes itself as unaudited ([solana-winternitz](https://github.com/blueshift-gg/solana-winternitz)). This example doesn't use one.
