/**
 * Moves funds into the bunker from wallets in your parent organization: ETH
 * and tokens on EVM. For Bitcoin it points you to btc:send.
 *
 * The source wallets sign and pay the fees. The bunker only receives, which
 * reveals nothing about its keys. You can also fund the bunker from any other
 * wallet; this script is a convenience.
 *
 *   pnpm fund
 *   pnpm fund --chains evm --dry-run
 *
 * Before sending, it re-checks that the bunker address has not been exposed.
 */
import { ethers } from "ethers";
import prompts from "prompts";
import {
  networksFromState,
  optionalEnv,
  useGasSponsorship,
} from "../core/config";
import { heading, parseAmount, parseArgs, printBody, run } from "../core/cli";
import { buildSweepCalls } from "../../chains/evm/src/evm";
import type { Exposure } from "../core/exposure";
import { checkEvmAddress, inspectEvm } from "../core/inspect";
import { loadState } from "../core/state";
import { parentClient, waitForTransaction } from "../core/turnkey";

run(async () => {
  const options = parseArgs();
  const state = loadState();
  const networks = networksFromState(state.networks);
  const sponsor = useGasSponsorship();
  const wants = (chain: "evm" | "bitcoin") =>
    options.chains.includes(chain) && !state.burned[chain];

  for (const chain of options.chains) {
    if (state.burned[chain]) {
      console.log(
        `Skipping ${chain}: this bunker was exited. Create a new one.`,
      );
    }
  }

  // Read and validate every input before touching the network.
  const evmSource = optionalEnv("SOURCE_EVM_ADDRESS");
  if (!evmSource && !wants("bitcoin")) {
    throw new Error(
      "Nothing to fund from. Set SOURCE_EVM_ADDRESS in .env.local.",
    );
  }

  const evm =
    wants("evm") && evmSource
      ? {
          from: checkEvmAddress("SOURCE_EVM_ADDRESS", evmSource),
          wei: parseAmount(
            "FUND_EVM_ETH",
            optionalEnv("FUND_EVM_ETH") ?? "0",
            ethers.parseEther,
          ),
          tokens: networks.evm.tokens.flatMap((token) => {
            const name = `FUND_EVM_${token.symbol}`;
            const value = optionalEnv(name);
            return value
              ? [
                  {
                    address: token.address,
                    balance: parseAmount(name, value, (v) =>
                      ethers.parseUnits(v, token.decimals),
                    ),
                  },
                ]
              : [];
          }),
        }
      : undefined;

  if (wants("bitcoin")) {
    console.log(
      `Bitcoin: fund the bunker with btc:send, which spends whole addresses and sends change to a fresh one:\n  pnpm btc:send --wallet <source wallet ID> --to ${state.accounts.bitcoin.address} --amount <sats>`,
    );
  }

  const parent = options.dryRun ? undefined : parentClient();
  const organizationId = parent?.organizationId ?? "<parent organization>";

  // ---- EVM -----------------------------------------------------------------
  if (evm) {
    const to = state.accounts.evm.address;
    heading(`EVM: ${evm.from} -> bunker ${to}`);
    refuseIfExposed("EVM", (await inspectEvm(networks, to)).exposure);
    const calls = buildSweepCalls({
      destination: to,
      wei: evm.wei,
      tokens: evm.tokens,
    });
    if (calls.length === 0) {
      console.log("Nothing to send: set FUND_EVM_ETH and/or FUND_EVM_USDC.");
    } else {
      const body = {
        organizationId,
        from: evm.from,
        caip2: networks.evm.caip2,
        sponsor,
        calls,
      };
      if (options.dryRun) {
        printBody("ethSendTransaction (signed by the source wallet)", body);
      } else if (
        await confirm(
          `Send ${calls.length} transfer(s) to the bunker on ${networks.evm.label}?`,
        )
      ) {
        const { sendTransactionStatusId } =
          await parent!.client.ethSendTransaction(body);
        const status = await waitForTransaction(
          parent!.client,
          organizationId,
          sendTransactionStatusId,
        );
        console.log(
          `${status.txStatus}: ${networks.evm.explorer}/tx/${status.eth?.txHash ?? ""}`,
        );
      }
    }
  }
});

function refuseIfExposed(chain: string, exposure: Exposure): void {
  if (exposure.exposed) {
    throw new Error(
      `${chain} bunker address is already exposed (${exposure.reasons.join("; ")}). Create a new bunker instead of funding this one.`,
    );
  }
}

async function confirm(message: string): Promise<boolean> {
  const { ok } = await prompts({
    type: "confirm",
    name: "ok",
    message,
    initial: false,
  });
  return Boolean(ok);
}
