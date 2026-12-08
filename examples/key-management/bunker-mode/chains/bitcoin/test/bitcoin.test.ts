import { test } from "node:test";
import assert from "node:assert/strict";
import { addressKind, classifyBitcoin } from "../src/bitcoin";
import { sameBitcoinAddress } from "../../../src/core/inspect";
import * as bitcoin from "bitcoinjs-lib";
import { NET, P2TR, P2WPKH, P2WPKH_2, noStats, pub } from "./fixtures";

test("Bitcoin: address kinds", () => {
  assert.equal(addressKind(P2WPKH, NET), "p2wpkh");
  assert.equal(addressKind(P2TR, NET), "p2tr");
});

test("Bitcoin: a P2WPKH address that never spent is not exposed", () => {
  assert.equal(
    classifyBitcoin({ address: P2WPKH, network: NET, stats: noStats }).exposed,
    false,
  );
});

test("Bitcoin: a spend, even one still in the mempool, exposes the address", () => {
  const stats = {
    ...noStats,
    mempool_stats: { funded_txo_count: 0, spent_txo_count: 1 },
  };
  assert.equal(
    classifyBitcoin({ address: P2WPKH, network: NET, stats }).exposed,
    true,
  );
});

test("Bitcoin: Taproot is exposed from the moment it receives funds", () => {
  const result = classifyBitcoin({
    address: P2TR,
    network: NET,
    stats: noStats,
  });
  assert.equal(result.exposed, true);
  assert.match(result.reasons.join(), /Taproot/);
});

test("Bitcoin: an address for another network is not treated as P2WPKH", () => {
  const mainnet = bitcoin.payments.p2wpkh({
    pubkey: pub("a"),
    network: bitcoin.networks.bitcoin,
  }).address!;
  assert.equal(addressKind(mainnet, NET), "unknown");
  assert.equal(addressKind(mainnet, bitcoin.networks.bitcoin), "p2wpkh");
});

test("Bitcoin: address comparison ignores bech32 case", () => {
  assert.equal(sameBitcoinAddress(P2WPKH, P2WPKH.toUpperCase(), NET), true);
  assert.equal(sameBitcoinAddress(P2WPKH, P2WPKH_2, NET), false);
});
