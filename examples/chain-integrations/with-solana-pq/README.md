# Example: `with-solana-pq`

Post-quantum readiness for a Turnkey Solana account: publish a signed, on-chain
statement of which post-quantum key your account intends to be recognized by,
before a quantum adversary can forge the ed25519 signature that authorizes it.

This example walks through the following:

- Measuring why a post-quantum public key does not fit in a Solana transaction
  today
- Generating a post-quantum key (ML-DSA-44 by default; Falcon and SLH-DSA also
  available)
- Signing a key-binding attestation with **both** the post-quantum key and the
  Turnkey ed25519 account
- Publishing a compact commitment on devnet, and verifying it back off the chain

## Why this and not post-quantum signing

Solana has no native post-quantum signatures yet. The Solana Foundation's
[announcement][solana-pq] targets post-quantum asset security on mainnet by
**March 31, 2027**, gated on two prerequisites:

- **SIMD-0296**, the v1 transaction format, raising the maximum transaction size
  to 4,096 bytes. This is a prerequisite because no standardized post-quantum
  scheme fits a public key and a signature into today's 1,232 bytes.
- **SIMD-0579**, a Keccak-p1600 syscall to reduce the cost of verifying
  post-quantum signatures onchain, targeted at Q1 2027.

Separately, Turnkey's enclaves sign `secp256k1`, `ed25519` and `P-256`. No
post-quantum scheme is exposed by the Turnkey API. So neither the chain nor the
signer can do post-quantum signatures today, and this example does not pretend
otherwise.

What an ed25519 account _can_ usefully do now is commit to its future. A binding
published while your classical key is still trustworthy is evidence that predates
any later forgery — which is exactly the property you want on the day ed25519
stops being safe.

## Run the size math yourself

```bash
$ pnpm run size-budget
```

Every number is measured at runtime from `@noble/post-quantum` and from real
serialized transactions, not copied from a table:

```
  Current limit (today)        : 1232 bytes
  v1 format limit (SIMD-0296)  : 4096 bytes
  Empty 1-signer memo tx       : 170 bytes of overhead

  scheme                  pub      sig   tx total    1232?    4096?
  -----------------------------------------------------------------
  ML-DSA-44              1312     2420       3903       no     fits
  ML-DSA-65              1952     3309       5432       no       no
  FALCON-512              897     655*       1723       no     fits
  FALCON-1024            1793    1266*       3230       no     fits
  SLH-DSA-SHA2-128S        32     7856       8059       no       no
  SLH-DSA-SHA2-128F        32    17088      17291       no       no
```

Three things fall out of that table:

- **Nothing fits today.** Not one standardized scheme fits a key and a signature
  in 1,232 bytes. This is why SIMD-0296 is a prerequisite rather than a nicety.
- **Falcon-512 is the only comfortable fit**, even under the v1 format, which is
  why it keeps being named as the likely choice for Solana.
- **SLH-DSA is not a transaction-signing candidate.** Its keys are 32 bytes, but
  its signatures run past even 4,096.

`@solana/web3.js` will not serialize an over-limit message at all — it throws
rather than returning a size — so the script measures a real transaction's
overhead and extends it arithmetically, self-checking the model against a real
serialization at a size that fits.

## What goes on chain

Because the key does not fit, the on-chain record carries a **32-byte sha256
commitment** to the post-quantum public key, and the key itself stays in a local
bundle that anyone can check against the commitment.

The attestation is signed twice, and each signature does a different job:

| Signature    | Key             | Proves                                     |
| ------------ | --------------- | ------------------------------------------ |
| ed25519      | Turnkey enclave | the Solana account authorized this binding |
| post-quantum | local PQ key    | possession of the PQ private key           |

Both are needed. Without the ed25519 signature anyone could claim any account.
Without the post-quantum signature you could bind a public key you do not
control, which would let you grief someone else's migration.

Both sign one canonical, length-prefixed payload, domain-separated by
`solana-pq-attestation-v1` so it can never be confused with another message.

## Getting started

### 1/ Cloning the example

Make sure you have `Node.js` installed locally; we recommend using Node v18+.

```bash
$ git clone https://github.com/tkhq/sdk
$ cd sdk/
$ corepack enable  # Install `pnpm`
$ pnpm install -r  # Install dependencies
$ pnpm run build-all  # Compile source code
$ cd examples/chain-integrations/with-solana-pq/
```

### 2/ Setting up Turnkey

The first step is to set up your Turnkey organization. By following the
[Quickstart](https://docs.turnkey.com/getting-started/quickstart) guide, you
should have:

- A public/private API key pair for Turnkey
- An organization ID

You also need a Turnkey Solana account. The [`with-solana`](../with-solana)
example creates one, and its `faucet` script funds it on devnet.

```bash
$ cp .env.local.example .env.local
```

Now open `.env.local` and add the missing environment variables:

- `API_PUBLIC_KEY`
- `API_PRIVATE_KEY`
- `ORGANIZATION_ID`
- `SOLANA_ADDRESS` — your Turnkey Solana address

### 3/ Running the example

```bash
# No credentials needed: the size math, and the attestation format checks
$ pnpm run size-budget
$ pnpm run attestation-self-test

# Generate the post-quantum key to bind (set PQ_SCHEME to pick a scheme)
$ pnpm run generate-pq-key

# Sign the binding with both keys and publish the commitment on devnet
$ pnpm run publish-attestation

# Verify it the way a third party would, from the chain
$ pnpm run verify-attestation <transaction-signature>
```

`verify-attestation` re-reads the memo from the chain and checks the ed25519
signature, the commitment, and the post-quantum proof of possession, including
that a tampered public key is rejected.

## What this does not do

- **Turnkey does not sign the post-quantum leg.** The PQ key is generated and
  held in plain software, in a gitignored `.pq-key.json`. That is acceptable for
  a devnet demo and wrong for anything else.
- **This is not post-quantum custody.** Your funds are still protected by
  ed25519 alone. The attestation changes nothing about who can move them today;
  it is a dated claim, not a control.
- **No onchain verification.** Nothing verifies the post-quantum signature in a
  Solana program. SIMD-0579's Keccak syscall exists to make that affordable, and
  it is not shipped.
- **No Winternitz vault.** The one quantum-resistant option usable on Solana
  today is a Winternitz one-time-signature vault, but every deployment we found
  is an unaudited community program with a live upgrade authority, so this
  example does not route funds through one.
- **The attestation format is this example's own.** There is no standard for
  binding a post-quantum key to a Solana account yet. Treat the format as a
  demonstration of the shape, not as something to interoperate against.

[solana-pq]: https://solana.com/news/solana-is-going-post-quantum
