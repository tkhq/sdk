/**
 * Two-person approval for the bunker sub-organization.
 *
 * The bunker's root quorum threshold is 2, so any activity one root user
 * submits comes back as ACTIVITY_STATUS_CONSENSUS_NEEDED. The second root user
 * then approves it by fingerprint, and only then does Turnkey execute it.
 */

export type ActivityStatus =
  | "ACTIVITY_STATUS_CREATED"
  | "ACTIVITY_STATUS_PENDING"
  | "ACTIVITY_STATUS_COMPLETED"
  | "ACTIVITY_STATUS_FAILED"
  | "ACTIVITY_STATUS_CONSENSUS_NEEDED"
  | "ACTIVITY_STATUS_AUTHENTICATORS_NEEDED"
  | "ACTIVITY_STATUS_REJECTED";

export type Activity = {
  id: string;
  type: string;
  status: ActivityStatus | string;
  fingerprint: string;
  result?: Record<string, unknown>;
  failure?: { message?: string } | undefined;
  votes?: { selection?: string }[];
};

/** The subset of the API client this module needs, so tests can fake it. */
export type QuorumClient = {
  approveActivity(input: {
    organizationId: string;
    fingerprint: string;
  }): Promise<unknown>;
  rejectActivity(input: {
    organizationId: string;
    fingerprint: string;
  }): Promise<unknown>;
  getActivity(input: {
    organizationId: string;
    activityId: string;
  }): Promise<{ activity: Activity }>;
};

const TERMINAL = new Set([
  "ACTIVITY_STATUS_COMPLETED",
  "ACTIVITY_STATUS_FAILED",
  "ACTIVITY_STATUS_REJECTED",
]);

export class QuorumError extends Error {
  constructor(
    message: string,
    readonly activity: Activity,
  ) {
    super(message);
    this.name = "QuorumError";
  }
}

export type ApproveOptions = {
  organizationId: string;
  approver: QuorumClient;
  /**
   * Runs as soon as the second approval is accepted. From then on the
   * activity can complete even if waiting for it fails, so callers that
   * produce signatures record it here.
   */
  onApproved?: () => void;
  pollIntervalMs?: number;
  timeoutMs?: number;
};

/**
 * Takes the response of a proposal made by the first root user, has the
 * second root user approve it, and returns the completed activity.
 */
export async function approveProposal(
  proposal: { activity: Activity },
  options: ApproveOptions,
): Promise<Activity> {
  const { activity } = proposal;

  if (activity.status === "ACTIVITY_STATUS_COMPLETED") {
    // One root user was enough. That only happens if the threshold is 1,
    // which defeats the purpose of the bunker.
    throw new QuorumError(
      "Activity completed without a second approval. Check that the bunker's root quorum threshold is 2 or more.",
      activity,
    );
  }
  if (activity.status !== "ACTIVITY_STATUS_CONSENSUS_NEEDED") {
    throw new QuorumError(
      `Expected ACTIVITY_STATUS_CONSENSUS_NEEDED, got ${activity.status}`,
      activity,
    );
  }

  try {
    await options.approver.approveActivity({
      organizationId: options.organizationId,
      fingerprint: activity.fingerprint,
    });
  } catch (error) {
    // Unless Turnkey clearly refused it, the approval may have gone through
    // even though the call failed (a timeout, a dropped connection).
    if (!isDefinitiveRejection(error)) options.onApproved?.();
    throw error;
  }
  options.onApproved?.();

  return waitForTerminal(activity.id, options);
}

export async function waitForTerminal(
  activityId: string,
  options: Pick<
    ApproveOptions,
    "organizationId" | "approver" | "pollIntervalMs" | "timeoutMs"
  >,
): Promise<Activity> {
  const interval = options.pollIntervalMs ?? 1_000;
  const deadline = Date.now() + (options.timeoutMs ?? 120_000);

  for (;;) {
    const { activity } = await options.approver.getActivity({
      organizationId: options.organizationId,
      activityId,
    });
    if (TERMINAL.has(activity.status)) {
      if (activity.status !== "ACTIVITY_STATUS_COMPLETED") {
        throw new QuorumError(
          `Activity ${activity.id} ended as ${activity.status}${
            activity.failure?.message ? `: ${activity.failure.message}` : ""
          }`,
          activity,
        );
      }
      return activity;
    }
    if (Date.now() > deadline) {
      throw new QuorumError(
        `Timed out waiting for activity ${activity.id} (last status ${activity.status})`,
        activity,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
}

/**
 * Rejects a proposal and confirms it is closed.
 *
 * One rejection is not enough: a request stays open, and an approval could
 * still let it through, until enough root users have rejected it. The clients
 * passed here reject in order, one at a time, until the status is
 * ACTIVITY_STATUS_REJECTED; pass every root user so there are enough.
 */
export async function rejectProposal(
  activity: Activity,
  options: {
    organizationId: string;
    rejecters: QuorumClient[];
    pollIntervalMs?: number;
    timeoutMs?: number;
  },
): Promise<Activity> {
  // One rejection at a time, checking after each. Seen live: rejections sent
  // at the same moment don't see each other, and the request stays open even
  // though enough users rejected it.
  const interval = options.pollIntervalMs ?? 1_000;
  const read = async (client: QuorumClient) =>
    (
      await client.getActivity({
        organizationId: options.organizationId,
        activityId: activity.id,
      })
    ).activity;
  let current = activity;
  let failed = 0;
  for (const rejecter of options.rejecters) {
    try {
      await rejecter.rejectActivity({
        organizationId: options.organizationId,
        fingerprint: activity.fingerprint,
      });
    } catch {
      failed++;
    }
    current = await read(rejecter);
    if (current.status === "ACTIVITY_STATUS_REJECTED") return current;
    if (current.status !== "ACTIVITY_STATUS_CONSENSUS_NEEDED") {
      throw new QuorumError(
        `Activity ${activity.id} became ${current.status} while it was being rejected.`,
        current,
      );
    }
  }
  // Every rejection is in; give the status a moment to settle.
  const deadline = Date.now() + (options.timeoutMs ?? 30_000);
  const last = options.rejecters[options.rejecters.length - 1]!;
  while (Date.now() <= deadline) {
    await new Promise((resolve) => setTimeout(resolve, interval));
    current = await read(last);
    if (current.status === "ACTIVITY_STATUS_REJECTED") return current;
  }
  throw new QuorumError(
    `Activity ${activity.id} is still ${current.status} after ${options.rejecters.length - failed} of ${options.rejecters.length} rejections went through. It could still be approved: reject it now with another root user (in the Turnkey dashboard or with rejectActivity).`,
    current,
  );
}

/**
 * True for Turnkey errors that mean the request was refused and had no effect:
 * invalid argument, not found, permission denied, failed precondition,
 * unauthenticated. Timeouts and server errors are not definitive.
 */
export function isDefinitiveRejection(error: unknown): boolean {
  const code = (error as { name?: string; code?: unknown } | null)?.code;
  return (
    (error as { name?: string } | null)?.name === "TurnkeyRequestError" &&
    typeof code === "number" &&
    [3, 5, 7, 9, 16].includes(code)
  );
}

/** Pulls a named result out of a completed activity, or throws. */
/**
 * Reads an activity's result by key. If that exact key is missing, falls back
 * to another version of it (createSubOrganizationResultV8 for
 * createSubOrganizationResultV9, say): the server names the result after the
 * activity version that was sent, which can lag the SDK's newest one.
 */
export function resultOf<T>(activity: Activity, key: string): T {
  const results = activity.result ?? {};
  const base = key.replace(/V\d+$/, "");
  const version = (k: string) => Number(k.slice(base.length + 1)) || 1;
  const match =
    results[key] !== undefined
      ? key
      : Object.keys(results)
          .filter(
            (k) =>
              results[k] !== undefined &&
              (k === base || new RegExp(`^${base}V\\d+$`).test(k)),
          )
          .sort((a, b) => version(b) - version(a))[0];
  if (match === undefined) {
    throw new QuorumError(`Activity has no ${key}`, activity);
  }
  return results[match] as T;
}
