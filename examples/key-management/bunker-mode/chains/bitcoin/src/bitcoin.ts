import * as bitcoin from "bitcoinjs-lib";
import * as ecc from "tiny-secp256k1";
import type { BitcoinNetwork } from "../../../src/core/config";
import type { Exposure } from "../../../src/core/exposure";

bitcoin.initEccLib(ecc);

/** P2WPKH outputs below this value are non-standard (dust). */
export const P2WPKH_DUST_SATS = 294;

export type AddressKind =
  | "p2wpkh"
  | "p2wsh"
  | "p2tr"
  | "p2pkh"
  | "p2sh"
  | "unknown";

export function addressKind(
  address: string,
  network: bitcoin.Network,
): AddressKind {
  try {
    const { version, data, prefix } = bitcoin.address.fromBech32(address);
    if (prefix !== network.bech32) return "unknown";
    if (version === 0 && data.length === 20) return "p2wpkh";
    if (version === 0 && data.length === 32) return "p2wsh";
    if (version === 1 && data.length === 32) return "p2tr";
    return "unknown";
  } catch {
    // Not bech32: try base58.
  }
  try {
    const { version } = bitcoin.address.fromBase58Check(address);
    if (version === network.pubKeyHash) return "p2pkh";
    if (version === network.scriptHash) return "p2sh";
  } catch {
    // fall through
  }
  return "unknown";
}

export type AddressStats = {
  chain_stats: { funded_txo_count: number; spent_txo_count: number };
  mempool_stats: { funded_txo_count: number; spent_txo_count: number };
};

/**
 * A P2WPKH address commits to HASH160(publicKey). The key appears only in the
 * witness of a transaction that spends from the address. A Taproot (P2TR)
 * address is different: its output key is the address itself, so it is
 * exposed from the moment it receives funds.
 */
export function classifyBitcoin(input: {
  address: string;
  network: bitcoin.Network;
  stats: AddressStats;
}): Exposure {
  const reasons: string[] = [];
  const kind = addressKind(input.address, input.network);

  if (kind === "p2tr") {
    reasons.push("P2TR (Taproot) addresses contain their public key");
  } else if (kind !== "p2wpkh") {
    reasons.push(
      `address type ${kind} is not the P2WPKH type this example expects`,
    );
  }

  const spent =
    input.stats.chain_stats.spent_txo_count +
    input.stats.mempool_stats.spent_txo_count;
  if (spent > 0) {
    reasons.push(
      `${spent} output(s) have been spent from this address, which published its public key in a witness`,
    );
  }

  return {
    exposed: reasons.length > 0,
    reasons,
    notes: [
      "Also keep the public key out of offchain places: signed messages (BIP-322), shared PSBTs, and xpubs given to watch-only services.",
    ],
  };
}

export type Utxo = {
  txid: string;
  vout: number;
  value: number;
  status: { confirmed: boolean };
};

async function getJson<T>(url: string): Promise<T> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(
      `GET ${url} failed: ${response.status} ${await response.text()}`,
    );
  }
  return (await response.json()) as T;
}

export const mempool = {
  stats: (net: BitcoinNetwork, address: string) =>
    getJson<AddressStats & { address: string }>(
      `${net.mempoolApi}/address/${address}`,
    ),
  utxos: (net: BitcoinNetwork, address: string) =>
    getJson<Utxo[]>(`${net.mempoolApi}/address/${address}/utxo`),
  async txHex(net: BitcoinNetwork, txid: string): Promise<string> {
    const response = await fetch(`${net.mempoolApi}/tx/${txid}/hex`);
    if (!response.ok) throw new Error(`Could not fetch tx ${txid}`);
    return response.text();
  },
  async fastestFeeRate(net: BitcoinNetwork): Promise<number> {
    const fees = await getJson<{ fastestFee: number }>(
      `${net.mempoolApi}/v1/fees/recommended`,
    );
    return Math.max(1, fees.fastestFee);
  },
  async broadcast(net: BitcoinNetwork, txHex: string): Promise<string> {
    const response = await fetch(`${net.mempoolApi}/tx`, {
      method: "POST",
      body: txHex,
    });
    const body = await response.text();
    if (!response.ok) throw new Error(`Broadcast failed: ${body}`);
    return body.trim();
  },
};

/** Virtual size of a transaction with P2WPKH inputs and outputs. */
export function estimateVsize(inputs: number, outputs: number): number {
  return Math.ceil(10.5 + inputs * 68 + outputs * 31);
}

export type SpendInput = Utxo & { txHex: string };

/**
 * Spends every UTXO at `from` to a single output at `to`. Spending them all in
 * one transaction matters: the spend publishes the public key, and anything
 * left at the address afterwards is exposed.
 */
export function buildSweepPsbt(input: {
  utxos: SpendInput[];
  from: string;
  to: string;
  feeRate: number;
  network: bitcoin.Network;
}): { psbt: bitcoin.Psbt; amount: number; fee: number } {
  if (input.utxos.length === 0) throw new Error("Nothing to spend.");
  const total = input.utxos.reduce((sum, u) => sum + u.value, 0);
  const fee = Math.ceil(estimateVsize(input.utxos.length, 1) * input.feeRate);
  const amount = total - fee;
  if (amount < P2WPKH_DUST_SATS) {
    throw new Error(`Balance ${total} sats does not cover the ${fee} sat fee.`);
  }

  const psbt = basePsbt(input.utxos, input.from, input.network);
  psbt.addOutput({
    script: bitcoin.address.toOutputScript(input.to, input.network),
    value: amount,
  });
  return { psbt, amount, fee };
}

/**
 * Pays `amountSats` to `to`, spending every UTXO at `from` and returning the
 * change to `changeAddress`. Used to fund the bunker from an existing wallet.
 */
export function buildPaymentPsbt(input: {
  utxos: SpendInput[];
  from: string;
  to: string;
  amountSats: number;
  changeAddress: string;
  feeRate: number;
  network: bitcoin.Network;
}): { psbt: bitcoin.Psbt; fee: number; change: number } {
  if (input.amountSats < P2WPKH_DUST_SATS) {
    throw new Error(`Amount must be at least ${P2WPKH_DUST_SATS} sats.`);
  }
  const total = input.utxos.reduce((sum, u) => sum + u.value, 0);
  const feeWithChange = Math.ceil(
    estimateVsize(input.utxos.length, 2) * input.feeRate,
  );
  let change = total - input.amountSats - feeWithChange;
  let fee = feeWithChange;
  if (change < P2WPKH_DUST_SATS) {
    // Too small for a change output: give it to the fee instead.
    fee = total - input.amountSats;
    change = 0;
    const minimumFee = Math.ceil(
      estimateVsize(input.utxos.length, 1) * input.feeRate,
    );
    if (fee < minimumFee) {
      throw new Error(
        `Source has ${total} sats; it needs ${input.amountSats + minimumFee} for this payment.`,
      );
    }
  }

  const psbt = basePsbt(input.utxos, input.from, input.network);
  psbt.addOutput({
    script: bitcoin.address.toOutputScript(input.to, input.network),
    value: input.amountSats,
  });
  if (change > 0) {
    psbt.addOutput({
      script: bitcoin.address.toOutputScript(
        input.changeAddress,
        input.network,
      ),
      value: change,
    });
  }
  return { psbt, fee, change };
}

function basePsbt(
  utxos: SpendInput[],
  from: string,
  network: bitcoin.Network,
): bitcoin.Psbt {
  const psbt = new bitcoin.Psbt({ network });
  addP2wpkhInputs(psbt, from, utxos, network);
  return psbt;
}

/** Adds UTXOs held at one P2WPKH address as inputs. */
export function addP2wpkhInputs(
  psbt: bitcoin.Psbt,
  from: string,
  utxos: SpendInput[],
  network: bitcoin.Network,
): void {
  if (addressKind(from, network) !== "p2wpkh") {
    throw new Error(`Only P2WPKH inputs are supported here (got ${from}).`);
  }
  // The input script comes from the address, so building the PSBT does not
  // need the public key.
  const script = bitcoin.address.toOutputScript(from, network);
  for (const utxo of utxos) {
    psbt.addInput({
      hash: utxo.txid,
      index: utxo.vout,
      // The full previous transaction lets the signer check input amounts.
      nonWitnessUtxo: Buffer.from(utxo.txHex, "hex"),
      witnessUtxo: { script, value: utxo.value },
    });
  }
}

export async function loadSpendInputs(
  net: BitcoinNetwork,
  address: string,
): Promise<SpendInput[]> {
  const utxos = await mempool.utxos(net, address);
  return Promise.all(
    utxos.map(async (u) => ({ ...u, txHex: await mempool.txHex(net, u.txid) })),
  );
}

/** Finalizes a PSBT that Turnkey signed and returns the raw transaction. */
export function finalizeSigned(
  signedPsbtHex: string,
  network: bitcoin.Network,
): string {
  const psbt = bitcoin.Psbt.fromHex(signedPsbtHex, { network });
  psbt.finalizeAllInputs();
  return psbt.extractTransaction().toHex();
}
