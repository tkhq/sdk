/**
 * Checks a bunker from both sides:
 *  - onchain: has any bunker account revealed its public key, and does an
 *    exited (burned) address still hold funds?
 *  - Turnkey: is the root quorum threshold still 2 or more, are the DENY
 *    policies in place, are there no ALLOW policies, and has the wallet's
 *    seed never been exported or imported?
 *
 *   pnpm status
 *
 * Exits with code 1 if anything needs attention, so it can run on a schedule.
 */
import { networksFromState, type Chain } from "../core/config";
import { heading, parseArgs, run } from "../core/cli";
import { readControls } from "../core/controls";
import { printExposure } from "../core/exposure";
import { inspectBitcoin, inspectEvm, type ChainView } from "../core/inspect";
import { loadState } from "../core/state";
import { approverClients } from "../core/turnkey";

run(async () => {
  const options = parseArgs();
  const state = loadState();
  const networks = networksFromState(state.networks);
  const problems: string[] = [];

  heading(`Bunker ${state.subOrganizationId}`);

  const inspectors: Record<
    Chain,
    { label: string; read: () => Promise<ChainView> }
  > = {
    evm: {
      label: `EVM (${networks.evm.label})`,
      read: () => inspectEvm(networks, state.accounts.evm.address),
    },
    bitcoin: {
      label: `Bitcoin (${networks.bitcoin.label})`,
      read: () => inspectBitcoin(networks, state.accounts.bitcoin.address),
    },
  };

  for (const chain of options.chains) {
    const { label, read } = inspectors[chain];
    const view = await read();
    const burned = state.burned[chain];
    console.log(`\n${label} ${view.address}: ${view.balance}`);
    printExposure(view.exposure);

    if (burned) {
      console.log(
        `  exited at ${burned.at} (${burned.reference}); this address is burned`,
      );
      if (view.hasFunds) {
        console.log(
          "  WARNING: the burned address holds funds. Move them, and never send funds here again.",
        );
        problems.push(`funds at the burned ${label} address`);
      }
    } else if (view.exposure.exposed) {
      problems.push(`${label} account has revealed its public key`);
    }
  }

  heading("Turnkey controls");
  const [approver] = approverClients(state);
  const controls = await readControls(approver, state);
  // When the wallet's seed was created, from Turnkey's record. Useful for
  // telling whether a bunker predates a change you care about.
  const { wallet } = await approver.getWallet({
    organizationId: state.subOrganizationId,
    walletId: state.walletId,
  });
  const created = Number(wallet.createdAt?.seconds ?? 0);
  console.log(
    `Wallet created: ${created ? new Date(created * 1000).toISOString() : "unknown"}`,
  );
  // An exported seed has been outside Turnkey's enclaves, and an imported one
  // existed somewhere before. Either way the keys may have been seen.
  if (wallet.exported) {
    problems.push("the bunker wallet's seed has been exported");
  }
  if (wallet.imported) {
    problems.push("the bunker wallet was imported, not created in Turnkey");
  }
  console.log(
    `Root quorum: ${controls.threshold} of ${controls.quorumSize} users`,
  );
  console.log(
    controls.missingPolicies.length === 0
      ? "DENY policies: all present"
      : `DENY policies missing: ${controls.missingPolicies.join(", ")}`,
  );
  if (controls.outsiders.length > 0) {
    console.log(
      `Users outside the root quorum: ${controls.outsiders.join(", ")} (the DENY policies apply to them)`,
    );
  }
  problems.push(...controls.problems);

  heading(problems.length === 0 ? "OK" : "Needs attention");
  for (const problem of problems) console.log(`- ${problem}`);
  if (problems.length > 0) process.exit(1);
});
