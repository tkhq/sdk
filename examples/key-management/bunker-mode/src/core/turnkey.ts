import { Turnkey } from "@turnkey/sdk-server";
import { requireEnv } from "./config";
import { loadApproverKey, type BunkerState } from "./state";

export type ApiClient = ReturnType<Turnkey["apiClient"]>;

function baseUrl(): string {
  return process.env.BASE_URL?.trim() || "https://api.turnkey.com";
}

/** Client for your parent organization (the one that creates the bunker). */
export function parentClient(): { client: ApiClient; organizationId: string } {
  const organizationId = requireEnv("ORGANIZATION_ID");
  const turnkey = new Turnkey({
    apiBaseUrl: baseUrl(),
    apiPublicKey: requireEnv("API_PUBLIC_KEY"),
    apiPrivateKey: requireEnv("API_PRIVATE_KEY"),
    defaultOrganizationId: organizationId,
  });
  return { client: turnkey.apiClient(), organizationId };
}

/**
 * Clients for the two root users who act: approver 1 proposes, approver 2
 * approves. BUNKER_APPROVERS picks them by name, for example
 * "bunker-approver-1,bunker-backup" when an approver's credential is lost.
 */
export function approverClients(state: BunkerState): [ApiClient, ApiClient] {
  const [first, second] = chosenApprovers(state);
  return [approverClient(state, first), approverClient(state, second)];
}

/**
 * Clients for every root user, in the order to reject with: the proposer,
 * the second approver, then the rest. `rejectProposal` stops as soon as the
 * request closes, so later users are only used if needed.
 */
export function rejectionOrder(state: BunkerState): ApiClient[] {
  const chosen = chosenApprovers(state);
  const rest = state.approvers.filter(
    (a) => !chosen.some((c) => c.name === a.name),
  );
  return [...chosen, ...rest].map((a) => approverClient(state, a));
}

function chosenApprovers(
  state: BunkerState,
): [BunkerState["approvers"][number], BunkerState["approvers"][number]] {
  const names = (
    process.env.BUNKER_APPROVERS?.trim() ||
    state.approvers
      .slice(0, 2)
      .map((a) => a.name)
      .join(",")
  )
    .split(",")
    .map((n) => n.trim());
  const chosen = names.map((name) => {
    const approver = state.approvers.find((a) => a.name === name);
    if (!approver) {
      throw new Error(
        `BUNKER_APPROVERS names "${name}", which is not one of: ${state.approvers.map((a) => a.name).join(", ")}`,
      );
    }
    return approver;
  });
  const [first, second] = chosen;
  if (chosen.length !== 2 || !first || !second || first.name === second.name) {
    throw new Error(
      "BUNKER_APPROVERS must name exactly two different root users.",
    );
  }
  return [first, second];
}

function approverClient(
  state: BunkerState,
  approver: BunkerState["approvers"][number],
): ApiClient {
  const key = loadApproverKey(approver);
  return new Turnkey({
    apiBaseUrl: baseUrl(),
    apiPublicKey: key.publicKey,
    apiPrivateKey: key.privateKey,
    defaultOrganizationId: state.subOrganizationId,
  }).apiClient();
}

export async function waitForTransaction(
  client: ApiClient,
  organizationId: string,
  sendTransactionStatusId: string,
): Promise<{
  txStatus: string;
  eth?: { txHash?: string };
  solana?: { signature?: string };
}> {
  return (await client.pollTransactionStatus({
    organizationId,
    sendTransactionStatusId,
    pollingIntervalMs: 1_000,
    timeoutMs: 180_000,
  })) as {
    txStatus: string;
    eth?: { txHash?: string };
    solana?: { signature?: string };
  };
}
