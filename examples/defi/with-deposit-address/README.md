# Example: `with-deposit-address`

Each customer gets permanent **deposit addresses**: one EVM address (the same on
every supported EVM chain) and one Solana address. Any supported stablecoin sent
to them, on any of those chains, is converted automatically into one settlement
asset (USDC on Base) with Turnkey Swap, cross-chain if needed, and swept to the
customer's **settlement wallet**, a separate wallet the platform can't touch.

The platform does this with a **non-root delegated user** whose only rights are
the policies the customer approved. It can only convert stablecoins at the
deposit addresses into USDC on Base and sweep that USDC to the customer's own
settlement wallet. Builds on [`with-swap`](../with-swap). For a version that
invests deposits in Earn vaults instead, see
[`with-earn-delegated`](../with-earn-delegated).

> **Mainnet only, real funds.** Turnkey Swap runs on mainnet. Use small amounts
> (about $10 is plenty).

## How it works

Each customer gets a sub-organization:

|                   | What it is                                                                                                                                                                        |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Root user         | The customer, and only the customer. Here a mock API key (`CUSTOMER_API_*`) stands in for the customer's own login                                                                |
| Deposit wallet    | The customer's deposit addresses. The platform can convert and sweep from here, within its policies. One EVM account (the same address on every EVM chain) and one Solana account |
| Settlement wallet | The customer's own wallet, where converted funds land. The platform can't sign from it. The same two account types                                                                |
| Delegated user    | The platform's API key (`DELEGATED_API_*`), **not** in the root quorum. Its policies are its only rights                                                                          |

The flow:

1. **`onboard-customer`** creates the sub-org with the settlement wallet (signed
   by the parent org). Signed by the customer's root key, it then creates the
   deposit wallet, the delegated user, and the delegated user's policies.
2. Stablecoins arrive at a deposit address, sent from anywhere (an exchange, a
   payer, another wallet).
3. **`watch`** (the platform, automated) sees the balance, converts it into USDC
   on Base, and sweeps the USDC to the settlement wallet. USDC on Base that
   arrives directly is swept without a swap.

### What the delegated user can do

Every policy is limited to the delegated user and signed from the deposit
wallet. There is deliberately no policy on the settlement wallet.

| Action                                | Limited to                                                                                                                                                                   |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Swap quote and execute (EVM)          | From any other supported stablecoin into USDC on Base only. No destination, so the output lands at the deposit wallet's own EVM address. Slippage at most `MAX_SLIPPAGE_BPS` |
| Swap quote and execute (Solana → EVM) | The same, and the output must go to the deposit wallet's own EVM address                                                                                                     |
| Transfer (the sweep)                  | USDC on Base, from the deposit wallet to the customer's settlement wallet only                                                                                               |

The Solana swap policies are separate on purpose. A swap from Solana to EVM has
to name a destination; if the EVM policies accepted Solana inputs, a Solana swap
could send its output to any EVM address. The EVM swap policies require that no
destination is named, so an EVM swap always delivers to the deposit wallet's
own address on the output chain. A swap execute doesn't repeat the signer check
because it's bound to a quote, and the quote policies already pin the signer to
the deposit wallet.

Converting first and sweeping second keeps the sweep policy to a single asset
and a single recipient. Everything the platform can move ends up as USDC on Base
in the customer's settlement wallet.

`pnpm validate-policies` shows the limits. It tries requests the policies must
deny (sending from the settlement wallet, even to itself; sweeping to any other
address; sweeping a stablecoin without converting it; swapping into a
non-stablecoin, or into a stablecoin other than USDC on Base; going over the
slippage cap; signing a swap from the settlement wallet; and sending Solana
swap output elsewhere), plus requests they must allow, on EVM and Solana.

### Supported assets

There are no contract addresses to maintain. The list is derived from Turnkey at
run time and printed by `onboard-customer` and `watch`: every asset
`listSupportedAssets` marks `stable` on the chains in `CHAINS`, minus
`EXCLUDED_CHAINS` and `EXCLUDED_SYMBOLS`.

Everything you might tune is in [`src/config.ts`](src/config.ts): the chains, the
exclusions (non-dollar stablecoins such as EURC, and Ethereum mainnet for gas
cost), the settlement asset, the minimum balance worth sweeping, slippage, the
polling intervals, how long to wait for a cross-chain swap, and the swap
features below.

The policies are a snapshot of the list. After you change the config, re-run
`pnpm onboard-customer` to update them, then restart the watcher.

### Fixed rate and fee sponsorship

On Enterprise plans, set `FIXED_RATE` and `FEE_SPONSORSHIP` in `config.ts` to
request [fixed-rate swaps](https://docs.turnkey.com/features/transaction-management/swap/fixed-rate)
(1:1 between stablecoins, before fees) and
[swap fee sponsorship](https://docs.turnkey.com/features/transaction-management/swap/fee-sponsorship).
Both are off
by default, and both must first be enabled on the parent org, which is billed
for them within its
[spend limits](https://docs.turnkey.com/features/transaction-management/swap/fee-sponsorship#set-the-spend-limit).
Not every route has fixed-rate coverage. When a swap can't use either feature
(no coverage, a limit reached, the feature not enabled), the watcher logs why
and quotes it again at the market rate, so conversions keep going. The policies
are the same either way.

## Prerequisites

- Gas sponsorship enabled for the parent org, within your plan's
  [spend limits](https://docs.turnkey.com/features/transaction-management/broadcasting/gas-sponsorship#spend-limits).
  Every swap and sweep here is sponsored, so the deposit addresses never need
  ETH or SOL.
- Optional: fixed-rate swaps and swap fee sponsorship enabled on the parent org
  (Enterprise), if you turn them on in `config.ts`.

## Setup

1. From the repo root, install and build the workspace packages:

   ```bash
   pnpm install -r
   pnpm run build-all
   ```

2. Copy `.env.local.example` to `.env.local` and fill in the parent org's API key
   and organization ID. The key doesn't need to be root; see
   [The parent org key](#the-parent-org-key).
3. Generate the mock customer's key pair:

   ```bash
   pnpm keygen customer
   ```

   It writes both halves straight into `.env.local` (making the file readable
   only by you) and prints only the public key, so the private key is never
   shown. It won't replace a key that's already set. The key isn't registered
   anywhere yet: `pnpm onboard-customer` adds it to the customer's sub-org.

   The customer key must be fresh, not in any other sub-org, because the scripts
   find the customer's sub-org by that key.

4. For the delegated user, either run `pnpm keygen delegated`, or paste in a
   delegated key you already use for demos, as long as it isn't attached to a
   user in the parent org.

You can also generate keys with the
[Turnkey CLI](https://github.com/tkhq/tkcli)
(`turnkey generate api-key --key-name <name> --organization <parent org ID>`),
which saves them to local files without registering them anywhere;
`--organization` is required but only stored as a label. Its private key file
holds the key followed by a curve suffix (`<hex>:p256`); only the hex part goes
in `.env.local`.

### The parent org key

The parent org's key does two things: it creates the customer's sub-org (in
`onboard-customer`), and every script uses it to look up the sub-org ID with
`getSubOrgIds`. Once the sub-org exists, the parent can read it but can't write
in it. Everything inside is signed by the customer's root key or the delegated
key.

So the parent key doesn't need to be root. A non-root user in the parent org
with only this policy can run every script here:

```json
{
  "policyName": "Allow the provisioning key to create sub-orgs",
  "effect": "EFFECT_ALLOW",
  "consensus": "approvers.any(user, user.id == '<PROVISIONER_USER_ID>')",
  "condition": "activity.resource == 'ORGANIZATION' && activity.action == 'CREATE'"
}
```

Reads such as `getSubOrgIds` need no policy. The user can't do anything else in
the parent org, and you can revoke it by deleting the user or its API key. A
root user creates this user and policy once, in the dashboard or through the
API. See
[access control policy examples](https://docs.turnkey.com/features/policies/examples/access-control).

## Run

```bash
pnpm keygen customer              # 0. once: the mock customer's key pair
pnpm onboard-customer             # 1. sub-org, deposit wallet, delegated user, policies (safe to re-run)
pnpm watch                        # 2. leave running: converts and sweeps whatever reaches a deposit address
#                                 # 3. in another terminal: send stablecoins to a deposit address
#                                 #    (printed by onboard-customer and status), e.g. USDT on Base,
#                                 #    USDT0 on Arbitrum, or USDC on Solana
pnpm status                       #    any time: addresses and balances (read-only)
pnpm validate-policies            # 4. what the delegated user can't do
```

Notes:

- `pnpm -s <script>` hides pnpm's own lines (the script echo).
- `pnpm watch --once` runs one pass.
- The watcher fails closed: after a failed swap or sweep it skips that asset
  until it restarts. A cross-chain swap still pending after `SWAP_WAIT_MINUTES`
  isn't a failure; once it settles, a later poll sweeps its output.
- `pnpm customer-send <amount> <asset> [to]` is signed by the customer and sends
  from the settlement wallet. Without `to` it sends to the deposit wallet, a
  quick way to show a deposit arriving if the settlement wallet is already
  funded. With `to`, it's how the customer pays out.
- Every request counts toward your plan's
  [rate limits](https://docs.turnkey.com/reference/rate-limits). Tune
  `POLL_SECONDS` (between watcher passes, one balance read per chain),
  `STATUS_POLL_SECONDS` (between status checks while a swap or sweep settles)
  and `CHAINS` in `config.ts` to stay within them.

## What this does and doesn't guarantee

The policies guarantee that the platform's key can only convert stablecoins at
the customer's deposit addresses into USDC on Base and sweep that USDC to the
customer's settlement wallet. It can't send funds anywhere else, sign raw
payloads, or touch the settlement wallet.

They don't remove these risks:

- **Swap settlement.** Swaps are routed through a third-party provider. A
  cross-chain swap that fails refunds to the origin chain, which can take time.
- **Depeg and price.** Without fixed rate, each conversion is at the market rate
  and costs fees and up to `MAX_SLIPPAGE_BPS` of slippage. If fee sponsorship or
  fixed rate is enabled on the parent org, those costs are billed to the parent
  within its spend limits: one total cap, and one cap that applies to every
  sub-org.
- **Unsupported assets.** Anything sent to a deposit address that isn't on the
  accepted list (a non-stablecoin, a token on an excluded chain) stays there.
  The platform can't move it; the customer can, with their root key.
- **The platform key.** In production, keep it in a KMS or HSM, monitor its
  activity, and set the spend limits to match expected volume.

## Key custody and cleanup

`CUSTOMER_API_PRIVATE_KEY` is the only root of the demo sub-org, so whoever holds
it controls those funds. It lives only in your `.env.local`. A platform holding
the customer's root key is a shortcut for this demo; in production, the
customer's own credential (their login or passkey) is the root, and the platform
never holds it.

The parent org has no rights in the sub-org, and the delegated key is limited to
the policies above.

To clean up: stop the watcher, send the funds to an address you control with
`pnpm customer-send <amount> USDC-base <address>`, then delete the delegated
user in the dashboard.

## Production notes

- **Trigger from webhooks, not polling.** Rate limits are shared by the parent
  org and all its sub-orgs, so polling every customer's addresses doesn't
  scale. A real platform would use Turnkey's balance webhooks
  (`BALANCE_CONFIRMED_UPDATES`), registered once on the parent org, to react to
  deposits across every customer sub-org.
- **Settle somewhere else.** The sweep recipient is a policy value. To settle to
  the customer's exchange account or a bank off-ramp address instead of a
  wallet in the sub-org, have the customer approve that address in the sweep
  policy at onboarding.
- **One customer here.** The scripts find the sub-org by the customer's public
  key. A platform keeps its own mapping from customer to sub-org.
