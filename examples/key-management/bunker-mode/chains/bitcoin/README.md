# Bunker mode on Bitcoin

Part of the [bunker-mode example](../../README.md). This page covers Bitcoin in two settings:

- **[Cold storage](#a-bitcoin-bunker):** a bunker address that only receives, until you exit. This uses the shared commands (`create-bunker`, `status`, `fund`, `test-lock`, `exit`).
- **[Operational wallets](#operational-wallets):** a wallet that signs regularly. Every spend reveals the spending address's key, but you can keep that exposure short: spend each address completely, send change to a fresh address, and sweep anything left under a revealed key. This uses the `btc:*` commands.

## Which addresses hide their key

| Address type                               | Key public?                                                     |
| ------------------------------------------ | --------------------------------------------------------------- |
| P2WPKH (`bc1q…`, `tb1q…` on test networks) | Only once the address spends: the key is in the spend's witness |
| P2PKH (`1…`)                               | Only once the address spends                                    |
| P2SH, P2WSH                                | The script, and the keys in it, appear once the address spends  |
| P2TR, Taproot (`bc1p…`)                    | **Always.** The address contains its (tweaked) public key       |
| P2PK (early-era coins)                     | **Always.** The output script is the public key                 |

**Don't use Taproot for a bunker.** Anyone who can recover a private key from a public key can spend a Taproot output through its key path, whatever its script tree holds ([BIP-341](https://github.com/bitcoin/bips/blob/master/bip-0341.mediawiki)). Google Quantum AI's paper gives the same advice: use SegWit addresses and refrain from Taproot ([arXiv 2603.28846](https://arxiv.org/abs/2603.28846), section III).

This example uses P2WPKH throughout.

## A Bitcoin bunker

- **Receive only.** Never reuse the address and never spend from it until you exit.
- **Don't share the bunker's xpubs** with watch-only services: an xpub reveals every child public key, including unused ones.
- **Keep the key out of offchain places too:** signed messages (BIP-322), shared PSBTs, multisig co-signer setups.
- **Exit:** `pnpm exit` spends every UTXO in one transaction to one P2WPKH output at a next-block fee, and refuses a destination that is not P2WPKH or has already spent. `BTC_BROADCAST=print` prints the signed transaction instead of broadcasting it, so you can submit it privately to a miner. See [THREAT_MODEL.md](../../THREAT_MODEL.md#the-exit-race) for why that can matter.

The code is in [`src/bitcoin.ts`](./src/bitcoin.ts) (address types, exposure checks, transaction builders) and [`src/cold/exit.ts`](./src/cold/exit.ts) (the exit step).

## Operational wallets

These commands work on any Turnkey HD wallet, not just a bunker. They sign as your existing API user (`API_PUBLIC_KEY` / `API_PRIVATE_KEY`), so your existing policies apply. Your code and your policies decide where funds go; the commands only build, check and submit transactions you confirm.

The rules they follow:

1. **Spend every UTXO at an address at once.** A spend reveals the address's key, and anything left there afterwards sits under a public key.
2. **Send change to a fresh address.** Each send creates a new wallet account at the next unused change path (`…/1/i`) and checks onchain that it is unused. Change never goes back to an address that has spent.
3. **Keep scanning.** Payers can keep sending to an address after it has spent. Anything that lands there is exposed, so scan from time to time and sweep it.

### Commands

| Command                                                                | What it does                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `pnpm btc:scan --wallet <walletId>`                                    | Lists the wallet's Bitcoin addresses on `BTC_NETWORK` and classifies each: **unused**, **receive-only** (key hidden), **spent** (key revealed) or **Taproot** (key in the address). Shows the balance held under revealed keys, including deposits that arrived after an address spent. Read-only. `--json` for machine-readable output                                                          |
| `pnpm btc:send --wallet <walletId> --to <address> --amount <sats>`     | Pays one recipient. Chooses whole addresses to spend (already-exposed ones first, then the fewest hidden ones), spends all their UTXOs, and sends the change to a new address. Refuses to pay one of the wallet's own used addresses                                                                                                                                                             |
| `pnpm btc:sweep-exposed --wallet <walletId>`                           | Moves every UTXO at addresses with revealed keys to one output: a new address in the same wallet, or `--to <address>` (for example a bunker address), which must be P2WPKH, unused and not one of the swept addresses. Up to 500 inputs per run; rerun for the rest (an address with more UTXOs than that is swept over several runs, which reveals nothing new since its key is already public) |
| `pnpm btc:policy --wallet <walletId> --user <userId> --to <address> …` | Prints a policy that lets an automation user sign only transactions whose every output goes to a listed address, with a fee cap. Doesn't create it. See [Restricting an automation user](#restricting-an-automation-user)                                                                                                                                                                        |

Flags:

- `--fee-rate <sat/vB>` sets the fee rate (default: the next-block estimate).
- `--max-fee <sats>` makes a send or sweep stop before signing if the fee would be higher, and sets the policy's fee cap (default 20,000 sats).
- `--dry-run` shows the plan without creating an address, signing or broadcasting.
- `--confirm SEND` or `--confirm SWEEP` skips the typed confirmation.

Environment:

- `BTC_NETWORK`: `signet` (default), `testnet4` or `mainnet`. Mainnet also needs `ALLOW_MAINNET=true`.
- `BTC_ORGANIZATION_ID`: the organization that holds the wallet, if it isn't `ORGANIZATION_ID` (for example a sub-organization).
- `BTC_BROADCAST=print`: print the signed transaction instead of broadcasting it.

How a send or sweep runs:

1. Scan the wallet and show the plan: which addresses are spent, the amounts and the fee.
2. Wait for your confirmation.
3. Create the fresh address, which is the only write before signing.
4. Re-read the chain and rebuild the transaction. A send stops if anything changed since the preview. A sweep moves whatever is at the exposed addresses now.
5. Sign once per input address. Turnkey signs only the inputs that belong to the `signWith` address, so a transaction spending three addresses takes three signing requests. The signed copies are merged and checked: every input signed, outputs unchanged.
6. Broadcast, or print with `BTC_BROADCAST=print`.

Limits:

- **Spending is P2WPKH only.** Exposed Taproot or P2PKH addresses with funds are reported by the scan but not moved; use your own tooling for those.
- If a signing request needs an approval under your policies, the command stops with the activity ID and broadcasts nothing. Approve it, then rerun.

The code is in [`src/operational/`](./src/operational): [`plan.ts`](./src/operational/plan.ts) holds the rules (classification, fresh paths, selection, building, merging signatures) with no network calls, and [`wallet.ts`](./src/operational/wallet.ts) does the Turnkey and chain I/O.

### Restricting an automation user

Turnkey's policy language can check each Bitcoin output: `bitcoin.tx.outputs` gives each output's `script_pubkey`, `address`, `address_type` and `value`, and `bitcoin.tx.fee` is the fee in sats ([policy language](https://docs.turnkey.com/features/policies/language), [Bitcoin policy examples](https://docs.turnkey.com/features/policies/examples/bitcoin)). `btc:policy` uses that:

```json
{
  "policyName": "Automation: Bitcoin only to approved destinations",
  "effect": "EFFECT_ALLOW",
  "consensus": "approvers.any(user, user.id == '<USER_ID>')",
  "condition": "wallet.id == '<WALLET_ID>' && bitcoin.tx.outputs.all(o, o.script_pubkey in ['<SCRIPT_1>', '<SCRIPT_2>']) && bitcoin.tx.fee <= 20000"
}
```

What it does and doesn't cover:

- **It matches scripts, not addresses.** A script is the same on every network, so the policy still holds if someone adds a testnet account on the same key.
- **It caps the fee,** so an allowed sweep can't burn the balance as fee.
- **It fails closed.** It's an ALLOW, and other activities have no `bitcoin.tx`, so it allows nothing else. Don't give the same user any other signing ALLOW, raw payloads included, or that ALLOW would bypass this one.
- **It can't say "any address in this wallet".** Policies see the signing account, not the wallet's other accounts. List the destinations instead: a bunker address, plus fresh addresses you created in advance for change and sweeps. Single-use change then means adding addresses before they are used, or updating the policy as you go.
- **Root users skip policies.** This limits a non-root automation user only.

Test it on a test network before relying on it: a PSBT paying an unlisted address should be refused, and one paying a listed address signed.

## Where Bitcoin is heading

Post-quantum Bitcoin needs a soft fork, and none is active.

- **Proposals in progress.** On December 3, 2026, nine Bitcoin developers, signing as individuals, said they intend to draft proposals by the end of January 2027 "for transacting safely on Bitcoin without relying solely on elliptic curve cryptography": a post-quantum signature scheme, its integration into Bitcoin Script, and at least one new output type ([joint statement](https://delvingbitcoin.org/t/joint-statement-on-post-quantum-signature-prioritization/3166)). Adoption would depend on Bitcoin's users, as with any proposal.
- **Earlier designs.** Two routes have been described:
  - Bitcoin adds a post-quantum signature opcode and later disables Taproot key-path spending; a Taproot output that already commits to a post-quantum script would then stay spendable ([Corallo, 2024](https://groups.google.com/g/bitcoindev/c/8O857bRSVV8/m/4cM-7pf4AgAJ); [Ruffing, 2025](https://eprint.iacr.org/2025/1307)).
  - Bitcoin adds a new output type with no key path ([BIP-360](https://github.com/bitcoin/bips/blob/master/bip-0360.mediawiki), Pay-to-Merkle-Root, a draft).
- **Migration pressure.** [BIP-361](https://github.com/bitcoin/bips/blob/master/bip-0361.mediawiki), a draft that is being debated, proposes a sunset that follows any post-quantum output type. About three years after it activates, sending to quantum-vulnerable outputs would stop. About two years after that, spending from them would be allowed only through a rescue method designed to resist quantum attacks. If something like it is adopted, coins in today's bunkers will need to move to a post-quantum output type, which is one more reason to plan the exit.
- **A last resort.** [QSB](https://github.com/avihu28/Quantum-Safe-Bitcoin-Transactions) (StarkWare, April 2026) shows hash-based transactions that need no soft fork. Its paper calls it a last-resort measure: each spend takes costly GPU work and direct submission to a miner.

Revisit this guidance when a post-quantum output type is adopted.
