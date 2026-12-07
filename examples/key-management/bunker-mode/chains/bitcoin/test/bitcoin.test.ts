import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addressKind,
  buildPaymentPsbt,
  buildSweepPsbt,
  classifyBitcoin,
  estimateVsize,
} from "../src/bitcoin";
import { sameBitcoinAddress } from "../../../src/core/inspect";
import * as bitcoin from "bitcoinjs-lib";
import { NET, P2TR, P2WPKH, P2WPKH_2, noStats, pub, utxo } from "./fixtures";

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

test("Bitcoin sweep spends every UTXO into a single output", () => {
  const utxos = [utxo(50_000, 0), utxo(30_000, 1), utxo(20_000, 2)];
  const { psbt, amount, fee } = buildSweepPsbt({
    utxos,
    from: P2WPKH,
    to: P2WPKH_2,
    feeRate: 2,
    network: NET,
  });
  assert.equal(psbt.inputCount, 3);
  assert.equal(psbt.txOutputs.length, 1);
  assert.equal(fee, Math.ceil(estimateVsize(3, 1) * 2));
  assert.equal(amount + fee, 100_000);
  assert.equal(psbt.txOutputs[0]!.address, P2WPKH_2);
});

test("Bitcoin sweep refuses when the fee would eat the balance", () => {
  assert.throws(() =>
    buildSweepPsbt({
      utxos: [utxo(500, 0)],
      from: P2WPKH,
      to: P2WPKH_2,
      feeRate: 50,
      network: NET,
    }),
  );
});

test("Bitcoin sweep only spends from P2WPKH", () => {
  assert.throws(() =>
    buildSweepPsbt({
      utxos: [utxo(50_000, 0)],
      from: P2TR,
      to: P2WPKH_2,
      feeRate: 1,
      network: NET,
    }),
  );
});

test("Bitcoin payment sends change back, or folds dust change into the fee", () => {
  const withChange = buildPaymentPsbt({
    utxos: [utxo(100_000, 0)],
    from: P2WPKH,
    to: P2WPKH_2,
    amountSats: 40_000,
    changeAddress: P2WPKH,
    feeRate: 1,
    network: NET,
  });
  assert.equal(withChange.psbt.txOutputs.length, 2);
  assert.equal(withChange.change + withChange.fee + 40_000, 100_000);

  const noChange = buildPaymentPsbt({
    utxos: [utxo(40_300, 0)],
    from: P2WPKH,
    to: P2WPKH_2,
    amountSats: 40_000,
    changeAddress: P2WPKH,
    feeRate: 1,
    network: NET,
  });
  assert.equal(noChange.psbt.txOutputs.length, 1);
  assert.equal(noChange.fee, 300);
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
