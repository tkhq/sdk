import { ethers } from "ethers";
import * as bitcoin from "bitcoinjs-lib";
import * as ecc from "tiny-secp256k1";
import { BIP32Factory } from "bip32";
import {
  Keypair,
  PublicKey,
  SystemProgram,
  Transaction,
} from "@solana/web3.js";
import type { KeyRecoveryOracle } from "./oracle";

bitcoin.initEccLib(ecc);
const bip32 = BIP32Factory(ecc);

/**
 * What an attacker can see. Every artifact here is public, or is handed to
 * third parties in normal use: transactions in blocks and mempools, signatures
 * sent to dapps, authorizations in sponsored transactions, xpubs given to
 * watch-only tools.
 */
export type Artifact =
  | { chain: "evm"; kind: "signed-transaction"; raw: string }
  | { chain: "evm"; kind: "personal-sign"; message: string; signature: string }
  | {
      chain: "evm";
      kind: "eip712-signature";
      domain: ethers.TypedDataDomain;
      types: Record<string, ethers.TypedDataField[]>;
      value: Record<string, unknown>;
      signature: string;
    }
  | {
      chain: "evm";
      kind: "eip7702-authorization";
      authorization: ethers.Authorization;
    }
  | { chain: "bitcoin"; kind: "transaction"; txHex: string }
  | {
      chain: "bitcoin";
      kind: "xpub";
      xpub: string;
      network: bitcoin.Network;
      /** How many child indexes a watch-only tool would scan. */
      gapLimit: number;
    };

export type Target =
  | { chain: "evm"; address: string }
  | { chain: "bitcoin"; address: string; network: bitcoin.Network }
  | { chain: "bitcoin-p2pk"; outputScriptHex: string }
  | { chain: "solana"; address: string };

export type AttackResult =
  | { compromised: false; candidatesTried: number }
  | { compromised: true; via: string; proof: string };

type Candidate = { publicKey: Uint8Array; via: string };

/** Step 1: collect every public key the attacker can see for this target. */
export function candidatePublicKeys(
  target: Target,
  artifacts: Artifact[],
): Candidate[] {
  const candidates: Candidate[] = [];

  if (target.chain === "solana") {
    // The address is the public key.
    candidates.push({
      publicKey: new PublicKey(target.address).toBytes(),
      via: "the address itself (Solana addresses are public keys)",
    });
  }

  if (target.chain === "bitcoin-p2pk") {
    const script = Buffer.from(target.outputScriptHex, "hex");
    const pubkey = bitcoin.payments.p2pk({ output: script }).pubkey;
    if (pubkey)
      candidates.push({ publicKey: pubkey, via: "the P2PK output script" });
  }

  if (target.chain === "bitcoin") {
    try {
      const { version, data } = bitcoin.address.fromBech32(target.address);
      if (version === 1 && data.length === 32) {
        candidates.push({
          publicKey: data,
          via: "the address itself (a Taproot address is its output key)",
        });
      }
    } catch {
      // not bech32
    }
  }

  for (const artifact of artifacts) {
    switch (artifact.kind) {
      case "signed-transaction": {
        const tx = ethers.Transaction.from(artifact.raw);
        if (tx.fromPublicKey) {
          candidates.push({
            publicKey: ethers.getBytes(tx.fromPublicKey),
            via: "a transaction the account signed",
          });
        }
        break;
      }
      case "personal-sign": {
        const key = ethers.SigningKey.recoverPublicKey(
          ethers.hashMessage(artifact.message),
          artifact.signature,
        );
        candidates.push({
          publicKey: ethers.getBytes(key),
          via: "an offchain message signature (EIP-191, e.g. a sign-in)",
        });
        break;
      }
      case "eip712-signature": {
        const digest = ethers.TypedDataEncoder.hash(
          artifact.domain,
          artifact.types,
          artifact.value,
        );
        candidates.push({
          publicKey: ethers.getBytes(
            ethers.SigningKey.recoverPublicKey(digest, artifact.signature),
          ),
          via: "an offchain EIP-712 signature (e.g. an EIP-2612 permit)",
        });
        break;
      }
      case "eip7702-authorization": {
        const { signature, ...request } = artifact.authorization;
        const digest = ethers.hashAuthorization(request);
        candidates.push({
          publicKey: ethers.getBytes(
            ethers.SigningKey.recoverPublicKey(digest, signature),
          ),
          via: "an EIP-7702 authorization (e.g. gas-sponsored batching)",
        });
        break;
      }
      case "transaction": {
        const tx = bitcoin.Transaction.fromHex(artifact.txHex);
        for (const input of tx.ins) {
          // P2WPKH witness: [signature, compressed public key]
          const pubkey = input.witness[1];
          if (input.witness.length === 2 && pubkey && pubkey.length === 33) {
            candidates.push({
              publicKey: pubkey,
              via: "the witness of a Bitcoin spend from the address",
            });
          }
        }
        break;
      }
      case "xpub": {
        const account = bip32.fromBase58(artifact.xpub, artifact.network);
        for (const change of [0, 1]) {
          for (let i = 0; i < artifact.gapLimit; i++) {
            candidates.push({
              publicKey: account.derive(change).derive(i).publicKey,
              via: "an xpub shared with a watch-only service",
            });
          }
        }
        break;
      }
    }
  }

  return candidates.filter((c) => matchesTarget(target, c.publicKey));
}

function matchesTarget(target: Target, publicKey: Uint8Array): boolean {
  switch (target.chain) {
    case "evm":
      return (
        publicKey.length !== 32 &&
        ethers.computeAddress(ethers.hexlify(publicKey)) ===
          ethers.getAddress(target.address)
      );
    case "bitcoin": {
      if (publicKey.length === 32) return true; // Taproot output key from the address
      return (
        bitcoin.payments.p2wpkh({
          pubkey: Buffer.from(publicKey),
          network: target.network,
        }).address === target.address
      );
    }
    case "bitcoin-p2pk":
      return true;
    case "solana":
      return new PublicKey(publicKey).toBase58() === target.address;
  }
}

/**
 * Steps 2 and 3: ask the oracle for the private key, then prove the theft by
 * producing a signature that verifies against the target. Nothing is sent
 * anywhere; a valid signature is all an attacker needs to move the funds.
 */
export function attack(
  target: Target,
  artifacts: Artifact[],
  oracle: KeyRecoveryOracle,
): AttackResult {
  const candidates = candidatePublicKeys(target, artifacts);

  for (const candidate of candidates) {
    if (target.chain === "solana") {
      const keypair = oracle.recoverEd25519(candidate.publicKey);
      if (keypair)
        return {
          compromised: true,
          via: candidate.via,
          proof: forgeSolana(keypair),
        };
      continue;
    }
    const privateKey = oracle.recoverSecp256k1(candidate.publicKey);
    if (!privateKey) continue;

    if (target.chain === "evm") {
      return {
        compromised: true,
        via: candidate.via,
        proof: forgeEvm(target.address, privateKey),
      };
    }
    return {
      compromised: true,
      via: candidate.via,
      proof: forgeBitcoin(candidate.publicKey, privateKey),
    };
  }
  return { compromised: false, candidatesTried: candidates.length };
}

const DRAIN_DIGEST = ethers.getBytes(ethers.id("simulated drain transaction"));

function forgeEvm(address: string, privateKey: Uint8Array): string {
  const wallet = new ethers.Wallet(ethers.hexlify(privateKey));
  const signed = wallet.signingKey.sign(DRAIN_DIGEST);
  if (
    ethers.recoverAddress(DRAIN_DIGEST, signed) !== ethers.getAddress(address)
  ) {
    throw new Error("forged EVM signature does not verify");
  }
  return `ECDSA signature that recovers to ${address}`;
}

function forgeBitcoin(publicKey: Uint8Array, privateKey: Uint8Array): string {
  if (publicKey.length === 32) {
    // Taproot key-path spend: a BIP-340 signature under the output key.
    const signature = ecc.signSchnorr(DRAIN_DIGEST, privateKey);
    if (!ecc.verifySchnorr(DRAIN_DIGEST, publicKey, signature)) {
      throw new Error("forged Schnorr signature does not verify");
    }
    return "Schnorr signature valid for the Taproot output key (key-path spend)";
  }
  const signature = ecc.sign(DRAIN_DIGEST, privateKey);
  if (!ecc.verify(DRAIN_DIGEST, publicKey, signature)) {
    throw new Error("forged ECDSA signature does not verify");
  }
  return "ECDSA signature valid for the address's public key";
}

function forgeSolana(keypair: Keypair): string {
  const tx = new Transaction({
    feePayer: keypair.publicKey,
    recentBlockhash: PublicKey.default.toBase58(),
  }).add(
    SystemProgram.transfer({
      fromPubkey: keypair.publicKey,
      toPubkey: PublicKey.default,
      lamports: 1,
    }),
  );
  tx.sign(keypair);
  if (!tx.verifySignatures())
    throw new Error("forged Solana signature does not verify");
  return "ed25519 signature on a transfer out of the account";
}
