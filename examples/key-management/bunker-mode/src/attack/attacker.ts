/**
 * A simulated attacker who can recover the private key for any public key it
 * sees: the capability a large quantum computer, or a classical break of
 * elliptic-curve discrete logs, would give.
 *
 * Nobody can do that today, so the simulation doesn't try. It asks the one
 * question bunker mode controls: can the attacker obtain a public key that
 * matches the target, from anything public? If it can, the account is
 * drained; if it can't, there is nothing to break.
 */
import { ethers } from "ethers";
import * as bitcoin from "bitcoinjs-lib";
import * as ecc from "tiny-secp256k1";
import { BIP32Factory } from "bip32";

bitcoin.initEccLib(ecc);
const bip32 = BIP32Factory(ecc);

/**
 * What an attacker can see: transactions in blocks and mempools, signatures
 * handed to dapps, authorizations in sponsored transactions, xpubs given to
 * watch-only tools.
 */
export type Artifact =
  | { kind: "evm-transaction"; raw: string }
  | {
      kind: "eip712-signature";
      domain: ethers.TypedDataDomain;
      types: Record<string, ethers.TypedDataField[]>;
      value: Record<string, unknown>;
      signature: string;
    }
  | { kind: "eip7702-authorization"; authorization: ethers.Authorization }
  | { kind: "bitcoin-transaction"; txHex: string }
  /** An account xpub; a watch-only tool scans the first `gapLimit` children. */
  | { kind: "xpub"; xpub: string; network: bitcoin.Network; gapLimit: number };

export type Target =
  | { chain: "evm"; address: string }
  | { chain: "bitcoin"; address: string; network: bitcoin.Network }
  | { chain: "bitcoin-p2pk"; outputScriptHex: string };

export type AttackResult =
  | { compromised: false }
  | { compromised: true; via: string };

type Candidate = { publicKey: Uint8Array; via: string };

/** Every public key the attacker can see in the target itself or the artifacts. */
function visibleKeys(target: Target, artifacts: Artifact[]): Candidate[] {
  const keys: Candidate[] = [];
  if (target.chain === "bitcoin-p2pk") {
    const output = Buffer.from(target.outputScriptHex, "hex");
    keys.push({
      publicKey: bitcoin.payments.p2pk({ output }).pubkey!,
      via: "the P2PK output script",
    });
  }
  if (target.chain === "bitcoin") {
    const { version, data } = bitcoin.address.fromBech32(target.address);
    if (version === 1) {
      keys.push({
        publicKey: data,
        via: "the address itself (a Taproot address is its output key)",
      });
    }
  }

  for (const a of artifacts) {
    if (a.kind === "evm-transaction") {
      const from = ethers.Transaction.from(a.raw).fromPublicKey;
      if (from) {
        keys.push({
          publicKey: ethers.getBytes(from),
          via: "a transaction the account signed",
        });
      }
    } else if (a.kind === "eip712-signature") {
      const digest = ethers.TypedDataEncoder.hash(a.domain, a.types, a.value);
      keys.push({
        publicKey: recover(digest, a.signature),
        via: "an offchain EIP-712 signature (e.g. an EIP-2612 permit)",
      });
    } else if (a.kind === "eip7702-authorization") {
      const { signature, ...request } = a.authorization;
      keys.push({
        publicKey: recover(ethers.hashAuthorization(request), signature),
        via: "an EIP-7702 authorization (e.g. gas-sponsored batching)",
      });
    } else if (a.kind === "bitcoin-transaction") {
      // A P2WPKH spend's witness is [signature, compressed public key].
      for (const input of bitcoin.Transaction.fromHex(a.txHex).ins) {
        if (input.witness.length === 2) {
          keys.push({
            publicKey: input.witness[1]!,
            via: "the witness of a Bitcoin spend from the address",
          });
        }
      }
    } else {
      const account = bip32.fromBase58(a.xpub, a.network);
      for (const branch of [0, 1]) {
        for (let i = 0; i < a.gapLimit; i++) {
          keys.push({
            publicKey: account.derive(branch).derive(i).publicKey,
            via: "an xpub shared with a watch-only service",
          });
        }
      }
    }
  }
  return keys;
}

function recover(digest: string, signature: ethers.SignatureLike): Uint8Array {
  return ethers.getBytes(ethers.SigningKey.recoverPublicKey(digest, signature));
}

function matches(target: Target, key: Uint8Array): boolean {
  switch (target.chain) {
    case "evm":
      return (
        key.length !== 32 &&
        ethers.computeAddress(ethers.hexlify(key)) ===
          ethers.getAddress(target.address)
      );
    case "bitcoin":
      // A 32-byte key here came from the Taproot address itself.
      return (
        key.length === 32 ||
        bitcoin.payments.p2wpkh({
          pubkey: Buffer.from(key),
          network: target.network,
        }).address === target.address
      );
    case "bitcoin-p2pk":
      return true;
  }
}

export function attack(target: Target, artifacts: Artifact[]): AttackResult {
  const found = visibleKeys(target, artifacts).find((c) =>
    matches(target, c.publicKey),
  );
  return found ? { compromised: true, via: found.via } : { compromised: false };
}
