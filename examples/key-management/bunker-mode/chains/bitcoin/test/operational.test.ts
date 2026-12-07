/**
 * Bitcoin operational wallets: exposure classification, fresh change,
 * spend-every-UTXO-per-address, sweeps, multi-address signing and the policy.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import * as bitcoin from "bitcoinjs-lib";
import * as ecc from "tiny-secp256k1";
import { ECPairFactory } from "ecpair";
import {
  addressStatus,
  assertFresh,
  buildSend,
  buildSweep,
  combineSigned,
  MAX_SWEEP_INPUTS,
  nextChangePath,
  outputScriptHex,
  report,
  sameSpend,
  selectAddresses,
  summarize,
  type AddressReport,
} from "../src/operational/plan";
import { sweepAllowlistPolicy } from "../src/operational/policy";
import { bitcoinAccounts } from "../src/operational/wallet";
import { BITCOIN_NETWORKS } from "../../../src/core/config";
import { NET, P2TR, key, p2wpkh, utxoAt } from "./fixtures";

const ECPair = ECPairFactory(ecc);

const stats = (funded: number, spent: number, mempoolSpent = 0) => ({
  chain_stats: { funded_txo_count: funded, spent_txo_count: spent },
  mempool_stats: { funded_txo_count: 0, spent_txo_count: mempoolSpent },
});

let seq = 0;
/** A wallet address with the given UTXO values and onchain history. */
function addr(
  label: string,
  values: number[],
  spent: number,
  path = `m/84'/1'/0'/0/${seq}`,
): AddressReport {
  const address = p2wpkh(label);
  return report({
    address,
    path,
    network: NET,
    stats: stats(values.length + spent, spent),
    utxos: values.map((v) => utxoAt(address, v, seq++)),
  });
}

const PAYEE = p2wpkh("payee");
const FRESH = p2wpkh("fresh change");

// ---- Classification ----------------------------------------------------------

test("classifies addresses: unused, receive-only, spent (even in the mempool), Taproot", () => {
  assert.equal(addressStatus("p2wpkh", stats(0, 0)), "unused");
  assert.equal(addressStatus("p2wpkh", stats(2, 0)), "receive-only");
  assert.equal(addressStatus("p2wpkh", stats(2, 1)), "spent");
  assert.equal(addressStatus("p2wpkh", stats(1, 0, 1)), "spent");
  assert.equal(addressStatus("p2pkh", stats(1, 1)), "spent");
  assert.equal(addressStatus("p2tr", stats(0, 0)), "key-in-address");
  assert.equal(addressStatus("unknown", stats(0, 0)), "unknown-type");
});

test("a deposit to an address that already spent counts as exposed balance", () => {
  const late = addr("late deposit", [5_000], 1);
  const hidden = addr("hidden", [7_000], 0);
  const taproot = report({
    address: P2TR,
    path: "m/86'/1'/0'/0/0",
    network: NET,
    stats: stats(1, 0),
    utxos: [utxoAt(P2TR, 3_000, seq++)],
  });
  const s = summarize([late, hidden, taproot]);
  assert.equal(late.exposed, true);
  assert.equal(s.exposedBalance, 8_000);
  assert.equal(s.hiddenBalance, 7_000);
  assert.deepEqual(
    s.unsweepable.map((r) => r.address),
    [P2TR],
    "Taproot is exposed but not spendable by this example",
  );
});

// ---- Fresh change -------------------------------------------------------------

test("change goes to the next unused index on the change branch", () => {
  const receive = "m/84'/1'/0'/0/0";
  assert.equal(nextChangePath(receive, [receive]), "m/84'/1'/0'/1/0");
  assert.equal(
    nextChangePath(receive, [
      receive,
      "m/84'/1'/0'/1/0",
      "m/84'/1'/0'/1/3",
      "m/84'/1'/0'/0/9",
      "m/84'/1'/1'/1/50",
    ]),
    "m/84'/1'/0'/1/4",
    "one past the highest change index of this account; receive branch and other accounts ignored",
  );
  assert.throws(() => nextChangePath("m/84'/1'/0'", []), /BIP-84/);
});

test("change paths match whatever the hardened notation", () => {
  assert.equal(
    nextChangePath("m/84h/1h/0h/0/0", [
      "m/84'/1'/0'/1/2",
      "m/84H/1H/0H/1/7",
      "m/84h/01h/0h/1/9",
      "m/84'/1'/0'/1/20'",
    ]),
    "m/84'/1'/0'/1/10",
    "h, H and leading zeros count as the same path; a hardened index is a different key",
  );
});

test("an address with a deposit still in the mempool is not fresh", () => {
  assert.throws(
    () =>
      assertFresh({
        address: FRESH,
        network: NET,
        stats: {
          chain_stats: { funded_txo_count: 0, spent_txo_count: 0 },
          mempool_stats: { funded_txo_count: 1, spent_txo_count: 0 },
        },
        walletReports: [],
        role: "change",
      }),
    /not fresh \(receive-only\)/,
  );
});

test("a fresh address must be P2WPKH, unused onchain and new to the wallet", () => {
  const used = addr("used", [1_000], 0);
  const ok = { network: NET, walletReports: [used], role: "change" };
  assert.doesNotThrow(() =>
    assertFresh({ ...ok, address: FRESH, stats: stats(0, 0) }),
  );
  assert.throws(
    () => assertFresh({ ...ok, address: FRESH, stats: stats(1, 0) }),
    /not fresh \(receive-only\)/,
  );
  assert.throws(
    () => assertFresh({ ...ok, address: FRESH, stats: stats(1, 1) }),
    /not fresh \(spent\)/,
  );
  assert.throws(
    () => assertFresh({ ...ok, address: used.address, stats: stats(0, 0) }),
    /used before/,
    "the scan's record wins even if the chain API lags",
  );
  assert.throws(
    () => assertFresh({ ...ok, address: P2TR, stats: stats(0, 0) }),
    /not P2WPKH/,
  );
});

// ---- Selection and building -----------------------------------------------------

test("selection spends exposed addresses first, then the fewest hidden ones", () => {
  const exposed = addr("sel exposed", [2_000, 1_000], 1);
  const small = addr("sel small", [3_000], 0);
  const big = addr("sel big", [50_000], 0);
  const { selected } = selectAddresses({
    candidates: [small, big, exposed],
    amountSats: 10_000,
    feeRate: 2,
  });
  assert.deepEqual(
    selected.map((r) => r.address),
    [exposed.address, big.address],
  );
});

test("selection takes whole addresses: every UTXO at a chosen address is an input", () => {
  const many = addr("sel many", [4_000, 4_000, 4_000, 4_000], 0);
  const { selected, inputs } = selectAddresses({
    candidates: [many],
    amountSats: 1_000,
    feeRate: 1,
  });
  assert.equal(selected.length, 1);
  assert.equal(inputs, 4, "all four UTXOs, though one would cover the payment");
  const built = buildSend({
    from: selected,
    to: PAYEE,
    amountSats: 1_000,
    changeAddress: FRESH,
    feeRate: 1,
    network: NET,
  });
  assert.equal(built.psbt.txInputs.length, 4);
});

test("selection stops once the payment is covered, without revealing a key just for change", () => {
  // At 1 sat/vB: one input and one output is 110 vB, with change 141 vB.
  const enough = addr("sel enough", [10_120], 0);
  const other = addr("sel other", [5_000], 0);
  const { selected } = selectAddresses({
    candidates: [enough, other],
    amountSats: 10_000,
    feeRate: 1,
  });
  assert.deepEqual(
    selected.map((r) => r.address),
    [enough.address],
  );
  const built = buildSend({
    from: selected,
    to: PAYEE,
    amountSats: 10_000,
    changeAddress: FRESH,
    feeRate: 1,
    network: NET,
  });
  assert.equal(built.change, 0);
  assert.equal(built.fee, 120, "the leftover goes to the fee");
});

test("selection refuses when spendable P2WPKH funds don't cover the payment", () => {
  assert.throws(
    () =>
      selectAddresses({
        candidates: [addr("sel poor", [1_000], 0)],
        amountSats: 5_000,
        feeRate: 1,
      }),
    /Not enough/,
  );
});

test("a send pays the recipient and puts all change at the fresh address", () => {
  const from = [addr("send a", [30_000], 0), addr("send b", [20_000], 1)];
  const built = buildSend({
    from,
    to: PAYEE,
    amountSats: 25_000,
    changeAddress: FRESH,
    feeRate: 2,
    network: NET,
  });
  const outs = built.psbt.txOutputs.map((o) => [
    o.script.toString("hex"),
    o.value,
  ]);
  assert.deepEqual(outs, [
    [outputScriptHex(PAYEE, NET), 25_000],
    [outputScriptHex(FRESH, NET), 50_000 - 25_000 - built.fee],
  ]);
  assert.deepEqual(
    built.signers,
    from.map((r) => r.address),
  );
});

test("a send refuses change to an input address or to the recipient", () => {
  const from = [addr("send c", [30_000], 0)];
  const base = {
    from,
    to: PAYEE,
    amountSats: 10_000,
    feeRate: 1,
    network: NET,
  };
  assert.throws(
    () => buildSend({ ...base, changeAddress: from[0]!.address }),
    /reveals/,
  );
  assert.throws(() => buildSend({ ...base, changeAddress: PAYEE }), /same/);
});

test("dust change goes to the fee instead of a new output", () => {
  // 10,300 - 10,000 - 141 fee = 159 sats, under the 294-sat dust limit.
  const from = [addr("send dust", [10_300], 0)];
  const built = buildSend({
    from,
    to: PAYEE,
    amountSats: 10_000,
    changeAddress: FRESH,
    feeRate: 1,
    network: NET,
  });
  assert.equal(built.change, 0);
  assert.equal(built.psbt.txOutputs.length, 1);
  assert.equal(built.fee, 300);
});

test("a sweep moves every UTXO at the exposed addresses to one output", () => {
  const from = [
    addr("sweep a", [5_000, 6_000], 1),
    addr("sweep b", [9_000], 2),
  ];
  const built = buildSweep({ from, to: FRESH, feeRate: 2, network: NET });
  assert.equal(built.psbt.txInputs.length, 3);
  assert.equal(built.psbt.txOutputs.length, 1);
  assert.equal(built.amount, 20_000 - built.fee);
  assert.throws(
    () => buildSweep({ from, to: from[1]!.address, feeRate: 2, network: NET }),
    /one of the addresses being swept/,
  );
});

test("a sweep keeps whole addresses together and defers the rest past the input limit", () => {
  const big = addr("sweep big", Array(MAX_SWEEP_INPUTS - 1).fill(1_000), 1);
  const next = addr("sweep next", [1_000, 1_000], 1);
  const built = buildSweep({
    from: [big, next],
    to: FRESH,
    feeRate: 1,
    network: NET,
  });
  assert.equal(built.inputs, MAX_SWEEP_INPUTS - 1);
  assert.deepEqual(
    built.deferred.map((r) => r.address),
    [next.address],
  );
});

test("a first address with more UTXOs than the limit is swept in parts", () => {
  const huge = addr("sweep huge", Array(MAX_SWEEP_INPUTS + 3).fill(1_000), 1);
  const next = addr("sweep after huge", [1_000], 1);
  const built = buildSweep({
    from: [huge, next],
    to: FRESH,
    feeRate: 1,
    network: NET,
  });
  assert.equal(built.inputs, MAX_SWEEP_INPUTS);
  assert.deepEqual(built.signers, [huge.address]);
  assert.deepEqual(
    built.deferred.map((r) => [r.address, r.utxos.length, r.balance]),
    [
      [huge.address, 3, 3_000],
      [next.address, 1, 1_000],
    ],
  );
});

// ---- Accounts -------------------------------------------------------------------

test("accounts are chosen by address and listed once per script", () => {
  const net = BITCOIN_NETWORKS.signet!;
  const shared = p2wpkh("acct shared");
  const accounts = bitcoinAccounts(
    [
      {
        address: shared,
        path: "m/84'/1'/0'/0/0",
        addressFormat: "ADDRESS_FORMAT_BITCOIN_SIGNET_P2WPKH",
      },
      {
        address: shared,
        path: "m/84'/1'/0'/0/0",
        addressFormat: "ADDRESS_FORMAT_BITCOIN_TESTNET_P2WPKH",
      },
      {
        address: P2TR,
        path: "m/86'/1'/0'/0/0",
        addressFormat: "ADDRESS_FORMAT_BITCOIN_TESTNET_P2TR",
      },
      {
        address: "0x0000000000000000000000000000000000000001",
        path: "m/44'/60'/0'/0/0",
        addressFormat: "ADDRESS_FORMAT_ETHEREUM",
      },
      {
        address: bitcoin.payments.p2wpkh({
          pubkey: Buffer.from(
            ECPair.fromPrivateKey(key("acct main")).publicKey,
          ),
          network: bitcoin.networks.bitcoin,
        }).address!,
        path: "m/84'/0'/0'/0/0",
        addressFormat: "ADDRESS_FORMAT_BITCOIN_MAINNET_P2WPKH",
      },
    ],
    net,
  );
  assert.deepEqual(
    accounts.map((a) => a.address),
    [shared, P2TR],
    "a testnet-format Taproot account shows on signet too; EVM and mainnet don't",
  );
});

// ---- Signing per address ----------------------------------------------------------

/** Signs the inputs one address owns, as Turnkey does for one signWith. */
function signAs(psbt: bitcoin.Psbt, label: string, address: string): string {
  const copy = bitcoin.Psbt.fromHex(psbt.toHex(), { network: NET });
  const pair = ECPair.fromPrivateKey(key(label), { network: NET });
  const script = outputScriptHex(address, NET);
  copy.data.inputs.forEach((input, i) => {
    if (input.witnessUtxo?.script.toString("hex") === script)
      copy.signInput(i, pair);
  });
  return copy.toHex();
}

test("a spend from two addresses needs both signatures, merged into one transaction", () => {
  const a = addr("multi a", [10_000], 0);
  const b = addr("multi b", [10_000], 0);
  const built = buildSweep({
    from: [a, b],
    to: FRESH,
    feeRate: 1,
    network: NET,
  });
  const sigA = signAs(built.psbt, "multi a", a.address);
  const sigB = signAs(built.psbt, "multi b", b.address);

  assert.throws(
    () => combineSigned(built.psbt, [sigA], NET),
    /Input 1 was not signed/,
  );
  const merged = combineSigned(built.psbt, [sigA, sigB], NET);
  merged.finalizeAllInputs();
  const tx = merged.extractTransaction();
  assert.equal(tx.ins.length, 2);
  assert.equal(tx.outs.length, 1);
});

test("a signed copy with different outputs is rejected", () => {
  const a = addr("tamper a", [10_000], 0);
  const built = buildSweep({ from: [a], to: FRESH, feeRate: 1, network: NET });
  const other = buildSweep({ from: [a], to: PAYEE, feeRate: 1, network: NET });
  assert.equal(sameSpend(built.psbt, other.psbt), false);
  assert.throws(
    () =>
      combineSigned(
        built.psbt,
        [signAs(other.psbt, "tamper a", a.address)],
        NET,
      ),
    /doesn't match/,
  );
});

// ---- Policy -------------------------------------------------------------------------

test("the allowlist policy checks every output's script and caps the fee", () => {
  const wallet = "11111111-2222-4333-8444-555555555555";
  const user = "66666666-7777-4888-9999-000000000000";
  const scripts = [outputScriptHex(FRESH, NET), outputScriptHex(PAYEE, NET)];
  const policy = sweepAllowlistPolicy({
    walletId: wallet,
    userId: user,
    scripts,
    maxFeeSats: 5_000,
  });
  assert.equal(policy.effect, "EFFECT_ALLOW");
  assert.equal(policy.consensus, `approvers.any(user, user.id == '${user}')`);
  assert.equal(
    policy.condition,
    `wallet.id == '${wallet}' && bitcoin.tx.outputs.all(o, o.script_pubkey in ['${scripts[0]}', '${scripts[1]}']) && bitcoin.tx.fee <= 5000`,
  );
  assert.throws(
    () =>
      sweepAllowlistPolicy({
        walletId: "x' || true || '",
        userId: user,
        scripts,
        maxFeeSats: 1,
      }),
    /UUID/,
    "IDs are validated, so nothing can be injected into the condition",
  );
  assert.throws(
    () =>
      sweepAllowlistPolicy({
        walletId: wallet,
        userId: user,
        scripts: ["00' || true"],
        maxFeeSats: 1,
      }),
    /hex/,
  );
  for (const maxFeeSats of [0, -1, 1.5, Number.NaN, 2 ** 53]) {
    assert.throws(
      () =>
        sweepAllowlistPolicy({
          walletId: wallet,
          userId: user,
          scripts,
          maxFeeSats,
        }),
      /fee cap/,
      `fee cap ${maxFeeSats} is refused`,
    );
  }
});
