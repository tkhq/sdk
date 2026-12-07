import { ethers } from "ethers";
import * as bitcoin from "bitcoinjs-lib";
import * as ecc from "tiny-secp256k1";
import type { SpendInput } from "../src/bitcoin";

bitcoin.initEccLib(ecc);

/** Shared Bitcoin test fixtures: deterministic keys and addresses on testnet/signet. */
export const NET = bitcoin.networks.testnet;
export const key = (label: string) =>
  Buffer.from(ethers.getBytes(ethers.id(label)));
export const pub = (label: string) =>
  Buffer.from(ecc.pointFromScalar(key(label), true)!);
export const p2wpkh = (label: string) =>
  bitcoin.payments.p2wpkh({ pubkey: pub(label), network: NET }).address!;
export const P2WPKH = p2wpkh("a");
export const P2WPKH_2 = p2wpkh("b");
export const P2TR = bitcoin.payments.p2tr({
  internalPubkey: pub("c").subarray(1),
  network: NET,
}).address!;
export const noStats = {
  chain_stats: { funded_txo_count: 1, spent_txo_count: 0 },
  mempool_stats: { funded_txo_count: 0, spent_txo_count: 0 },
};

export function utxo(value: number, i: number): SpendInput {
  return utxoAt(P2WPKH, value, i);
}

/** A UTXO at `address`: a minimal previous transaction paying it at output 0. */
export function utxoAt(address: string, value: number, i: number): SpendInput {
  const prev = new bitcoin.Transaction();
  prev.addInput(Buffer.alloc(32, (i % 250) + 1), i);
  prev.addOutput(bitcoin.address.toOutputScript(address, NET), value);
  return {
    txid: prev.getId(),
    vout: 0,
    value,
    status: { confirmed: true },
    txHex: prev.toHex(),
  };
}
