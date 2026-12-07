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
import prompts from "prompts";
import { heading, run } from "../../../../src/core/cli";
import { loadBitcoinNetwork } from "../../../../src/core/config";
import { checkBitcoinAddress } from "../../../../src/core/inspect";
import { mempool } from "../bitcoin";
import { parseOperationalArgs, positiveInt } from "./args";
import {
  buildSend,
  nextChangePath,
  outputScriptHex,
  sameSpend,
  selectAddresses,
  sizingAddress,
  type AddressReport,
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
  if (args.to.length !== 1)
    throw new Error("Pass one recipient: --to <address>.");
  if (!args.amount) throw new Error("Pass the amount: --amount <sats>.");
  const to = checkBitcoinAddress("--to", args.to[0]!, net.network);
  const amountSats = positiveInt("--amount", args.amount);
  const { client, organizationId } = operationalClient();

  const allAccounts = await listAccounts(client, organizationId, args.walletId);
  // The rebuild passes the preview's fee rate, so a moving estimate can't
  // change which addresses are chosen.
  const plan = async (fixedFeeRate?: number) => {
    const reports = await scanWallet(net, bitcoinAccounts(allAccounts, net));
    const feeRate =
      fixedFeeRate ?? args.feeRate ?? (await mempool.fastestFeeRate(net));
    const own = reports.find(
      (r) =>
        outputScriptHex(r.address, net.network) ===
        outputScriptHex(to, net.network),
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

  heading(`Pay ${amountSats} sats to ${to} on ${net.label}`);
  const preview = await plan();
  describe(preview.selected);
  const changePath = nextChangePath(
    net.path,
    allAccounts.map((a) => a.path),
  );
  console.log(
    `Change: to a new account at ${changePath} (created just before signing)`,
  );
  console.log(`Fee rate: ${preview.feeRate} sat/vB`);

  if (args.dryRun) {
    // Fee and change with a stand-in change address of the same size.
    const draft = buildSend({
      from: preview.selected,
      to,
      amountSats,
      changeAddress: sizingAddress(net.network),
      feeRate: preview.feeRate,
      network: net.network,
    });
    console.log(`Fee: ${draft.fee} sats; change: ${draft.change} sats`);
    checkMaxFee(draft.fee, args.maxFee);
    console.log(
      `Signatures needed: one signTransaction per input address (${draft.signers.length})`,
    );
    console.log("\n[dry-run] nothing was created, signed or broadcast.");
    return;
  }

  const typed = args.confirm ?? (await ask("Type SEND to continue"));
  if (typed !== "SEND") {
    console.log("Cancelled.");
    return;
  }

  // The change address is created only now, after confirmation.
  const change = await createFreshAddress({
    client,
    organizationId,
    walletId: args.walletId,
    net,
    allAccounts,
    reports: preview.reports,
  });
  console.log(`New change address: ${change.address} (${change.path})`);

  const build = (selected: AddressReport[], feeRate: number) =>
    buildSend({
      from: selected,
      to,
      amountSats,
      changeAddress: change.address,
      feeRate,
      network: net.network,
    });
  const planned = build(preview.selected, preview.feeRate);
  // Re-read the chain just before signing; stop if the spend would change.
  const current = await plan(preview.feeRate);
  const rebuilt = build(current.selected, preview.feeRate);
  if (!sameSpend(planned.psbt, rebuilt.psbt)) {
    throw new Error(
      `The wallet's UTXOs changed since the preview. Nothing was signed; run the command again. The new change address ${change.address} was never used, so its key is still hidden; the next run creates another one.`,
    );
  }
  console.log(`Fee: ${rebuilt.fee} sats; change: ${rebuilt.change} sats`);
  checkMaxFee(rebuilt.fee, args.maxFee);

  heading("Signing");
  const raw = await signAndFinalize({
    client,
    organizationId,
    psbt: rebuilt.psbt,
    signers: rebuilt.signers,
    network: net.network,
  });
  const broadcast = await broadcastOrPrint(net, raw);
  const spent = rebuilt.signers.join(", ");
  console.log(
    broadcast
      ? `The input addresses (${spent}) have now revealed their keys and are empty. Don't reuse them.`
      : `Not broadcast yet: the input addresses (${spent}) reveal their keys once you submit it, and stay hidden until then. Don't reuse them either way.`,
  );
});

function checkMaxFee(fee: number, maxFee: number | undefined): void {
  if (maxFee !== undefined && fee > maxFee) {
    throw new Error(
      `The fee ${fee} sats is above --max-fee ${maxFee}. Nothing was signed.`,
    );
  }
}

function describe(selected: AddressReport[]): void {
  console.log("Spending every UTXO at:");
  for (const r of selected) {
    console.log(
      `  ${r.address}  ${r.balance} sats in ${r.utxos.length} UTXO(s)  ${r.exposed ? "(already exposed)" : "(reveals this key)"}`,
    );
  }
}

async function ask(message: string): Promise<string | undefined> {
  return (
    (await prompts({ type: "text", name: "value", message })) as {
      value?: string;
    }
  ).value;
}
