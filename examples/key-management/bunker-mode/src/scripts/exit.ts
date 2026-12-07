/**
 * Break glass: move everything out of the bunker in one transaction per chain.
 *
 * Exiting means signing, and signing reveals the bunker's public key. So:
 *  - Each chain gets exactly one transaction that moves everything. Nothing
 *    may stay behind at an address whose key is now public.
 *  - The destination must itself be unexposed, ideally a fresh bunker. The
 *    script refuses an exposed or non-P2WPKH destination unless
 *    ALLOW_EXPOSED_DESTINATION=true.
 *  - Afterwards the old addresses are burned: their keys are public for good,
 *    so never send funds to them again.
 *
 * Approver 1 proposes, approver 2 approves. No policy is changed: the root
 * quorum acts directly, and Turnkey doesn't apply policies to root quorum
 * actions. Each chain's exit lives in chains/<chain>/src.
 *
 *   pnpm exit --dry-run
 *   pnpm exit --chains evm,bitcoin
 *   pnpm exit --confirm EXIT          (skip the typed confirmation)
 */
import prompts from "prompts";
import {
  checkBitcoinDestination,
  planBitcoinExit,
} from "../../chains/bitcoin/src/cold/exit";
import { checkEvmDestination, planEvmExit } from "../../chains/evm/src/exit";
import {
  checkSolanaDestination,
  planSolanaExit,
} from "../../chains/solana/src/exit";
import { heading, parseArgs, run } from "../core/cli";
import { networksFromState, optionalEnv, type Chain } from "../core/config";
import type { ExitContext, ExitStep } from "../core/exit";
import {
  checkBitcoinAddress,
  checkEvmAddress,
  checkSolanaAddress,
} from "../core/inspect";
import { loadState } from "../core/state";
import { approverClients } from "../core/turnkey";

const DESTINATION_ENV: Record<Chain, string> = {
  evm: "EXIT_EVM_ADDRESS",
  bitcoin: "EXIT_BTC_ADDRESS",
  solana: "EXIT_SOLANA_ADDRESS",
};

type ChainExit = {
  check: (ctx: ExitContext, to: string) => Promise<string[]>;
  plan: (ctx: ExitContext, to: string) => Promise<ExitStep | undefined>;
};
const EXITS: Record<Chain, ChainExit> = {
  evm: { check: checkEvmDestination, plan: planEvmExit },
  bitcoin: { check: checkBitcoinDestination, plan: planBitcoinExit },
  solana: { check: checkSolanaDestination, plan: planSolanaExit },
};

run(async () => {
  const options = parseArgs();
  const state = loadState();
  const ctx: ExitContext = {
    state,
    networks: networksFromState(state.networks),
    organizationId: state.subOrganizationId,
    dryRun: options.dryRun,
    ...(options.dryRun ? {} : { approvers: approverClients(state) }),
  };
  const allowExposed = process.env.ALLOW_EXPOSED_DESTINATION === "true";

  // ---- Destinations: present, valid, not the bunker, not exposed ----------
  const destination: Partial<Record<Chain, string>> = {};
  for (const chain of options.chains) {
    const name = DESTINATION_ENV[chain];
    const value = optionalEnv(name);
    if (!value)
      throw new Error(
        `Set ${name} in .env.local, or leave ${chain} out with --chains.`,
      );
    destination[chain] =
      chain === "evm"
        ? checkEvmAddress(name, value)
        : chain === "bitcoin"
          ? checkBitcoinAddress(name, value, ctx.networks.bitcoin.network)
          : checkSolanaAddress(name, value);
  }

  const refusals: string[] = [];
  for (const chain of options.chains) {
    refusals.push(...(await EXITS[chain].check(ctx, destination[chain]!)));
  }
  if (refusals.length > 0) {
    const message = refusals.map((r) => `- ${r}`).join("\n");
    if (!allowExposed) {
      throw new Error(
        `Refusing to exit to an exposed destination:\n${message}\nUse a fresh address, or set ALLOW_EXPOSED_DESTINATION=true to send there anyway.`,
      );
    }
    console.log(`WARNING (ALLOW_EXPOSED_DESTINATION=true):\n${message}`);
  }

  // ---- Plan ----------------------------------------------------------------
  heading("Exit plan");
  for (const chain of options.chains) {
    if (state.burned[chain]) {
      console.log(
        `${chain}: this bunker was already exited (${state.burned[chain]!.reference}); its key is public. Moving anything left there.`,
      );
    }
  }
  const steps: ExitStep[] = [];
  for (const chain of options.chains) {
    const step = await EXITS[chain].plan(ctx, destination[chain]!);
    if (step) steps.push(step);
  }

  if (options.dryRun) return;
  if (steps.length === 0) {
    console.log("\nNothing to move out of the bunker.");
    return;
  }

  console.log(
    "\nThis reveals the public key of every bunker account above. Afterwards those addresses are burned: never send funds to them again.",
  );
  const typed =
    options.confirm ??
    (
      (await prompts({
        type: "text",
        name: "value",
        message: "Type EXIT to continue",
      })) as {
        value?: string;
      }
    ).value;
  if (typed !== "EXIT") {
    console.log("Cancelled.");
    return;
  }

  // Chains run one after another and stop at the first failure. Rerunning
  // `exit` moves whatever is still left.
  for (const step of steps) await step();
});
