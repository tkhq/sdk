/**
 * Bitcoin bunker exit: one transaction that spends every UTXO at the bunker
 * address to a single P2WPKH output, at the next-block fee rate.
 * BTC_BROADCAST=print prints the signed transaction instead of broadcasting
 * it, for private submission to a miner.
 */
import { heading, printBody } from "../../../../src/core/cli";
import {
  approveExit,
  requireApprovers,
  type ExitContext,
  type ExitStep,
} from "../../../../src/core/exit";
import { isP2wpkh, sameBitcoinAddress } from "../../../../src/core/inspect";
import { resultOf } from "../../../../src/core/quorum";
import { markBurned } from "../../../../src/core/state";
import {
  classifyBitcoin,
  finalizeSigned,
  loadSpendInputs,
  mempool,
} from "../bitcoin";
import { buildSweep } from "../operational/plan";

/** Returns reasons to refuse the destination; throws if it is the bunker. */
export async function checkBitcoinDestination(
  ctx: ExitContext,
  to: string,
): Promise<string[]> {
  const network = ctx.networks.bitcoin.network;
  if (sameBitcoinAddress(to, ctx.state.accounts.bitcoin.address, network)) {
    throw new Error("EXIT_BTC_ADDRESS is the bunker itself.");
  }
  const refusals: string[] = [];
  if (!isP2wpkh(to, network)) {
    refusals.push(
      `EXIT_BTC_ADDRESS ${to} is not P2WPKH, so it may not keep its public key hidden`,
    );
  }
  const stats = await mempool.stats(ctx.networks.bitcoin, to);
  if (classifyBitcoin({ address: to, network, stats }).exposed) {
    refusals.push(`EXIT_BTC_ADDRESS ${to} has already revealed its public key`);
  }
  return refusals;
}

export async function planBitcoinExit(
  ctx: ExitContext,
  to: string,
): Promise<ExitStep | undefined> {
  const { networks, organizationId } = ctx;
  const network = networks.bitcoin.network;
  const from = ctx.state.accounts.bitcoin.address;
  const build = async () => {
    const utxos = await loadSpendInputs(networks.bitcoin, from);
    if (utxos.length === 0) return undefined;
    const feeRate = await mempool.fastestFeeRate(networks.bitcoin);
    const balance = utxos.reduce((sum, u) => sum + u.value, 0);
    const built = buildSweep({
      from: [{ address: from, kind: "p2wpkh", utxos, balance }],
      to,
      feeRate,
      network,
    });
    if (built.deferred.length > 0) {
      throw new Error(
        `The bunker holds ${utxos.length} UTXOs, more than this example puts in one transaction. Exiting in parts would leave the rest under a revealed key, so build a single larger transaction with your own tooling.`,
      );
    }
    return { utxos, feeRate, ...built };
  };
  const body = (psbtHex: string) => ({
    organizationId,
    signWith: from,
    unsignedTransaction: psbtHex,
    type: "TRANSACTION_TYPE_BITCOIN" as const,
  });

  const preview = await build();
  if (!preview) {
    console.log("Bitcoin: nothing to move.");
    return undefined;
  }
  console.log(
    `Bitcoin: ${preview.utxos.length} UTXO(s), ${preview.amount} sats to ${to}, fee ${preview.fee} sats (${preview.feeRate} sat/vB, next-block estimate)`,
  );
  if (preview.utxos.some((u) => !u.status.confirmed)) {
    console.log("  note: some UTXOs are unconfirmed; the sweep includes them.");
  }
  if (ctx.dryRun) {
    printBody(
      "signTransaction (proposed by approver 1)",
      body(preview.psbt.toHex()),
    );
  }

  return async () => {
    heading("Bitcoin exit");
    const [approver1, approver2] = requireApprovers(ctx);
    const current = await build(); // re-read UTXOs and fees just before signing
    if (!current) {
      console.log("Bitcoin: nothing left to move.");
      return;
    }
    const proposal = await approver1.signTransaction(
      body(current.psbt.toHex()),
    );
    const done = await approveExit(
      "bitcoin",
      proposal,
      organizationId,
      approver2,
    );
    const { signedTransaction } = resultOf<{ signedTransaction: string }>(
      done,
      "signTransactionResult",
    );
    markBurned("bitcoin", "signed, not yet broadcast");
    const raw = finalizeSigned(signedTransaction, network);
    if (process.env.BTC_BROADCAST === "print") {
      // For private submission: give this to a miner's private service.
      console.log(`Signed transaction (not broadcast):\n${raw}`);
      return;
    }
    const txid = await mempool.broadcast(networks.bitcoin, raw);
    markBurned("bitcoin", txid);
    console.log(`Broadcast: ${networks.bitcoin.explorer}/tx/${txid}`);
  };
}
