# Example: `with-address-screening`

This example screens a recipient address **before** a Turnkey wallet signs a transfer to it. If the screen says the address shouldn't be paid, nothing is signed.

The screen comes from [OnchainCheck](https://onchaincheck.dev) through the open-source [`token-safety-check`](https://www.npmjs.com/package/token-safety-check) client. For a Base address it checks:

- the OFAC SDN list (a match is `block`)
- what the address is (wallet or contract, exchange or verified contract name, known mixers and fake claim contracts)
- wallet age, its first funder, and recent large transfers, with the funder and counterparties screened too

It answers `ok`, `caution` or `block` with plain reasons. The signing itself is ordinary [`@turnkey/viem`](https://www.npmjs.com/package/@turnkey/viem), as in [`with-viem`](../../chain-integrations/with-viem/).

> The screen is a risk signal, not legal or compliance advice.

## How it works

1. `pnpm send <recipient> <amount>` calls `beforeSend({ to, chain: "base" })`.
2. `ok`: the script creates the Turnkey viem account and signs and broadcasts the transfer (USDC by default, or ETH).
3. `caution`: the script stops, unless you pass `--allow-caution`.
4. `block`: the script stops. `--allow-caution` doesn't change that.
5. If the screen can't be completed (network error, price above your cap, empty screening wallet), the script stops too.

## Cost and the screening wallet

Each screen costs **$0.01 in USDC on Base**, paid per call with the [x402](https://www.x402.org) protocol. There is no API key or account.

The client pays from a **separate, low-balance wallet** (`SCREENING_PRIVATE_KEY`), not from the Turnkey wallet that sends funds. Put a few dollars of USDC on Base in it; a few hundred screens cost a few dollars. `MAX_USD_PER_CHECK` caps what the client agrees to pay per screen (default here: $0.02), so a changed price can't drain it.

## Getting started

### 1/ Cloning the example

Make sure you have `Node.js` installed locally; we recommend using Node v18+.

```bash
$ git clone https://github.com/tkhq/sdk
$ cd sdk/
$ corepack enable  # Install `pnpm`
$ pnpm install -r  # Install dependencies
$ pnpm run build-all  # Compile source code
$ cd examples/transaction-management/with-address-screening/
```

### 2/ Setting up Turnkey

Follow the [Quickstart](https://docs.turnkey.com/getting-started/quickstart) guide to get:

- A public/private API key pair for Turnkey
- An organization ID
- A wallet account address (or private key ID) holding some ETH on Base for gas, plus the USDC you want to send

```bash
$ cp .env.local.example .env.local
```

Now open `.env.local` and fill in:

- `API_PUBLIC_KEY`, `API_PRIVATE_KEY`, `BASE_URL`, `ORGANIZATION_ID`, `SIGN_WITH`: your Turnkey values
- `RPC_URL`: a Base mainnet RPC (defaults to the public `https://mainnet.base.org`)
- `SCREENING_PRIVATE_KEY`: the screening wallet's private key
- `MAX_USD_PER_CHECK`: optional cap per screen, in USD

Never commit `.env.local`.

### 3/ Running the scripts

Screen an address without signing anything:

```bash
$ pnpm screen 0xRecipientAddress
```

Screen, then send 1 USDC on Base:

```bash
$ pnpm send 0xRecipientAddress 1
```

Send ETH instead, and let a `caution` verdict through:

```bash
$ pnpm send 0xRecipientAddress 0.001 eth --allow-caution
```

A refused transfer prints the verdict and its reasons and exits without signing:

```
Screen of 0x... on base: block
  [block] sanctioned: The address is on the OFAC SDN list (...).
Refusing to sign: recipient is blocked.
```

## Using it in your own code

```ts
import { createTokenSafetyClient, SendBlockedError } from "token-safety-check";

const screener = createTokenSafetyClient({
  privateKey: process.env.SCREENING_PRIVATE_KEY as `0x${string}`,
  maxUsdPerCheck: 0.02,
});

try {
  await screener.beforeSend({ to: recipient, chain: "base" });
  // ...sign and send with your Turnkey account
} catch (e) {
  if (e instanceof SendBlockedError)
    console.log(e.screen.verdict, e.screen.reasons);
  else throw e;
}
```

`screener.screenAddress({ address, chain })` returns the same screen without throwing, if you'd rather decide yourself. Other chains: `eth`, `arbitrum`, `optimism`, `polygon`, `solana`.

Screening complements, and doesn't replace, [Turnkey policies](https://docs.turnkey.com/concepts/policies/overview): a policy can restrict which addresses a key may sign for, while the screen tells you about an address you haven't seen before.
