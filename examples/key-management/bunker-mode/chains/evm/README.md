# Bunker mode on EVM chains

Part of the [bunker-mode example](../../README.md). This page covers the EVM side: what an EVM bunker must avoid, how `status` checks it, and how the exit works. Setup and the shared commands are in the main README.

## Why it works

An EVM address is the last 20 bytes of the Keccak-256 hash of its public key. Until the account signs something, only that hash is public. Any ECDSA signature lets anyone recover the public key, so an account that has signed is no longer hidden.

## Rules for an EVM bunker

A bunker account must sign **nothing**:

- no transactions;
- no offchain signatures: [EIP-2612](https://eips.ethereum.org/EIPS/eip-2612) permits, [EIP-712](https://eips.ethereum.org/EIPS/eip-712) orders, [EIP-191](https://eips.ethereum.org/EIPS/eip-191) messages or [sign-in](https://eips.ethereum.org/EIPS/eip-4361) requests;
- no [EIP-7702](https://eips.ethereum.org/EIPS/eip-7702) authorizations, whose signatures are published in the transaction that uses them.

One key controls the same address on every EVM chain, so a signature on any chain exposes it everywhere. When you pick an exit destination, make sure it has never signed on any EVM chain.

## What `status` can and can't see

`pnpm status` reads the account's nonce (including pending transactions) and its code. A nonce above zero, or EIP-7702 delegation code (`0xef0100…`), means the key is exposed.

A nonce of zero and no delegation code prove only that the account has never had a transaction or a valid 7702 authorization processed on this chain. Offchain signatures, and 7702 authorizations that were published but rejected as invalid, leave nothing a tool can detect, so no tool can prove they never happened.

## Exit

`pnpm exit` sends one gas-sponsored batch from the bunker that moves the configured tokens and then the full ETH balance in a single transaction:

- **Tokens:** USDC by default; add others in [`src/core/config.ts`](../../src/core/config.ts). A batch holds up to 50 calls, so up to 49 tokens plus ETH. Tokens the example doesn't know about stay behind at the burned address, so list every token the bunker holds before you exit.
- **Gas:** the bunker needs no ETH. Turnkey's [gas sponsorship](https://docs.turnkey.com/features/transaction-management/broadcasting/gas-sponsorship) pays the fees, so the whole balance moves. Sponsorship uses an EIP-7702 authorization from the bunker, which is fine at exit time because the exit reveals the key anyway. Sponsorship has spend limits for the organization and for each sub-organization; if a limit is reached the exit fails, so check them before you need to exit.
- **Destination:** must not be the bunker and must not have revealed its key on this chain. A new bunker is the best destination.

After the exit the address is burned: `status` shows it as exposed and flags any funds that arrive there later.

The code is in [`src/evm.ts`](./src/evm.ts) (exposure checks and the sweep batch) and [`src/exit.ts`](./src/exit.ts) (the exit step).

## After bunker mode

Moving to a post-quantum account only helps once the old ECDSA key stops working everywhere it is accepted, including contracts that check signatures with `ecrecover`. No post-quantum EVM account is ready to recommend yet: the designs on offer are prototypes. Until there is one, a bunker keeps the key hidden in the meantime.
