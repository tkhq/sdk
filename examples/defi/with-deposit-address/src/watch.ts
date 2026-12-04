import type { TurnkeyApiClient } from "@turnkey/sdk-server";

import {
  C,
  chainName,
  DELEGATED_TAG,
  header,
  isSolana,
  sleep,
  txLink,
  units,
  usd,
} from "./common";
import {
  INPUT_CHAINS,
  MIN_SWEEP_USD,
  POLL_SECONDS,
  SLIPPAGE_BPS,
} from "./config";
import {
  type Asset,
  type Customer,
  errorMessage,
  type Holding,
  holdings,
  isPolicyDenial,
  openCustomer,
  printAssetLists,
  sameAsset,
  sendEvm,
  swap,
} from "./delegated";

// The automated step, signed by the platform's delegated key. It polls the
// deposit wallet's addresses on every input chain. Any accepted stablecoin it
// finds is converted into the settlement asset with Turnkey Swap (cross-chain,
// or Solana → EVM, if needed), then swept to the customer's settlement wallet.
// The policies allow nothing else.
//
// Usage: pnpm watch [--once]
//   --once   one pass, then exit

const COOLDOWN_MS = 60_000; // the Balances API can lag behind the chain

async function main() {
  const once = process.argv.slice(2).includes("--once");

  header("Watch the deposit addresses", DELEGATED_TAG);
  const {
    client,
    subOrgId,
    customer: c,
    lists,
  } = await openCustomer("DELEGATED");
  printAssetLists(lists);
  console.log(
    `👀 Watching ${c.depositEvm} on ${INPUT_CHAINS.filter((ch) => !isSolana(ch)).length} EVM chains and ${c.depositSol} on Solana, every ${POLL_SECONDS}s` +
      `\n   Sweeping to the settlement wallet ${c.settlementEvm}` +
      `\n${C.dim}   (Ctrl-C to stop)${C.reset}\n`,
  );

  const failed = new Map<string, string>(); // asset → reason; skipped until restart
  const cooldown = new Map<string, number>(); // asset → until

  for (;;) {
    for (const caip2 of INPUT_CHAINS) {
      const address = isSolana(caip2) ? c.depositSol : c.depositEvm;
      let found: Holding[];
      try {
        found = await holdings(client, subOrgId, address, caip2, lists.inputs);
      } catch (error) {
        console.log(
          `${C.dim}   ${chainName(caip2)}: balance read failed (${errorMessage(error)})${C.reset}`,
        );
        continue;
      }

      for (const h of found) {
        const key = h.asset.caip19;
        if (h.usd < MIN_SWEEP_USD || failed.has(key)) continue;
        if ((cooldown.get(key) ?? 0) > Date.now()) continue;

        try {
          await convertAndSweep(
            client,
            c,
            h,
            lists.settlement,
            failed,
            cooldown,
          );
        } catch (error) {
          const reason = isPolicyDenial(error)
            ? `denied by policy (${errorMessage(error)}). If the asset list changed, re-run \`pnpm onboard-customer\``
            : errorMessage(error);
          failed.set(key, reason);
          console.log(
            `${C.red}✗ ${h.asset.symbol} on ${chainName(h.asset.caip2)}: ${reason}\n  Skipping this asset until the watcher restarts.${C.reset}`,
          );
        }
      }
    }

    if (once) break;
    await sleep(POLL_SECONDS * 1_000);
  }
}

// convertAndSweep converts one balance into the settlement asset (unless it already
// is the settlement asset) and sweeps the result to the settlement wallet.
async function convertAndSweep(
  client: TurnkeyApiClient,
  c: Customer,
  h: Holding,
  settlement: Asset,
  failed: Map<string, string>,
  cooldown: Map<string, number>,
) {
  const amount = BigInt(h.balance.balance!);
  console.log(
    `\n💰 ${h.asset.symbol} on ${chainName(h.asset.caip2)}: ${usd(h.usd)} at the deposit address`,
  );

  let sweepAmount = amount;
  if (!sameAsset(h.asset.caip19, settlement.caip19)) {
    console.log(
      `🔁 Converting to ${settlement.symbol} on ${chainName(settlement.caip2)}…`,
    );
    const result = await swap(
      client,
      c,
      h.asset,
      settlement,
      amount,
      SLIPPAGE_BPS,
    );
    if (result.kind === "pending") {
      // Not a failure: if it settles later, its output shows up as a
      // settlement-asset balance and a later poll sweeps it.
      console.log(
        `   swap still pending after the wait; leaving it to settle and moving on`,
      );
      cooldown.set(h.asset.caip19, Date.now() + COOLDOWN_MS);
      return;
    }
    if (result.kind === "failed") {
      failed.set(h.asset.caip19, result.reason);
      console.log(
        `${C.red}✗ swap failed: ${result.reason}\n  Skipping ${h.asset.symbol} on ${chainName(h.asset.caip2)} until the watcher restarts.${C.reset}`,
      );
      return;
    }
    sweepAmount = result.outputAmount;
  }

  console.log(
    `🧹 Sweeping ${units(sweepAmount, settlement.decimals)} ${settlement.symbol} to the settlement wallet…`,
  );
  const txHash = await sendEvm(
    client,
    c.subOrgId,
    c.depositEvm,
    settlement,
    c.settlementEvm,
    sweepAmount,
  );
  console.log(
    `✅ Swept ${usd(units(sweepAmount, settlement.decimals))} to ${c.settlementEvm}\n   ${txLink(settlement.caip2, txHash)}`,
  );

  // Both the input and the settlement asset can still show the old balance for
  // a moment; skip them briefly so they aren't acted on twice.
  cooldown.set(h.asset.caip19, Date.now() + COOLDOWN_MS);
  cooldown.set(settlement.caip19, Date.now() + COOLDOWN_MS);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
