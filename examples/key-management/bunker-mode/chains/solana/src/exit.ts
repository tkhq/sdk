/**
 * Solana exit: one SOL transfer of the whole balance minus the fee. The
 * bunker pays its own fee: a Solana account's key is already public, so
 * there is nothing extra to protect. Built at send time so the blockhash is
 * fresh.
 */
import { heading, printBody } from "../../../src/core/cli";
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
import {
  buildTransfer,
  connection,
  formatSol,
  lamports,
  SOLANA_FEE_LAMPORTS,
} from "./solana";

const SOLANA_RENT_EXEMPT_LAMPORTS = 890_880n;

/** Returns reasons to refuse the destination; throws if it is the bunker. */
export async function checkSolanaDestination(
  ctx: ExitContext,
  to: string,
): Promise<string[]> {
  if (to === ctx.state.accounts.solana.address) {
    throw new Error("EXIT_SOLANA_ADDRESS is the bunker itself.");
  }
  return [];
}

export async function planSolanaExit(
  ctx: ExitContext,
  to: string,
): Promise<ExitStep | undefined> {
  const { networks, organizationId } = ctx;
  const from = ctx.state.accounts.solana.address;
  const balance = await lamports(networks.solana, from);
  const value = balance - SOLANA_FEE_LAMPORTS;
  if (value <= 0n) {
    console.log("Solana: nothing to move.");
    return undefined;
  }
  if (
    value < SOLANA_RENT_EXEMPT_LAMPORTS &&
    (await lamports(networks.solana, to)) === 0n
  ) {
    console.log(
      "Solana: skipped. The balance is below what a new destination account needs (0.00089088 SOL).",
    );
    return undefined;
  }
  console.log(`Solana: ${formatSol(value)} SOL to ${to}`);

  const build = async () => {
    const current =
      (await lamports(networks.solana, from)) - SOLANA_FEE_LAMPORTS;
    if (current <= 0n) return undefined;
    const { blockhash } = await connection(
      networks.solana,
    ).getLatestBlockhash();
    return {
      organizationId,
      unsignedTransaction: buildTransfer({
        from,
        to,
        lamports: current,
        recentBlockhash: blockhash,
      }),
      signWiths: [from],
      caip2: networks.solana.caip2,
      sponsor: false,
    };
  };
  if (ctx.dryRun) {
    printBody("solSendTransaction (proposed by approver 1)", await build());
  }

  return async () => {
    heading("Solana exit");
    const [approver1, approver2] = requireApprovers(ctx);
    const body = await build();
    if (!body) {
      console.log("Solana: nothing left to move.");
      return;
    }
    const proposal = await approver1.solSendTransaction(body);
    const done = await approveExit(
      "solana",
      proposal,
      organizationId,
      approver2,
    );
    const { sendTransactionStatusId } = resultOf<{
      sendTransactionStatusId: string;
    }>(done, "solSendTransactionResultV2");
    const status = await awaitExit("Solana", () =>
      waitForTransaction(approver1, organizationId, sendTransactionStatusId),
    );
    if (status.txStatus !== "INCLUDED" && status.txStatus !== "COMPLETED") {
      throw new Error(
        `Solana exit ended as ${status.txStatus}. Run \`pnpm status\` and retry.`,
      );
    }
    markBurned("solana", status.solana?.signature ?? sendTransactionStatusId);
    console.log(`${status.txStatus}: ${status.solana?.signature ?? ""}`);
  };
}
