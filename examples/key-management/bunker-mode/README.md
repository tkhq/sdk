# Example: `bunker-mode`

This example shows how to keep long-term holdings in "bunker mode" with Turnkey: in fresh EVM, Bitcoin and Solana accounts that never sign anything until you decide to leave. For Bitcoin it also shows how a wallet that withdraws regularly can follow the same idea: spend each address completely, send change to a fresh address, and sweep anything left under a revealed key.

It is a DIY pattern for keeping public keys off the chain, built from standard Turnkey features: sub-organizations, root quorum, policies and transaction management. It reduces one specific risk. It does not make your funds post-quantum secure, and no fresh address can do that on its own.

See [THREAT_MODEL.md](./THREAT_MODEL.md) for what it defends against and what it doesn't.

## What bunker mode is

Most blockchain addresses are a hash of a public key. The public key only becomes visible when its owner signs something. Elliptic-curve signatures (ECDSA and Schnorr on secp256k1, and ed25519) are safe as long as nobody can derive a private key from a public key. A large enough quantum computer could, and some researchers argue a classical break could come sooner ([Drake](https://x.com/drakefjustin/status/2107837081313505768)). Others see no evidence of one: cryptographer Yehuda Lindell [wrote](https://x.com/LindellYehuda/status/2107999859219587309) that "to my understanding, there is no evidence whatsoever pointing to a break of decades old hardness assumptions like elliptic curve cryptography."

In October 2026, Ethereum researcher Justin Drake called on the industry to "calmly begin planning for 'bunker mode'": a controlled migration of assets to "fresh addresses, i.e. addresses whose pubkeys remain hidden behind a hash" ([post](https://x.com/drakefjustin/status/2107837081313505768)). Vitalik Buterin [responded](https://x.com/VitalikButerin/status/2107976296320106851) that he doesn't recommend anyone rush to move funds today, that keeping funds in addresses that haven't been used to make a transaction is a good idea if it isn't difficult, and to be careful about migrations. This example follows both: it is meant to be calm, slow and checkable.

No one has publicly shown a break of elliptic-curve cryptography. Treat bunker mode as an option for funds you don't need to move, not as an emergency.

> Not to be confused with Lido's "bunker mode", an unrelated withdrawal safety mode in Lido's staking protocol.

## How the example works

```text
your organization
└── bunker sub-organization (one per bunker)
    ├── root users: approver 1, approver 2, backup     root quorum threshold: 2
    ├── wallet "bunker" (its own seed)
    │   ├── EVM account        m/44'/60'/0'/0/0
    │   ├── Bitcoin P2WPKH     m/84'/1'/0'/0/0 (test networks) or m/84'/0'/0'/0/0
    │   └── Solana account     m/44'/501'/0'/0'
    └── DENY policies on that wallet
```

1. **Create** a sub-organization with three root users and a root quorum threshold of two, so any action needs two of them. It gets a new wallet with its own seed. Email, SMS and OTP login and email recovery are all disabled for it.
2. **Fund** it from your existing wallets. The source wallet signs and pays the fees. The bunker only receives, which reveals nothing.
3. **Leave it alone.** Never sign with a bunker account: no transactions, no messages, no permits, no dapp connections. `pnpm status` checks that no bunker account has revealed its key onchain and that the bunker's controls are intact. `pnpm test-lock` shows that one approver alone can't get a signature.
4. **Exit** when you need the funds, or once the chain supports post-quantum accounts. Two approvers approve one transaction per chain that moves everything to a new address. After that the old addresses are **burned**: their public keys are known for good, so they must never receive funds again.

### Why these choices

- **A new wallet per bunker**, not a new account in an existing wallet. It gives the bunker a clean wallet ID for policies, no shared history with accounts that sign, and its own seed, so nothing leaked from another wallet can reach it.
- **A dedicated sub-organization.** Its policies and users are separate from everything else, so a broad ALLOW policy elsewhere can't reach it.
- **Two of three root users.** Root quorum actions skip the policy engine, so the quorum is the real control. The third credential is a backup: with two of two, losing one credential would lock the funds for good.
- **DENY policies as a second layer.** They stop any non-root user added later from signing with, exporting, deleting or re-permissioning the bunker wallet. They are keyed on `wallet.id`, never on chain fields: a condition that can't be evaluated for an activity is skipped, so a DENY written against `eth.tx.to` would quietly not apply to Bitcoin, Solana or raw payload signing. See [`src/core/policies.ts`](./src/core/policies.ts).
- **No ALLOW policies.** An ALLOW policy can let a single root user act alone, so `status` and `test-lock` treat any ALLOW in the bunker as a problem.
- **Standard derivation paths.** The EVM and Bitcoin accounts use the standard BIP-44 and BIP-84 paths, whose last two levels are not hardened. That only matters if the account-level xpub is shared, which is one more reason never to share it.

## Bunker mode by chain

| Chain   | Address                                                                      | Bunker mode                                                                         | In this example                                                                                                 | Details                                      |
| ------- | ---------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| EVM     | Last 20 bytes of the Keccak-256 hash of the public key                       | Works, if the account never signs anything, onchain or off                          | Bunker: create, fund, check, exit                                                                               | [chains/evm](./chains/evm/README.md)         |
| Bitcoin | P2WPKH and P2PKH: a hash of the public key. Taproot and P2PK: the key itself | Works for P2WPKH and P2PKH addresses that have never spent. Not for Taproot or P2PK | Bunker, plus operational-wallet tools: exposure scan, sends with single-use change, sweeps of exposed addresses | [chains/bitcoin](./chains/bitcoin/README.md) |
| Solana  | The ed25519 public key                                                       | Doesn't work: the key is public from the start                                      | Same quorum and policies, for control rather than hiding                                                        | [chains/solana](./chains/solana/README.md)   |

The rule carries over to chains this example doesn't cover. Where the address is a hash of the key, as on Cosmos SDK chains and Sui, an address that has never signed hides its key. Where the address is the key, as on Stellar, Algorand and Polkadot, it doesn't.

## Layout

```text
bunker-mode/
├── src/core/        Turnkey plumbing shared by every chain: sub-organization, quorum, policies, controls, state, config
├── src/scripts/     the bunker commands (create-bunker, status, fund, test-lock, exit, attack-sim)
├── src/attack/      the offline attack simulation
├── chains/evm/      EVM transaction builders, exposure checks, exit
├── chains/bitcoin/  the same for Bitcoin, plus src/operational/ (btc:* commands)
├── chains/solana/   the same for Solana
└── test/            tests for the shared parts; each chain has its own test/
```

## Getting started

### 1/ Cloning the example

Make sure you have `Node.js` installed locally; we recommend using Node v18+.

```bash
$ git clone https://github.com/tkhq/sdk
$ cd sdk/
$ corepack enable  # Install `pnpm`
$ pnpm install -r  # Install dependencies
$ pnpm run build-all  # Compile source code
$ cd examples/key-management/bunker-mode/
```

### 2/ Setting up Turnkey

Follow the [Quickstart](https://docs.turnkey.com/get-started/quickstart) to get an organization ID and an API key pair. Use your top-level organization: the bunker is created as a sub-organization of it, and a sub-organization can't have sub-organizations of its own. Then:

```bash
$ cp .env.local.example .env.local
```

Fill in `API_PUBLIC_KEY`, `API_PRIVATE_KEY`, `BASE_URL` and `ORGANIZATION_ID`. To use `pnpm fund`, also set the source addresses and amounts. To use `pnpm exit`, set an exit address for each chain you exit (or limit the run with `--chains`). `.env.local.example` describes each value.

The EVM exit uses [gas sponsorship](https://docs.turnkey.com/features/transaction-management/broadcasting/gas-sponsorship). Enable it for your organization in the Turnkey dashboard.

Everything defaults to test networks: Base Sepolia, Bitcoin Signet and Solana Devnet. A mainnet needs `ALLOW_MAINNET=true` as well as the network setting, and the scripts print a warning when one is in use. Test funds: [Base Sepolia](https://docs.base.org/get-started/get-funds#testnet-base-sepolia), [Signet](https://en.bitcoin.it/wiki/Signet#Faucets), [Solana Devnet](https://faucet.solana.com).

### 3/ Running the scripts

| Command                  | What it does                                                                                                                                                                                                                    | Needs credentials |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| `pnpm attack-sim`        | Runs the attack simulation (below)                                                                                                                                                                                              | No                |
| `pnpm test`              | Runs the unit tests, including the attack scenarios                                                                                                                                                                             | No                |
| `pnpm create-bunker`     | Creates the bunker sub-organization, wallet and policies, and saves its details to `.bunker/`. Always creates all three accounts                                                                                                | Yes               |
| `pnpm status`            | Checks every bunker account onchain, and the bunker's quorum and policies. Exits with code 1 if something needs attention, so you can run it on a schedule                                                                      | Yes               |
| `pnpm fund`              | Sends funds from your source wallets to the bunker, after checking the bunker address is still unexposed                                                                                                                        | Yes               |
| `pnpm test-lock`         | Has approver 1 ask to sign a harmless message with each bunker account, shows that the request waits for a second approval, then has root users reject it one at a time until it closes. Refuses to run if a control is missing | Yes               |
| `pnpm exit`              | Break glass: two approvers move everything out, one transaction per chain. Refuses an exposed or non-P2WPKH destination unless `ALLOW_EXPOSED_DESTINATION=true`                                                                 | Yes               |
| `pnpm btc:scan`          | Bitcoin wallets that sign regularly: reports which addresses have revealed their key and how much they hold. Read-only. See [chains/bitcoin](./chains/bitcoin/README.md#operational-wallets)                                    | Yes               |
| `pnpm btc:send`          | Pays from a Bitcoin wallet, spending every UTXO at each chosen address and sending change to a fresh address                                                                                                                    | Yes               |
| `pnpm btc:sweep-exposed` | Moves everything held under revealed keys to a fresh address or a bunker                                                                                                                                                        | Yes               |
| `pnpm btc:policy`        | Prints a policy that limits an automation user to approved Bitcoin destinations, with a fee cap                                                                                                                                 | No                |

Flags:

- `--dry-run` (create-bunker, fund, test-lock, exit) prints the requests instead of sending them.
- `--chains evm,bitcoin,solana` (status, fund, test-lock, exit) limits a run to some chains.
- `--confirm EXIT` (exit) skips the typed confirmation, for scripted runs.

The `btc:*` commands take their own flags; see [chains/bitcoin](./chains/bitcoin/README.md#operational-wallets).

A typical run:

```bash
$ pnpm create-bunker
$ pnpm status       # EVM and Bitcoin: "public key: not revealed onchain"; Solana: "public by design"
$ pnpm fund
$ pnpm test-lock    # "PASS  waiting for a second approval; no signature produced", per chain
$ pnpm status
# ... later, when you need to leave:
$ pnpm exit --dry-run
$ pnpm exit
```

`.bunker/` (next to this README) holds the bunker's IDs and, in this demo, all three root API keys. It is gitignored. Keep it safe, and don't commit it. To keep more than one bunker, point `BUNKER_DIR` at a different folder for each, and keep those folders out of git too.

## The attack simulation

`pnpm attack-sim` simulates an attacker who can recover the private key for any public key it sees, the capability a large quantum computer or a classical break would give. The attacker only sees what is public: addresses, transactions, signatures handed to dapps, authorizations, shared xpubs. To prove a theft, it produces a signature that verifies for the target address.

Abridged output (the full run also prints each account's history, how the key was found, and the exit race):

```text
SAFE     [EVM] EVM bunker that has only received funds
DRAINED  [EVM] EVM account that has sent a transaction
DRAINED  [EVM] EVM account that only signed a permit
DRAINED  [EVM] EVM account that only signed in to a website
DRAINED  [EVM] EVM account set up for gas-sponsored batching
DRAINED  [EVM] EVM bunker that signed one permit
DRAINED  [EVM] EVM bunker after its exit sweep
SAFE     [Bitcoin] Bitcoin P2WPKH bunker that has only received funds
DRAINED  [Bitcoin] Bitcoin P2WPKH address that has spent
DRAINED  [Bitcoin] Bitcoin Taproot (P2TR) address that has only received funds
DRAINED  [Bitcoin] Bitcoin P2PK output (early-era coins)
DRAINED  [Bitcoin] Fresh P2WPKH address under a shared xpub
DRAINED  [Bitcoin] Bitcoin address that spent only some of its UTXOs
DRAINED  [Bitcoin] Bitcoin address that received a deposit after it spent
SAFE     [Bitcoin] Bitcoin single-use change address
SAFE     [Bitcoin] Bitcoin fresh address that received a sweep of exposed addresses
DRAINED  [Solana] Solana account that has only received funds
```

It also models the exit race: once the exit transaction reveals the key, can the attacker recover it and spend first? Against a break that takes about a week, no. Against a break that takes minutes, a Bitcoin exit through the public mempool is at risk, and private submission closes that window if you trust the miner. The simulation runs offline with locally generated keys; [THREAT_MODEL.md](./THREAT_MODEL.md) explains its limits.

## Exiting, and a red button

`pnpm exit` is the planned way out. For an emergency, you could instead wire a single "red button" that sweeps your everyday wallets _into_ a bunker. The sweep examples are a starting point: [`sweeper`](../../transaction-management/sweeper) (EVM tokens and ETH, optionally sponsored) and [`solana-sweeper`](../../transaction-management/solana-sweeper). Point their destination at your bunker addresses.

## Before using this for real funds

- **Give each root user their own credential on their own device**, such as a passkey or a hardware-backed API key, and store the backup offline. The demo's shared `.bunker/` folder is for convenience only.
- **Start small.** Move a small amount in and out on mainnet before moving anything large.
- **Run `pnpm status` on a schedule** and alert on a non-zero exit code. It queries public block explorers and RPCs with the bunker's addresses, which links those addresses to the machine running it (addresses, not keys).
- **Keep public keys private.** Don't log, publish or share bunker public keys or xpubs, in your own systems or with third parties.
- **Know how to act without one approver.** The scripts act as `bunker-approver-1` (proposes) and `bunker-approver-2` (approves). If one of those credentials is lost, set `BUNKER_APPROVERS=bunker-approver-1,bunker-backup` (or another pair) to act with the backup instead. Cancelling a request takes two rejections, sent one at a time; the proposer's own rejection counts.
- **Plan the exit before you need it.** Prepare fresh destination addresses (ideally a new bunker) and decide whether to submit Bitcoin exits privately.
- **Know the limits.** Access to the bunker still uses elliptic-curve credentials, and exiting reveals the bunker's keys (see [THREAT_MODEL.md](./THREAT_MODEL.md)). The pattern protects funds at rest; it is not a substitute for chains adopting post-quantum signatures.

## Further reading

- Justin Drake, [bunker mode post](https://x.com/drakefjustin/status/2107837081313505768) (October 2026), and Vitalik Buterin's [reply](https://x.com/VitalikButerin/status/2107976296320106851)
- Google Quantum AI et al., [Securing Elliptic Curve Cryptocurrencies against Quantum Vulnerabilities](https://arxiv.org/abs/2603.28846) (2026): when each Bitcoin, Ethereum and Solana address type reveals its public key
- Chaincode Labs, [Bitcoin and Quantum Computing: Current Status and Future Directions](https://chaincode.com/bitcoin-post-quantum.pdf) (2025)
- [BIP-360](https://github.com/bitcoin/bips/blob/master/bip-0360.mediawiki), a proposed Bitcoin output type without a key path
- ethereum.org, [Post-quantum cryptography on Ethereum](https://ethereum.org/roadmap/security/quantum-resistance/)
- Anza, [Securing Solana against a powerful quantum adversary](https://www.anza.xyz/blog/securing-solana-against-a-powerful-quantum-adversary) and [Solana's post-quantum path in the AI era](https://www.anza.xyz/blog/solanas-post-quantum-path-in-the-ai-era)
- Turnkey, [How Turnkey is preparing for AI and quantum threats to elliptic curve signatures](https://www.turnkey.com/blog/quantum-computing-bitcoin-security)
