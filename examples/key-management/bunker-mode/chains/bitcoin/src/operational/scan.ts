/**
 * Exposure report for a Bitcoin wallet. Read-only: it never signs.
 *
 *   pnpm btc:scan --wallet <walletId>
 *   pnpm btc:scan --wallet <walletId> --json
 *
 * For each of the wallet's Bitcoin addresses on BTC_NETWORK it says whether
 * the public key is still hidden (unused, receive-only) or revealed (spent,
 * or a Taproot address), and how much is held under revealed keys. That
 * includes deposits that arrived after an address spent, so run it again
 * from time to time, not just once.
 */
import { heading, run } from "../../../../src/core/cli";
import { loadBitcoinNetwork } from "../../../../src/core/config";
import { parseOperationalArgs } from "./args";
import { summarize } from "./plan";
import {
  bitcoinAccounts,
  listAccounts,
  operationalClient,
  scanWallet,
} from "./wallet";

const LABEL = {
  unused: "unused",
  "receive-only": "receive-only (key hidden)",
  spent: "SPENT (key revealed)",
  "key-in-address": "TAPROOT (key in address)",
  "unknown-type": "UNKNOWN TYPE (treated as exposed)",
} as const;

run(async () => {
  const args = parseOperationalArgs();
  const net = loadBitcoinNetwork();
  const { client, organizationId } = operationalClient();
  const accounts = bitcoinAccounts(
    await listAccounts(client, organizationId, args.walletId),
    net,
  );
  const reports = await scanWallet(net, accounts);
  const summary = summarize(reports);

  if (args.json) {
    console.log(
      JSON.stringify(
        {
          network: net.key,
          walletId: args.walletId,
          addresses: reports.map(({ utxos, ...r }) => ({
            ...r,
            utxoCount: utxos.length,
          })),
          exposedBalance: summary.exposedBalance,
          hiddenBalance: summary.hiddenBalance,
        },
        null,
        2,
      ),
    );
    return;
  }

  heading(`Wallet ${args.walletId} on ${net.label}`);
  if (reports.length === 0) {
    console.log("No Bitcoin accounts for this network in the wallet.");
    return;
  }
  for (const r of reports) {
    const funds =
      r.balance > 0 ? `  ${r.balance} sats in ${r.utxos.length} UTXO(s)` : "";
    console.log(`${r.address}  ${r.path}  ${LABEL[r.status]}${funds}`);
    if (r.exposed && r.balance > 0) {
      console.log(
        "    at risk: coins here sit under a revealed key (left over, or deposited after the address spent)",
      );
    }
  }

  heading("Summary");
  console.log(`Held under hidden keys:   ${summary.hiddenBalance} sats`);
  console.log(`Held under revealed keys: ${summary.exposedBalance} sats`);
  if (summary.exposedWithFunds.length > 0) {
    console.log(
      `\n${summary.exposedWithFunds.length} exposed address(es) hold funds. Move them with: pnpm btc:sweep-exposed --wallet ${args.walletId}`,
    );
  }
  if (summary.unsweepable.length > 0) {
    console.log(
      `${summary.unsweepable.length} of them aren't P2WPKH, which this example can't spend; move those with your own tooling.`,
    );
  }
});
