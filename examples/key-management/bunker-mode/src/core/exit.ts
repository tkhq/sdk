/**
 * Shared exit plumbing. Each chain's exit module (chains/<chain>/src/...)
 * checks its destination and plans one transaction that moves everything;
 * `pnpm exit` runs the plans one chain at a time.
 */
import type { Chain, Networks } from "./config";
import { approveProposal, QuorumError, type Activity } from "./quorum";
import { loadState, markBurned, type BunkerState } from "./state";
import type { ApiClient } from "./turnkey";

export type ExitContext = {
  state: BunkerState;
  networks: Networks;
  organizationId: string;
  dryRun: boolean;
  /** Approver 1 proposes, approver 2 approves. Absent in a dry run. */
  approvers?: [ApiClient, ApiClient];
};

/** One chain's exit, run after the typed confirmation. */
export type ExitStep = () => Promise<void>;

export function requireApprovers(ctx: ExitContext): [ApiClient, ApiClient] {
  if (!ctx.approvers) throw new Error("Exit steps can't run in a dry run.");
  return ctx.approvers;
}

/** Waits for an exit transaction, explaining what a failure means. */
export async function awaitExit<T>(
  chain: string,
  wait: () => Promise<T>,
): Promise<T> {
  try {
    return await wait();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `${chain} exit did not confirm (${message}). The bunker key is now public: run \`pnpm status\` and move anything still at the address.`,
    );
  }
}

/**
 * Has approver 2 approve an exit. The chain is marked burned as soon as the
 * approval is sent, because from then on the exit can be signed. If the
 * activity then fails, the note says it may not have signed.
 */
export async function approveExit(
  chain: Chain,
  proposal: { activity: Activity },
  organizationId: string,
  approver: ApiClient,
): Promise<Activity> {
  try {
    return await approveProposal(proposal, {
      organizationId,
      approver,
      onApproved: () => markBurned(chain, "exit approved"),
    });
  } catch (error) {
    if (
      error instanceof QuorumError &&
      error.activity.status === "ACTIVITY_STATUS_FAILED" &&
      loadState().burned[chain]
    ) {
      markBurned(
        chain,
        "exit approved, then the activity failed, so it may not have signed. Run `pnpm status`",
      );
    }
    throw error;
  }
}
