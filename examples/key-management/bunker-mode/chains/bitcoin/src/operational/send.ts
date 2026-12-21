/**
 * Pay from a Bitcoin wallet with single-use change.
 *
 *   pnpm btc:send --wallet <walletId> --to <address> --amount <sats> [--fee-rate <sat/vB>] [--max-fee <sats>] [--dry-run]
 *   pnpm btc:send ... --confirm SEND     (skip the typed confirmation)
 *
 * - Spends whole addresses: every UTXO at each chosen address, so nothing is
 *   left under a key this spend reveals. Already-exposed addresses are used
 *   first.
 * - Sends the change to a new wallet account at the next unused change path,
 *   never to an address that has been used.
 * - Rebuilds the transaction just before signing and stops if anything
 *   changed since the preview.
 */
import { heading, run, typedConfirmation } from "../../../../src/core/cli";
import { checkBitcoinAddress } from "../../../../src/core/inspect";
import { mempool } from "../bitcoin";
import { parseOperationalArgs, positiveInt } from "./args";
import {
  buildSend,
  outputScriptHex,
  sameSpend,
  selectAddresses,
  sizingAddress,
  type AddressReport,
} from "./plan";
import { broadcastOrPrint, checkMaxFee, openWallet, withTxHex } from "./wallet";

run(async () => {
  const args = parseOperationalArgs();
  if (args.to.length !== 1)
    throw new Error("Pass one recipient: --to <address>.");
  if (!args.amount) throw new Error("Pass the amount: --amount <sats>.");
  const amountSats = positiveInt("--amount", args.amount);
  const wallet = await openWallet(args.walletId);
  const { net } = wallet;
  const to = checkBitcoinAddress("--to", args.to[0]!, net.network);
  const toScript = outputScriptHex(to, net.network);

  // The rebuild passes the preview's fee rate, so a moving estimate can't
  // change which addresses are chosen.
  const plan = async (fixedFeeRate?: number) => {
    const reports = await wallet.scan();
    const feeRate =
      fixedFeeRate ?? args.feeRate ?? (await mempool.fastestFeeRate(net));
    const own = reports.find(
      (r) => outputScriptHex(r.address, net.network) === toScript,
    );
    if (own && own.status !== "unused") {
      throw new Error(
        `--to ${to} is one of this wallet's own addresses and has been used (${own.status}). Pay yourself at a fresh address instead.`,
      );
    }
    const { selected } = selectAddresses({
      candidates: reports,
      amountSats,
      feeRate,
    });
    return { reports, feeRate, selected: await withTxHex(net, selected) };
  };
  const build = (
    p: { selected: AddressReport[]; feeRate: number },
    changeAddress: string,
  ) =>
    buildSend({
      from: p.selected,
      to,
      amountSats,
      changeAddress,
      feeRate: p.feeRate,
      network: net.network,
    });

  heading(`Pay ${amountSats} sats to ${to} on ${net.label}`);
  const preview = await plan();
  console.log("Spending every UTXO at:");
  for (const r of preview.selected) {
    console.log(
      `  ${r.address}  ${r.balance} sats in ${r.utxos.length} UTXO(s)  ${r.exposed ? "(already exposed)" : "(reveals this key)"}`,
    );
  }
  console.log(
    `Change: to a new account at ${wallet.nextChangePath()} (created just before signing)`,
  );
  // Fee and change, with a stand-in change address of the same size.
  const draft = build(preview, sizingAddress(net.network));
  console.log(
    `Fee: ${draft.fee} sats at ${preview.feeRate} sat/vB; change: ${draft.change} sats; ${draft.signers.length} signature request(s)`,
  );
  checkMaxFee(draft.fee, args.maxFee);
  if (args.dryRun) {
    console.log("\n[dry-run] nothing was created, signed or broadcast.");
    return;
  }
  if (!(await typedConfirmation("SEND", args.confirm))) return;

  // The change address is created only now, after confirmation.
  const change = await wallet.createFreshAddress(preview.reports);
  console.log(`New change address: ${change.address} (${change.path})`);

  // Re-read the chain just before signing; stop if the spend would change.
  const planned = build(preview, change.address);
  const rebuilt = build(await plan(preview.feeRate), change.address);
  if (!sameSpend(planned.psbt, rebuilt.psbt)) {
    throw new Error(
      `The wallet's UTXOs changed since the preview. Nothing was signed; run the command again. The new change address ${change.address} was never used, so its key is still hidden; the next run creates another one.`,
    );
  }

  heading("Signing");
  const broadcast = await broadcastOrPrint(net, await wallet.sign(rebuilt));
  const spent = rebuilt.signers.join(", ");
  console.log(
    broadcast
      ? `The input addresses (${spent}) have now revealed their keys and are empty. Don't reuse them.`
      : `Not broadcast yet: the input addresses (${spent}) reveal their keys once you submit it, and stay hidden until then. Don't reuse them either way.`,
  );
});
