/**
 * EVM exit: one gas-sponsored EIP-7702 batch that moves every configured
 * ERC-20 and then all ETH. With sponsorship, Turnkey submits the bunker's
 * authorization and the batch together and pays the fees, so the full balance
 * moves and the bunker never needs ETH for gas.
 */
import { heading, printBody } from "../../../src/core/cli";
import { useGasSponsorship } from "../../../src/core/config";
import {
  approveExit,
  awaitExit,
  requireApprovers,
  type ExitContext,
  type ExitStep,
} from "../../../src/core/exit";
import { resultOf } from "../../../src/core/quorum";
import { markBurned } from "../../../src/core/state";
import { waitForTransaction } from "../../../src/core/turnkey";
import { buildSweepCalls, classifyEvm, readEvm, sameEvmAddress } from "./evm";

/** Returns reasons to refuse the destination; throws if it is the bunker. */
export async function checkEvmDestination(
  ctx: ExitContext,
  to: string,
): Promise<string[]> {
  if (sameEvmAddress(to, ctx.state.accounts.evm.address)) {
    throw new Error("EXIT_EVM_ADDRESS is the bunker itself.");
  }
  if (classifyEvm(await readEvm(ctx.networks.evm, to)).exposed) {
    return [`EXIT_EVM_ADDRESS ${to} has already revealed its public key`];
  }
  // One EVM key controls the same address on every chain, so a signature
  // anywhere exposes it everywhere. This only checks the bunker's chain.
  console.log(
    `EVM destination looks unused on ${ctx.networks.evm.label}. Make sure it has never signed on any other EVM chain either.`,
  );
  return [];
}

export async function planEvmExit(
  ctx: ExitContext,
  to: string,
): Promise<ExitStep | undefined> {
  if (!useGasSponsorship()) {
    throw new Error(
      "The EVM exit needs gas sponsorship (USE_GAS_SPONSORSHIP=true): the bunker holds no ETH for gas, and the sweep moves the full balance.",
    );
  }
  const { networks, organizationId } = ctx;
  const from = ctx.state.accounts.evm.address;
  const build = async () => {
    const bunker = await readEvm(networks.evm, from);
    return {
      organizationId,
      from,
      caip2: networks.evm.caip2,
      sponsor: true,
      calls: buildSweepCalls({
        destination: to,
        wei: bunker.wei,
        tokens: bunker.tokens,
      }),
    };
  };

  const preview = await build();
  if (preview.calls.length === 0) {
    console.log("EVM: nothing to move.");
    return undefined;
  }
  console.log(
    `EVM: ${preview.calls.length} transfer(s) in one sponsored batch to ${to}`,
  );
  if (ctx.dryRun) {
    printBody("ethSendTransaction (proposed by approver 1)", preview);
  }

  return async () => {
    heading("EVM exit");
    const [approver1, approver2] = requireApprovers(ctx);
    const body = await build(); // re-read balances just before signing
    if (body.calls.length === 0) {
      console.log("EVM: nothing left to move.");
      return;
    }
    const proposal = await approver1.ethSendTransaction(body);
    const done = await approveExit("evm", proposal, organizationId, approver2);
    const { sendTransactionStatusId } = resultOf<{
      sendTransactionStatusId: string;
    }>(done, "ethSendTransactionResultV2");
    const status = await awaitExit("EVM", () =>
      waitForTransaction(approver1, organizationId, sendTransactionStatusId),
    );
    if (status.txStatus !== "INCLUDED") {
      throw new Error(
        `EVM exit ended as ${status.txStatus}. The bunker key is now public: run \`pnpm status\` and move anything still at the address.`,
      );
    }
    markBurned("evm", status.eth?.txHash ?? sendTransactionStatusId);
    console.log(
      `Included: ${networks.evm.explorer}/tx/${status.eth?.txHash ?? ""}`,
    );
  };
}
