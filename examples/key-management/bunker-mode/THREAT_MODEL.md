# Bunker mode threat model

This document covers what the bunker in this example defends against, what it assumes, and what it leaves open. The [README](./README.md) explains how to run it.

## The idea in one paragraph

On most chains an address is a hash of a public key. The public key itself only appears once its owner signs something. If someone could turn public keys into private keys, every account that has signed would be at risk, while an account that has only ever received funds would not: there is no public key to attack, only a hash. Bunker mode keeps long-term holdings at such addresses and never signs with them until it's time to leave ([Drake, 2026](https://x.com/drakefjustin/status/2107837081313505768)).

## Assets

- Funds held at the bunker's EVM, Bitcoin and Solana accounts.
- The bunker wallet's seed. It is only decrypted inside Turnkey's secure enclaves, unless the root quorum exports it.
- The three root credentials that control the bunker sub-organization: two approvers and a backup.

## Adversaries

| ID  | Adversary            | Capability                                                                                                                                                                                                                                                                                                       |
| --- | -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A1  | Slow key recovery    | Recovers a private key from a public key in about a week. This is Drake's definition of a classical break ("fast private key recovery (e.g. in one week) on available hardware"), and the same timescale stands in for a slow quantum computer.                                                                  |
| A2  | Fast key recovery    | Recovers a key in minutes. Google Quantum AI estimates a future quantum computer could take about 18 to 23 minutes per run, or about 9 to 12 minutes for a machine primed in advance ([arXiv 2603.28846](https://arxiv.org/abs/2603.28846), section II). The simulation uses 5 minutes as an illustrative value. |
| A3  | Public key collector | Records every public key it can see today, to attack later with A1 or A2.                                                                                                                                                                                                                                        |
| A4  | Credential attacker  | Steals root credentials, or breaks them with A1 or A2. Turnkey API credentials use elliptic-curve signatures (P-256, secp256k1, ed25519).                                                                                                                                                                        |
| A5  | Curious third party  | Receives what you share in normal use: signatures for dapps, xpubs for watch-only tools, PSBTs.                                                                                                                                                                                                                  |

## Assumptions

1. **Hash functions hold.** Keccak-256, SHA-256 and RIPEMD-160 stay preimage resistant. Quantum computers speed up preimage search only quadratically (Grover), so hashed addresses keep a large security margin. If hash functions fall, bunker mode does nothing.
2. **The keys stay in the enclave.** Turnkey generates and uses the bunker's keys inside its secure enclaves and doesn't return private keys unless they are exported. The bunker's policies deny export to non-root users.
3. **Root credentials are independent.** In production the two approvers are different people on different devices, and the backup is stored offline. This demo keeps all three in `.bunker/` for convenience, which collapses that separation onto one machine.
4. **Nobody signs with a bunker account**, onchain or off, except for the exit.

## How a public key leaks, by chain

| Chain   | Leak                                                                        | When the key is revealed                                                                     | Bunker mitigation                                                                             | Test                                                                                           |
| ------- | --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| EVM     | Sending a transaction                                                       | Every signed transaction carries a recoverable signature                                     | Bunker accounts never send until the exit                                                     | `drained: EVM account that has sent a transaction`                                             |
| EVM     | Offchain signatures (EIP-191 messages, sign-in, EIP-712 permits and orders) | As soon as the signature is shared, even if nothing goes onchain                             | Never connect a bunker account to anything. The DENY policies block signing by non-root users | `drained: EVM account that only signed a permit`, `drained: EVM bunker that signed one permit` |
| EVM     | EIP-7702 authorization (for example, gas-sponsored batching)                | When the authorization is signed; it is published in the transaction that uses it            | Never delegate a bunker account before the exit                                               | `drained: EVM account set up for gas-sponsored batching`                                       |
| EVM     | Same key on another EVM chain                                               | One key controls the same address on every EVM chain, so a signature on any chain exposes it | Treat the account as burned on every chain after any signature                                | (not simulated)                                                                                |
| Bitcoin | Spending from the address                                                   | The spend's witness contains the public key, from the moment it reaches the mempool          | Receive only; the exit spends every UTXO in one transaction                                   | `drained: Bitcoin P2WPKH address that has spent`                                               |
| Bitcoin | Taproot (P2TR) output                                                       | Immediately: the address contains the output key                                             | Use P2WPKH only                                                                               | `drained: Bitcoin Taproot (P2TR) address that has only received funds`                         |
| Bitcoin | P2PK output                                                                 | Immediately: the script is the public key                                                    | Use P2WPKH only                                                                               | `drained: Bitcoin P2PK output (early-era coins)`                                               |
| Bitcoin | Shared xpub                                                                 | Every child public key under it, including unused addresses                                  | Never share the bunker wallet's xpubs. Turnkey's API doesn't return them                      | `drained: Fresh P2WPKH address under a shared xpub`                                            |
| Bitcoin | Spending some of an address's UTXOs                                         | The spend reveals the key; the UTXOs left behind sit under it                                | `btc:send` and `btc:sweep-exposed` spend every UTXO at an address                             | `drained: Bitcoin address that spent only some of its UTXOs`                                   |
| Bitcoin | A deposit to an address that already spent                                  | Exposed from the moment it arrives                                                           | `btc:scan` reports it; `btc:sweep-exposed` moves it to a fresh address                        | `drained: Bitcoin address that received a deposit after it spent`                              |
| Bitcoin | Signed messages (BIP-322), shared PSBTs, multisig co-signers                | When shared                                                                                  | Don't use these with a bunker                                                                 | (not simulated)                                                                                |
| Solana  | The address                                                                 | Immediately: a Solana address is its ed25519 public key                                      | None from fresh addresses. See "Solana" below                                                 | `drained: Solana account that has only received funds`                                         |
| Any     | Your own systems                                                            | If you log, store or share a bunker account's public key                                     | Treat public keys as sensitive: don't log, publish or share them                              | (not simulated)                                                                                |

The accounts that survive the simulation are the ones that have never signed: the two bunkers (`survives: EVM bunker that has only received funds`, `survives: Bitcoin P2WPKH bunker that has only received funds`) and, for Bitcoin operational wallets, a fresh change address and a fresh sweep destination (`survives: Bitcoin single-use change address`, `survives: Bitcoin fresh address that received a sweep of exposed addresses`). In each, the attacker sees the transaction that paid the account, but another key signed it.

## What the bunker stops

- **A1, A2 and A3 against funds at rest** on EVM and Bitcoin. There is no public key to recover.
- **One person signing.** Any action needs two of the three root users, so one approver can't sign anything. `pnpm test-lock` checks this, then has root users reject the test request, one at a time, until it closes, so it can't be approved later.
- **Later additions.** The DENY policies stop any non-root user added later from signing with, exporting, deleting or re-permissioning the bunker wallet. `pnpm status` flags any ALLOW policy, because an ALLOW could let a single root user act alone.
- **Leftovers at exit.** The exit moves everything in one transaction per chain, re-reading balances just before signing, and `pnpm status` flags funds that land at an exited address.
- **A lost credential.** With two of three, losing any one credential doesn't lock the funds. `BUNKER_APPROVERS` chooses which two act.

- **Long exposure in an operational Bitcoin wallet.** A wallet that signs regularly can't hide its spending keys, but it can keep them from guarding funds for long: each send empties the addresses it spends and puts change at a fresh address, and a sweep moves anything that lands at a spent address. Run `btc:scan` on a schedule. See [chains/bitcoin](./chains/bitcoin/README.md#operational-wallets).

## What it does not stop

- **Exiting reveals the key.** To leave, the bunker must sign, and that signature reveals its public key. See "The exit race".
- **Attacks on root credentials (A4).** Root quorum actions skip the policy engine, so whoever holds two of the three credentials controls the bunker. Those credentials are elliptic-curve keys, so the bunker's access path is not post-quantum. Keep them independent, and replace them if post-quantum credential types become available.
- **A break of the hash functions** (assumption 1).
- **Solana.** See below.
- **Smart contract accounts.** A Safe or ERC-4337 account's address isn't a public key, but its owners sign with their own keys, and those signatures land onchain. This example covers externally owned accounts only.

## The exit race

When the bunker signs its exit, an attacker who sees the transaction before it is final can try to recover the key and spend first. On Bitcoin that means a replacement with a higher fee: full replace-by-fee is the default in Bitcoin Core since version 28.0. The model in `src/attack/window.ts` compares how long the key is visible with how long a break takes:

| Exit                                            | Key visible before final                        | A1 (about a week) | A2 (minutes) |
| ----------------------------------------------- | ----------------------------------------------- | ----------------- | ------------ |
| Bitcoin, public mempool, next-block fee         | about 10 minutes, often more                    | safe              | at risk      |
| Bitcoin, private submission to a miner          | only to the miner, until the block is published | safe              | safe\*       |
| Ethereum mainnet, public mempool (illustrative) | about 12 seconds                                | safe              | safe         |

\* You trust the miner or relay not to use the key it sees before the block is published.

This model is deliberately simple. It ignores reorgs, block-builder and sequencer visibility, transactions that take longer than average to confirm, and the different timing on L2s (the example's EVM default is Base Sepolia, where Turnkey's sponsored send submits the exit). Its point is the order of magnitude: against a week-long break the exit is not the weak spot, and against a minutes-long break a public Bitcoin exit is. `BTC_BROADCAST=print` prints the signed exit so you can hand it to a private submission service instead of the public mempool.

After the exit, the old addresses' public keys are known for good, which is what "burned" means in this example. Anything left there or sent there later is exposed to every adversary above (`funds left at a burned address are at risk from any attacker`).

## Solana

A Solana address is its ed25519 public key, so there's nothing to hide. What this example does on Solana:

- **Holds the account in a seed-derived HD wallet.** Anza's announced plan for Solana lets a wallet derive post-quantum keys from its seed phrase and register them onchain with a signature from the current key, with phase 1 due by March 31, 2027 ([Anza](https://www.anza.xyz/blog/solanas-post-quantum-path-in-the-ai-era)). On Solana that signature reveals nothing new. This example doesn't derive or register post-quantum keys.
- **Locks signing behind the same two-of-three quorum**, so the account is controlled even though it isn't hidden.

Hash-based vault programs exist, such as the Solana Winternitz Vault, which Google Quantum AI's paper describes as an experimental feature ([arXiv 2603.28846](https://arxiv.org/abs/2603.28846), section VI), so this example doesn't use one.

## Residual risks

- **Some signatures can't be detected.** `pnpm status` checks onchain history (EVM nonce, including pending transactions, and delegation code; Bitcoin spends), but it can't know whether a bunker account signed something offchain, or signed a 7702 authorization that was published but rejected as invalid. Process is the only control: never use a bunker account for anything but holding.
- **Tokens the example doesn't list.** The EVM exit moves ETH and the tokens configured in `src/core/config.ts`; any other token stays at the burned address. The Solana exit moves SOL only.
- **Linking addresses to you.** `status`, `fund` and `exit` query public explorers and RPCs with the bunker's addresses, which reveals the addresses (not keys) to those services.
- **Pending requests.** A signing request stays open, and approvable, until enough root users approve or reject it. Send rejections one at a time and check the status after each: rejections sent at the same moment can leave a request open even when enough users rejected it. `test-lock` closes its own test requests this way, using the backup credential if needed. If a run is interrupted, reject any pending bunker request before doing anything else, and confirm its status is `ACTIVITY_STATUS_REJECTED`.
- **The simulation is a simulation.** The oracle "breaks" keys by looking them up, because every key in a scenario is registered with it up front. That is enough to test the question that matters here, whether the attacker can obtain a public key, but it says nothing about when a real break might happen.

## Test coverage

Run `pnpm test`. Each simulated row in the leak table names its test. The attack tests are in `test/attack.test.ts`, the policy set in `test/policies.test.ts`, the bunker's control checks in `test/controls.test.ts`, the approve and reject flows in `test/quorum.test.ts`, flag parsing in `test/cli.test.ts`, and each chain's exposure checks and transaction builders in `chains/<chain>/test/`. The Bitcoin operational rules (classification, fresh change, spending whole addresses, sweeps, merging per-address signatures, the policy) are in `chains/bitcoin/test/operational.test.ts`.
