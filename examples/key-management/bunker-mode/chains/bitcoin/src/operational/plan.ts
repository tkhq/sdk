/**
 * Bitcoin operational wallets: the pure logic, with no network or Turnkey
 * calls, so every rule is unit-tested.
 *
 * An everyday wallet has to sign, and every spend reveals the spending
 * address's public key. Bunker mode still helps if the wallet follows three
 * rules:
 *
 *  1. Spend every UTXO at an address at once. Coins left behind sit under a
 *     key that is now public.
 *  2. Send change to a fresh address, never back to an address that spent.
 *  3. Keep scanning: anything that lands at an address that already spent
 *     (a late deposit, say) is exposed, so sweep it to a fresh address.
 */
import * as bitcoin from "bitcoinjs-lib";
import {
  addP2wpkhInputs,
  addressKind,
  estimateVsize,
  P2WPKH_DUST_SATS,
  type AddressKind,
  type AddressStats,
  type SpendInput,
} from "../bitcoin";

export type AddressStatus =
  /** Never received anything. */
  | "unused"
  /** Received, never spent: only a hash of the key is public. */
  | "receive-only"
  /** Has spent: the key is in a witness (or script) onchain. */
  | "spent"
  /** P2TR: the address itself is the (tweaked) public key. */
  | "key-in-address"
  /** A format this example doesn't recognize; treated as exposed. */
  | "unknown-type";

export function addressStatus(
  kind: AddressKind,
  stats: AddressStats,
): AddressStatus {
  if (kind === "p2tr") return "key-in-address";
  if (kind === "unknown") return "unknown-type";
  // P2WPKH, P2PKH, P2SH and P2WSH commit to a hash; spending reveals what
  // was behind it.
  const spent =
    stats.chain_stats.spent_txo_count + stats.mempool_stats.spent_txo_count;
  if (spent > 0) return "spent";
  const funded =
    stats.chain_stats.funded_txo_count + stats.mempool_stats.funded_txo_count;
  return funded > 0 ? "receive-only" : "unused";
}

export function isExposed(status: AddressStatus): boolean {
  return (
    status === "spent" ||
    status === "key-in-address" ||
    status === "unknown-type"
  );
}

export type AddressReport = {
  address: string;
  path: string;
  kind: AddressKind;
  status: AddressStatus;
  exposed: boolean;
  utxos: SpendInput[];
  balance: number;
};

export function report(input: {
  address: string;
  path: string;
  network: bitcoin.Network;
  stats: AddressStats;
  utxos: SpendInput[];
}): AddressReport {
  const kind = addressKind(input.address, input.network);
  const status = addressStatus(kind, input.stats);
  return {
    address: input.address,
    path: input.path,
    kind,
    status,
    exposed: isExposed(status),
    utxos: input.utxos,
    balance: input.utxos.reduce((sum, u) => sum + u.value, 0),
  };
}

export function summarize(reports: AddressReport[]): {
  exposedBalance: number;
  hiddenBalance: number;
  exposedWithFunds: AddressReport[];
  /** Exposed and holding funds, but not P2WPKH, so this example can't sweep them. */
  unsweepable: AddressReport[];
} {
  const exposedWithFunds = reports.filter((r) => r.exposed && r.balance > 0);
  return {
    exposedBalance: exposedWithFunds.reduce((s, r) => s + r.balance, 0),
    hiddenBalance: reports
      .filter((r) => !r.exposed)
      .reduce((s, r) => s + r.balance, 0),
    exposedWithFunds,
    unsweepable: exposedWithFunds.filter((r) => r.kind !== "p2wpkh"),
  };
}

// ---- Fresh addresses --------------------------------------------------------

/**
 * The path for a new change address: the next unused index on the change
 * branch (…/1/i) of the BIP-84 account in `receivePath` (for example
 * m/84'/1'/0'/0/0). "Next" is one past the highest index any existing account
 * uses on that branch, so a fresh account can never repeat a used path.
 */
export function nextChangePath(
  receivePath: string,
  existingPaths: string[],
): string {
  const parts = pathParts(receivePath);
  if (parts.length !== 6 || parts[0] !== "m") {
    throw new Error(
      `Expected a BIP-84 path like m/84'/1'/0'/0/0, got ${receivePath}`,
    );
  }
  const account = parts.slice(0, 4);
  let highest = -1;
  for (const path of existingPaths) {
    const p = pathParts(path);
    if (p.length !== 6 || p[4] !== "1") continue;
    if (p.slice(0, 4).some((c, i) => c !== account[i])) continue;
    // A non-hardened index; a hardened one ("5'") is a different key.
    if (!/^\d+$/.test(p[5]!)) continue;
    highest = Math.max(highest, Number(p[5]));
  }
  return `${account.join("/")}/1/${highest + 1}`;
}

/**
 * Splits a derivation path into comparable parts: `h` and `H` become `'`, and
 * numbers lose leading zeros, so m/84h/1h/0h/1/7 matches m/84'/1'/0'/1/7.
 */
function pathParts(path: string): string[] {
  return path.split("/").map((c) => {
    const m = /^(\d+)(['hH]?)$/.exec(c.trim());
    return m ? `${Number(m[1])}${m[2] ? "'" : ""}` : c.trim();
  });
}

/**
 * Throws unless `address` is safe to receive change or a sweep: P2WPKH, not
 * one of the wallet's used or exposed addresses, and unused onchain.
 */
export function assertFresh(input: {
  address: string;
  network: bitcoin.Network;
  stats: AddressStats;
  walletReports: AddressReport[];
  role: string;
}): void {
  const { address, network, role } = input;
  if (addressKind(address, network) !== "p2wpkh") {
    throw new Error(`${role} ${address} is not P2WPKH.`);
  }
  const status = addressStatus("p2wpkh", input.stats);
  if (status !== "unused") {
    throw new Error(`${role} ${address} is not fresh (${status}).`);
  }
  const script = outputScriptHex(address, network);
  const known = input.walletReports.find(
    (r) =>
      r.kind !== "unknown" &&
      outputScriptHex(r.address, network) === script &&
      r.status !== "unused",
  );
  if (known) {
    throw new Error(
      `${role} ${address} has been used before (${known.status}).`,
    );
  }
}

/**
 * A P2WPKH address nobody controls, the same size as a real one: used only to
 * size fees in a dry run, before the real fresh address exists. Never signed
 * for or paid.
 */
export function sizingAddress(network: bitcoin.Network): string {
  return bitcoin.payments.p2wpkh({ hash: Buffer.alloc(20, 0xbb), network })
    .address!;
}

export function outputScriptHex(
  address: string,
  network: bitcoin.Network,
): string {
  return bitcoin.address.toOutputScript(address, network).toString("hex");
}

// ---- Selecting what to spend -------------------------------------------------

/**
 * Picks whole addresses to fund a payment: every UTXO at a chosen address is
 * spent, never some of them. Already-exposed addresses go first (spending
 * them reveals nothing new and moves their coins to a fresh address), then
 * the fewest hidden addresses, largest balance first, since each one spent
 * reveals another key.
 */
export function selectAddresses(input: {
  candidates: AddressReport[];
  amountSats: number;
  feeRate: number;
}): { selected: AddressReport[]; inputs: number; total: number } {
  const spendable = input.candidates.filter(
    (r) => r.kind === "p2wpkh" && r.balance > 0,
  );
  const byBalance = (a: AddressReport, b: AddressReport) =>
    b.balance - a.balance;
  const ordered = [
    ...spendable.filter((r) => r.exposed).sort(byBalance),
    ...spendable.filter((r) => !r.exposed).sort(byBalance),
  ];
  const selected: AddressReport[] = [];
  let total = 0;
  let inputs = 0;
  for (const r of ordered) {
    selected.push(r);
    total += r.balance;
    inputs += r.utxos.length;
    // Enough for the payment alone: if there's too little left for change,
    // buildSend adds it to the fee rather than revealing another key.
    const fee = Math.ceil(estimateVsize(inputs, 1) * input.feeRate);
    if (total >= input.amountSats + fee) return { selected, inputs, total };
  }
  const fee = Math.ceil(estimateVsize(Math.max(inputs, 1), 1) * input.feeRate);
  throw new Error(
    `Not enough in spendable P2WPKH addresses: have ${total} sats, need ${input.amountSats + fee} (amount plus about ${fee} fee).`,
  );
}

// ---- Building transactions ---------------------------------------------------

export type Built = {
  psbt: bitcoin.Psbt;
  inputs: number;
  fee: number;
  /** Each address whose UTXOs are spent; each must sign its own inputs. */
  signers: string[];
};

/**
 * Pays `amountSats` to `to` from the selected addresses, spending all their
 * UTXOs, with the remainder to `changeAddress` (a fresh address). Change
 * below the dust limit goes to the fee instead.
 */
export function buildSend(input: {
  from: AddressReport[];
  to: string;
  amountSats: number;
  changeAddress: string;
  feeRate: number;
  network: bitcoin.Network;
}): Built & { change: number } {
  if (input.amountSats < P2WPKH_DUST_SATS) {
    throw new Error(`Amount must be at least ${P2WPKH_DUST_SATS} sats.`);
  }
  const { psbt, inputs, total, signers } = withInputs(
    input.from,
    input.network,
  );
  const toScript = outputScriptHex(input.to, input.network);
  const changeScript = outputScriptHex(input.changeAddress, input.network);
  if (toScript === changeScript) {
    throw new Error("The recipient and the change address are the same.");
  }
  for (const r of input.from) {
    if (outputScriptHex(r.address, input.network) === changeScript) {
      throw new Error(
        `Change can't go back to ${r.address}, which this spend reveals.`,
      );
    }
  }

  let fee = Math.ceil(estimateVsize(inputs, 2) * input.feeRate);
  let change = total - input.amountSats - fee;
  if (change < P2WPKH_DUST_SATS) {
    fee = total - input.amountSats;
    change = 0;
    const minimum = Math.ceil(estimateVsize(inputs, 1) * input.feeRate);
    if (fee < minimum) {
      throw new Error(
        `Have ${total} sats; need ${input.amountSats + minimum}.`,
      );
    }
  }
  psbt.addOutput({
    script: Buffer.from(toScript, "hex"),
    value: input.amountSats,
  });
  if (change > 0) {
    psbt.addOutput({ script: Buffer.from(changeScript, "hex"), value: change });
  }
  return { psbt, inputs, fee, change, signers };
}

/** Largest number of inputs to put in one sweep (well under standard size). */
export const MAX_SWEEP_INPUTS = 500;

/**
 * Moves every UTXO at the given addresses to one output at `to`. If there are
 * more than MAX_SWEEP_INPUTS UTXOs, sweeps whole addresses up to that limit
 * and reports the rest as left for the next run. A first address that alone
 * has more UTXOs than the limit is swept in parts: its key is already
 * revealed, so leaving some of its coins for the next run reveals nothing new.
 */
export function buildSweep(input: {
  from: AddressReport[];
  to: string;
  feeRate: number;
  network: bitcoin.Network;
}): Built & { amount: number; deferred: AddressReport[] } {
  const included: AddressReport[] = [];
  const deferred: AddressReport[] = [];
  let count = 0;
  for (const r of input.from) {
    if (r.kind !== "p2wpkh" || r.utxos.length === 0) continue;
    if (count === 0 && r.utxos.length > MAX_SWEEP_INPUTS) {
      const [now, later] = splitUtxos(r, MAX_SWEEP_INPUTS);
      included.push(now);
      deferred.push(later);
      count = MAX_SWEEP_INPUTS;
      continue;
    }
    if (count + r.utxos.length > MAX_SWEEP_INPUTS) {
      deferred.push(r);
      continue;
    }
    included.push(r);
    count += r.utxos.length;
  }
  if (included.length === 0) throw new Error("Nothing to sweep.");
  const toScript = outputScriptHex(input.to, input.network);
  for (const r of included) {
    if (outputScriptHex(r.address, input.network) === toScript) {
      throw new Error(
        `The sweep destination ${input.to} is one of the addresses being swept.`,
      );
    }
  }
  const { psbt, inputs, total, signers } = withInputs(included, input.network);
  const fee = Math.ceil(estimateVsize(inputs, 1) * input.feeRate);
  const amount = total - fee;
  if (amount < P2WPKH_DUST_SATS) {
    throw new Error(`The swept ${total} sats don't cover the ${fee} sat fee.`);
  }
  psbt.addOutput({ script: Buffer.from(toScript, "hex"), value: amount });
  return { psbt, inputs, fee, amount, signers, deferred };
}

/** Splits an exposed address's UTXOs into the first `n` and the rest. */
function splitUtxos(
  r: AddressReport,
  n: number,
): [AddressReport, AddressReport] {
  const part = (utxos: AddressReport["utxos"]): AddressReport => ({
    ...r,
    utxos,
    balance: utxos.reduce((sum, u) => sum + u.value, 0),
  });
  return [part(r.utxos.slice(0, n)), part(r.utxos.slice(n))];
}

function withInputs(
  from: AddressReport[],
  network: bitcoin.Network,
): { psbt: bitcoin.Psbt; inputs: number; total: number; signers: string[] } {
  const psbt = new bitcoin.Psbt({ network });
  let total = 0;
  let inputs = 0;
  const signers: string[] = [];
  for (const r of from) {
    if (r.utxos.length === 0) continue;
    if (r.utxos.some((u) => !u.txHex)) {
      throw new Error(`Previous transactions for ${r.address} weren't loaded.`);
    }
    // All of the address's UTXOs, never a subset.
    addP2wpkhInputs(psbt, r.address, r.utxos, network);
    total += r.balance;
    inputs += r.utxos.length;
    signers.push(r.address);
  }
  if (inputs === 0) throw new Error("No UTXOs to spend.");
  return { psbt, inputs, total, signers };
}

/**
 * Compares a rebuilt transaction with the one that was previewed and
 * confirmed. The rebuild happens just before signing, so a change in the
 * inputs or outputs means something moved in between: stop and rerun.
 */
export function sameSpend(a: bitcoin.Psbt, b: bitcoin.Psbt): boolean {
  const ins = (p: bitcoin.Psbt) =>
    p.txInputs
      .map((i) => `${Buffer.from(i.hash).reverse().toString("hex")}:${i.index}`)
      .sort()
      .join(",");
  const outs = (p: bitcoin.Psbt) =>
    p.txOutputs.map((o) => `${o.script.toString("hex")}=${o.value}`).join(",");
  return ins(a) === ins(b) && outs(a) === outs(b);
}

/**
 * Turnkey signs only the inputs that belong to the `signWith` address, so a
 * spend from several addresses is signed once per address. This merges the
 * signed copies and checks that every input is signed and the outputs are
 * unchanged.
 */
export function combineSigned(
  unsigned: bitcoin.Psbt,
  signedHex: string[],
  network: bitcoin.Network,
): bitcoin.Psbt {
  const merged = bitcoin.Psbt.fromHex(unsigned.toHex(), { network });
  for (const hex of signedHex) {
    const signed = bitcoin.Psbt.fromHex(hex, { network });
    if (!sameSpend(unsigned, signed)) {
      throw new Error(
        "A signed copy doesn't match the transaction that was sent for signing.",
      );
    }
    merged.combine(signed);
  }
  merged.data.inputs.forEach((input, i) => {
    if (!input.partialSig || input.partialSig.length === 0) {
      throw new Error(`Input ${i} was not signed.`);
    }
  });
  return merged;
}
