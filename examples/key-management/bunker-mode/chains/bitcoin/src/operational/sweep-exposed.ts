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
import { heading, run, typedConfirmation } from "../../../../src/core/cli";
import { checkBitcoinAddress } from "../../../../src/core/inspect";
import { mempool } from "../bitcoin";
import { parseOperationalArgs } from "./args";
import {
  assertFresh,
  buildSweep,
  sizingAddress,
  summarize,
  type AddressReport,
} from "./plan";
import { broadcastOrPrint, checkMaxFee, openWallet, withTxHex } from "./wallet";

run(async () => {
  const args = parseOperationalArgs();
  if (args.to.length > 1) throw new Error("Pass at most one --to.");
  const wallet = await openWallet(args.walletId);
  const { net } = wallet;
  const explicitTo = args.to[0]
    ? checkBitcoinAddress("--to", args.to[0], net.network)
    : undefined;
  // --to must be fresh, checked against the chain and the wallet's addresses.
  const checkTo = async (reports: AddressReport[]) =>
    explicitTo &&
    assertFresh({
      address: explicitTo,
      network: net.network,
      stats: await mempool.stats(net, explicitTo),
      walletReports: reports,
      role: "--to",
    });

  const plan = async () => {
    const reports = await wallet.scan();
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
  await checkTo(preview.reports);
  console.log(
    `Destination: ${explicitTo ?? `a new account at ${wallet.nextChangePath()} (created just before signing)`}`,
  );
  const feeRate = args.feeRate ?? (await mempool.fastestFeeRate(net));
  const sweep = (from: AddressReport[], to: string) =>
    buildSweep({ from, to, feeRate, network: net.network });
  // Size the preview with the real destination, or a stand-in of the same size.
  const draft = sweep(
    preview.sweepable,
    explicitTo ?? sizingAddress(net.network),
  );
  console.log(
    `One transaction: ${draft.inputs} input(s), ${draft.amount} sats out, fee ${draft.fee} sats (${feeRate} sat/vB), ${draft.signers.length} signature request(s)`,
  );
  if (draft.deferred.length > 0) {
    const left = draft.deferred.reduce((n, r) => n + r.utxos.length, 0);
    console.log(
      `${left} UTXO(s) at ${draft.deferred.length} address(es) left for the next run (input limit).`,
    );
  }
  checkMaxFee(draft.fee, args.maxFee);
  if (args.dryRun) {
    console.log("\n[dry-run] nothing was created, signed or broadcast.");
    return;
  }
  if (!(await typedConfirmation("SWEEP", args.confirm))) return;

  const to =
    explicitTo ?? (await wallet.createFreshAddress(preview.reports)).address;
  if (!explicitTo) console.log(`New destination address: ${to}`);

  // Rebuild just before signing: sweep whatever is there now.
  const current = await plan();
  if (current.sweepable.length === 0) {
    console.log("Nothing left to sweep.");
    return;
  }
  await checkTo(current.reports);
  const built = sweep(current.sweepable, to);
  if (built.inputs !== draft.inputs || built.amount !== draft.amount) {
    console.log(
      `The exposed UTXOs changed since the preview; sweeping what is there now: ${built.inputs} input(s), ${built.amount} sats, fee ${built.fee} sats.`,
    );
  }
  checkMaxFee(built.fee, args.maxFee);

  heading("Signing");
  await broadcastOrPrint(net, await wallet.sign(built));
  console.log(
    "Run btc:scan again later: anything sent to those old addresses in future is exposed too.",
  );
});
