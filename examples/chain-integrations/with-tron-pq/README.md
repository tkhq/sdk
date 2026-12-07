# Example: `with-tron-pq`

Hybrid post-quantum transaction signing on TRON, where Turnkey holds the
classical key and a Falcon-512 key co-signs alongside it.

This example walks through the following:

- Checking whether [TIP-899][tip-899] post-quantum signatures are actually usable
  on the chain you are pointed at
- Generating a Falcon-512 (`FN_DSA_512`) key and deriving the TRON address
  TIP-899 binds to it
- Authorizing that PQ key as a co-signer on a Turnkey account, as a 2-of-2 active
  permission
- Broadcasting a TRX transfer carrying **one ECDSA signature from Turnkey and one
  Falcon-512 signature**, in the same transaction

## Why hybrid, and what Turnkey signs

Turnkey's enclaves sign `secp256k1`, `ed25519` and `P-256`. They do **not** sign
Falcon-512 or ML-DSA-44, and no post-quantum curve is exposed by the Turnkey API
today. So this example does not — and cannot — claim that Turnkey produces a
post-quantum signature.

What it does instead is the thing TIP-899 was designed for. From the TIP:

> Can coexist; a multi-sig account can be authorized by a mix of ECDSA +
> FN-DSA-512 + ML-DSA-44 signers, with cumulative `weight >= threshold` accepted

So the account is authorized by two independent signatures:

| Leg          | Field                        | Key        | Held by            |
| ------------ | ---------------------------- | ---------- | ------------------ |
| Classical    | `Transaction.signature[0]`   | secp256k1  | Turnkey enclave    |
| Post-quantum | `Transaction.pq_auth_sig[0]` | Falcon-512 | local software key |

Both sign the same target — `txid = SHA-256(Transaction.raw)` — so the classical
leg is byte-for-byte the call any other TRON example makes.

This is a useful arrangement even while the PQ key is the weaker-custodied one:
an attacker now needs _both_ a quantum computer (to forge the ECDSA leg) and the
PQ key material. It is also the shape a real migration takes, since the active
permission can be rewritten later to move the PQ key into better custody.

## Status: this is a Draft TIP on a testnet

[TIP-899][tip-899] is **Draft**, and both schemes are **disabled by default**.
Each is gated behind its own on-chain governance proposal
(`ALLOW_FN_DSA_512` = 1000, `ALLOW_ML_DSA_44` = 1001) on fork version
`VERSION_4_8_2_PQ1`.

At the time of writing, Nile testnet runs a PQ build with FN-DSA-512 activated
and ML-DSA-44 not activated. `pnpm run check-network` reports the live state
rather than trusting this paragraph:

```
Endpoint:     https://nile.trongrid.io
Code version: 4.8.2.4.PQ1_build1

Scheme activation (on-chain governance):
  FN_DSA_512  ✅ activated   (getAllowFnDsa512)
  ML_DSA_44   ❌ not activated   (getAllowMlDsa44)
```

Nothing here works on TRON mainnet, and the wire format may still change before
it does.

### What has and has not been verified on chain

Being precise about this, because it is easy to overclaim:

- **Verified on Nile:** the node parses `pq_auth_sig`, enforces the 896-byte
  public key length, and derives exactly the address this code derives — it
  echoes that address back in its error message.
- **Verified against the reference vector, off chain:** that
  `@noble/post-quantum` interoperates with the Falcon implementation java-tron
  verifies with. See `pnpm run conformance-test`.
- **Not verified here:** a Nile node accepting one of _our_ Falcon signatures as
  authorization. Nile checks the `Permission` entry _before_ it verifies the
  signature, so an unauthorized key is rejected identically whether its
  signature is valid or all zeroes. Confirming the on-chain verify path needs a
  funded account with the PQ key already in its permission — i.e. running
  `add-pq-signer` and then `hybrid-transfer`.

## The encoding rules that bite

TIP-899's wire formats differ from the Falcon reference serialization that
libraries emit, and the TIP defines **two different signature encodings**.
`src/tip899/falcon.ts` implements each rule with the spec text quoted beside it;
these are the four that cost the most time to discover:

1. **Strip the public key's `0x09` header.** Libraries emit a 897-byte reference
   key `0x09 || h`. The wire wants the bare 896-byte `h`. Sending the tagged key
   gets you `pq_auth_sig size is out of bounds`.
2. **Keep the signature's `0x39` header.** The transaction signature is the
   headed, compressed form `0x39 || salt || s2_compressed`, 617–667 bytes.
3. **The TVM precompiles use a different encoding.** They take a _headerless_,
   zero-padded 666-byte slot. The TIP is explicit that the two "MUST NOT be
   interchanged".
4. **The JSON field is snake_case `pq_auth_sig`.** A camelCase `pqAuthSig` is
   silently dropped — the node then reports the transaction as unsigned or
   duplicate, and never mentions that it ignored your field.

Falcon signature length is also variable, and TIP-899 rejects anything outside
617–667 bytes, so a signer must resample until it lands in range. The reference
implementation retries 16 times; `falcon.sign()` does the same.

You can confirm all of this locally, with no credentials, no funds and no
network:

```bash
$ pnpm run encoding-self-test   # the rules above, on freshly generated keys
$ pnpm run conformance-test     # the rules above, against the official vector
```

### Falcon Round 3 vs FN-DSA, and why the conformance test matters

`@noble/post-quantum` implements **Falcon Round 3**, and its README warns:
"This is Falcon Round 3, not FN-DSA. FN-DSA (FIPS-206) would most likely be
backwards-incompatible with Falcon."

TIP-899 names FN-DSA-512 and cites the FIPS 206 draft, which makes that warning
look fatal for this example. It is not, today: the TIP-899 conformance fixture
records its producer as "Falcon reference 2021-11-01 + BouncyCastle 1.84", and
that reference implementation _is_ the Round 3 submission. So the two
interoperate, and `conformance-test` proves it by verifying the fixture's
signature and reproducing its address and precompile input byte for byte.

If TRON later retargets a FIPS-206 draft that changes the encoding, that test is
what will fail, and it will fail loudly rather than at broadcast time.

## Getting started

### 1/ Cloning the example

Make sure you have `Node.js` installed locally; we recommend using Node v18+.

```bash
$ git clone https://github.com/tkhq/sdk
$ cd sdk/
$ corepack enable  # Install `pnpm`
$ pnpm install -r  # Install dependencies
$ pnpm run build-all  # Compile source code
$ cd examples/chain-integrations/with-tron-pq/
```

### 2/ Setting up Turnkey

The first step is to set up your Turnkey organization. By following the
[Quickstart](https://docs.turnkey.com/getting-started/quickstart) guide, you
should have:

- A public/private API key pair for Turnkey
- An organization ID

You also need a Turnkey Tron account to act as the classical signer. The
[`with-tron`](../with-tron) example's `createTronWallet` script creates one.

Once you've gathered these values, add them to a new `.env.local` file. Notice
that your private key should be securely managed and **_never_** be committed to
git.

```bash
$ cp .env.local.example .env.local
```

Now open `.env.local` and add the missing environment variables:

- `API_PUBLIC_KEY`
- `API_PRIVATE_KEY`
- `ORGANIZATION_ID`
- `TRON_ADDRESS` — your Turnkey Tron address
- `TRON_ENDPOINT` — defaults to Nile testnet

### 3/ Funding the account

Get Nile testnet TRX from the [Nile faucet](https://nileex.io/join/getJoinPage).
The permission update costs about 100 TRX in bandwidth, so fund the account
before running it.

### 4/ Running the example

```bash
# No credentials needed: verify the TIP-899 encodings locally
$ pnpm run encoding-self-test
$ pnpm run conformance-test

# Is FN_DSA_512 actually activated where we are pointed?
$ pnpm run check-network

# Generate the Falcon-512 co-signer and derive its TRON address
$ pnpm run generate-pq-key

# Authorize it as a 2-of-2 co-signer (signed by Turnkey alone)
$ pnpm run add-pq-signer

# Send a transfer carrying both signatures
$ pnpm run hybrid-transfer
```

## Permission layout

`add-pq-signer` deliberately leaves the owner permission as the Turnkey key
alone:

```
owner  permission -> threshold 1, keys: [Turnkey ECDSA]          (recovery path)
active permission -> threshold 2, keys: [Turnkey ECDSA, Falcon]  (2-of-2, id 2)
```

The owner permission can always rewrite the active permission, so losing the
software-held Falcon key does not brick the account. Putting the PQ key into the
_owner_ permission would — don't do that with a key you are still experimenting
with.

## The size cost

A Falcon-512 leg adds roughly 1,550 bytes to a transaction — a ~24x increase over
the 65-byte ECDSA signature it sits beside, because TIP-899 Phase 1 carries the
full public key in every transaction:

| Scheme              | Public key   | Signature | Per-signer bytes |
| ------------------- | ------------ | --------- | ---------------- |
| ECDSA (`secp256k1`) | recovered, 0 | 65        | 65               |
| `FN_DSA_512`        | 896          | 617–667   | ~1,550           |
| `ML_DSA_44`         | 1,312        | 2,420     | 3,732            |

`hybrid-transfer` prints this for the transaction it just sent. Phase 2 of the
TIP proposes a `pq_pubkey` database so that repeat transactions can reference a
21-byte address instead of carrying the key.

## What this does not do

- **Turnkey does not sign the PQ leg.** The Falcon key is generated and held in
  plain software, in a gitignored `.pq-key.json`. That is fine for a testnet
  demo and wrong for anything else.
- **No TVM precompile call.** `src/tip899/falcon.ts` implements the 666-byte
  precompile slot encoding and the self-test exercises it, but no example here
  calls `VerifyFnDsa512` (`0x02000016`) from a contract.
- **No ML-DSA-44 path.** The types and length constraints are present, but
  ML-DSA-44 is not activated on Nile, so there is nothing to broadcast against.
- **Not mainnet.** See "Status" above.

[tip-899]: https://github.com/tronprotocol/tips/issues/899
