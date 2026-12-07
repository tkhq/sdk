/**
 * Move every coin held under a revealed key to a fresh address.
 *
 *   pnpm btc:sweep-exposed --wallet <walletId> [--fee-rate <sat/vB>] [--dry-run]
 *   pnpm btc:sweep-exposed --wallet <walletId> --to <bunker address>
 *   pnpm btc:sweep-exposed ... --confirm SWEEP   (skip the typed confirmation)
 *
 * "Exposed" means the scan found the address has spent, or it is Taproot.
 * All UTXOs at those addresses go to one output, in one transaction (up to
 * 500 inputs per run; rerun for the rest). The destination is a new wallet
 * account at the next unused change path, or --to, which must be P2WPKH,
 * unused and not one of the swept addresses: a bunker address works.
 *
 * Like the bunker exit, it rebuilds just before signing, so anything that
 * arrived at those addresses since the preview is swept too.
 */
import prompts from "prompts";
import { heading, run } from "../../../../src/core/cli";
import { loadBitcoinNetwork } from "../../../../src/core/config";
import { checkBitcoinAddress } from "../../../../src/core/inspect";
import { mempool } from "../bitcoin";
import { parseOperationalArgs } from "./args";
import {
  assertFresh,
  buildSweep,
  nextChangePath,
  sameSpend,
  sizingAddress,
  summarize,
} from "./plan";
import {
  bitcoinAccounts,
  broadcastOrPrint,
  createFreshAddress,
  listAccounts,
  operationalClient,
  scanWallet,
  signAndFinalize,
  withTxHex,
} from "./wallet";

run(async () => {
  const args = parseOperationalArgs();
  const net = loadBitcoinNetwork();
  if (args.to.length > 1) throw new Error("Pass at most one --to.");
  const explicitTo = args.to[0]
    ? checkBitcoinAddress("--to", args.to[0], net.network)
    : undefined;
  const { client, organizationId } = operationalClient();
  const allAccounts = await listAccounts(client, organizationId, args.walletId);

  const plan = async () => {
    const reports = await scanWallet(net, bitcoinAccounts(allAccounts, net));
    const { exposedWithFunds, unsweepable } = summarize(reports);
    const sweepable = await withTxHex(
      net,
      exposedWithFunds.filter((r) => r.kind === "p2wpkh"),
    );
    return { reports, sweepable, unsweepable };
  };

  heading(`Sweep exposed addresses in wallet ${args.walletId} (${net.label})`);
  const preview = await plan();
  if (preview.unsweepable.length > 0) {
    console.log(
      `Skipping ${preview.unsweepable.length} exposed non-P2WPKH address(es) this example can't spend: ${preview.unsweepable.map((r) => r.address).join(", ")}`,
    );
  }
  if (preview.sweepable.length === 0) {
    console.log(
      "Nothing to sweep: no P2WPKH address with a revealed key holds funds.",
    );
    return;
  }
  for (const r of preview.sweepable) {
    console.log(
      `  ${r.address}  ${r.balance} sats in ${r.utxos.length} UTXO(s)  (${r.status})`,
    );
  }

  if (explicitTo) {
    assertFresh({
      address: explicitTo,
      network: net.network,
      stats: await mempool.stats(net, explicitTo),
      walletReports: preview.reports,
      role: "--to",
    });
    console.log(`Destination: ${explicitTo}`);
  } else {
    console.log(
      `Destination: a new account at ${nextChangePath(
        net.path,
        allAccounts.map((a) => a.path),
      )} (created just before signing)`,
    );
  }
  const feeRate = args.feeRate ?? (await mempool.fastestFeeRate(net));
  // Size the preview with the real destination, or a stand-in of the same size.
  const draft = buildSweep({
    from: preview.sweepable,
    to: explicitTo ?? sizingAddress(net.network),
    feeRate,
    network: net.network,
  });
  console.log(
    `One transaction: ${draft.inputs} input(s), ${draft.amount} sats out, fee ${draft.fee} sats (${feeRate} sat/vB)`,
  );
  if (draft.deferred.length > 0) {
    const left = draft.deferred.reduce((n, r) => n + r.utxos.length, 0);
    console.log(
      `${left} UTXO(s) at ${draft.deferred.length} address(es) left for the next run (input limit).`,
    );
  }
  if (args.maxFee !== undefined && draft.fee > args.maxFee) {
    throw new Error(
      `The fee ${draft.fee} sats is above --max-fee ${args.maxFee}.`,
    );
  }
  if (args.dryRun) {
    console.log(
      `Signatures needed: one signTransaction per swept address (${draft.signers.length})`,
    );
    console.log("\n[dry-run] nothing was created, signed or broadcast.");
    return;
  }

  const typed = args.confirm ?? (await ask("Type SWEEP to continue"));
  if (typed !== "SWEEP") {
    console.log("Cancelled.");
    return;
  }

  const to =
    explicitTo ??
    (
      await createFreshAddress({
        client,
        organizationId,
        walletId: args.walletId,
        net,
        allAccounts,
        reports: preview.reports,
      })
    ).address;
  if (!explicitTo) console.log(`New destination address: ${to}`);

  // Rebuild just before signing: sweep whatever is there now.
  const current = await plan();
  if (current.sweepable.length === 0) {
    console.log("Nothing left to sweep.");
    return;
  }
  if (explicitTo) {
    // Check the destination again: it may have been used since the preview.
    assertFresh({
      address: explicitTo,
      network: net.network,
      stats: await mempool.stats(net, explicitTo),
      walletReports: current.reports,
      role: "--to",
    });
  }
  const built = buildSweep({
    from: current.sweepable,
    to,
    feeRate,
    network: net.network,
  });
  const planned = buildSweep({
    from: preview.sweepable,
    to,
    feeRate,
    network: net.network,
  });
  if (!sameSpend(planned.psbt, built.psbt)) {
    console.log(
      `The exposed UTXOs changed since the preview; sweeping what is there now: ${built.inputs} input(s), ${built.amount} sats, fee ${built.fee} sats.`,
    );
  }
  if (args.maxFee !== undefined && built.fee > args.maxFee) {
    throw new Error(
      `The fee ${built.fee} sats is above --max-fee ${args.maxFee}. Nothing was signed.`,
    );
  }

  heading("Signing");
  const raw = await signAndFinalize({
    client,
    organizationId,
    psbt: built.psbt,
    signers: built.signers,
    network: net.network,
  });
  await broadcastOrPrint(net, raw);
  console.log(
    "Run btc:scan again later: anything sent to those old addresses in future is exposed too.",
  );
});

async function ask(message: string): Promise<string | undefined> {
  return (
    (await prompts({ type: "text", name: "value", message })) as {
      value?: string;
    }
  ).value;
}
