import { test } from "node:test";
import assert from "node:assert/strict";
import {
  approveProposal,
  isDefinitiveRejection,
  QuorumError,
  rejectProposal,
  resultOf,
  type Activity,
  type QuorumClient,
} from "../src/core/quorum";

function activity(status: string, extra: Partial<Activity> = {}): Activity {
  return {
    id: "act-1",
    type: "ACTIVITY_TYPE_SIGN_TRANSACTION_V2",
    status,
    fingerprint: "fp-1",
    ...extra,
  };
}

function fakeApprover(finalStatus: string) {
  const calls: string[] = [];
  const client: QuorumClient = {
    async approveActivity({ fingerprint }) {
      calls.push(`approve:${fingerprint}`);
      return {};
    },
    async rejectActivity({ fingerprint }) {
      calls.push(`reject:${fingerprint}`);
      return {};
    },
    async getActivity() {
      calls.push("get");
      return {
        activity: activity(finalStatus, {
          result: { signTransactionResult: { signedTransaction: "0xsigned" } },
        }),
      };
    },
  };
  return { client, calls };
}

const options = (approver: QuorumClient) => ({
  organizationId: "org",
  approver,
  pollIntervalMs: 1,
});

test("approves a proposal that needs consensus and returns the completed activity", async () => {
  const { client, calls } = fakeApprover("ACTIVITY_STATUS_COMPLETED");
  const done = await approveProposal(
    { activity: activity("ACTIVITY_STATUS_CONSENSUS_NEEDED") },
    options(client),
  );
  assert.deepEqual(calls, ["approve:fp-1", "get"]);
  assert.equal(
    resultOf<{ signedTransaction: string }>(done, "signTransactionResult")
      .signedTransaction,
    "0xsigned",
  );
});

test("treats a proposal that completed with one approval as a misconfigured bunker", async () => {
  const { client, calls } = fakeApprover("ACTIVITY_STATUS_COMPLETED");
  await assert.rejects(
    approveProposal(
      { activity: activity("ACTIVITY_STATUS_COMPLETED") },
      options(client),
    ),
    (error: unknown) =>
      error instanceof QuorumError && /threshold/.test(error.message),
  );
  assert.deepEqual(calls, []);
});

/**
 * Models Turnkey's vote counting for a threshold of 2: the proposer's
 * proposal counts as an approval, votes are tallied per distinct user, two
 * rejections close the activity, and two approvals complete it.
 */
/**
 * Two of three root users; approver-1 proposed, which counts as its approval.
 * Live, the proposer's own rejection counts towards closing a request (two
 * sequential rejections, approver-1 then approver-2, closed it). The fake can
 * also model the stricter rule, to show the rejection order still works.
 */
function fakeTurnkey(options: { proposerRejectionCounts?: boolean } = {}) {
  const counts = options.proposerRejectionCounts ?? true;
  const approvals = new Set(["approver-1"]);
  const rejections = new Set<string>();
  const calls: string[] = [];
  const status = () =>
    rejections.size >= 2
      ? "ACTIVITY_STATUS_REJECTED"
      : approvals.size >= 2
        ? "ACTIVITY_STATUS_COMPLETED"
        : "ACTIVITY_STATUS_CONSENSUS_NEEDED";
  const voter = (name: string): QuorumClient => ({
    async approveActivity() {
      if (status() === "ACTIVITY_STATUS_CONSENSUS_NEEDED") approvals.add(name);
      return {};
    },
    async rejectActivity() {
      calls.push(name);
      if (
        status() === "ACTIVITY_STATUS_CONSENSUS_NEEDED" &&
        (counts || !approvals.has(name))
      ) {
        rejections.add(name);
      }
      return {};
    },
    async getActivity() {
      return { activity: activity(status()) };
    },
  });
  return { voter, status, calls };
}

const open = activity("ACTIVITY_STATUS_CONSENSUS_NEEDED");
const quick = { organizationId: "org", pollIntervalMs: 1, timeoutMs: 5 };

test("one rejection leaves the request open, and one approval would still complete it", async () => {
  const turnkey = fakeTurnkey();
  await assert.rejects(
    rejectProposal(open, {
      ...quick,
      rejecters: [turnkey.voter("approver-2")],
    }),
    /still ACTIVITY_STATUS_CONSENSUS_NEEDED/,
  );
  await turnkey
    .voter("bunker-backup")
    .approveActivity({ organizationId: "org", fingerprint: "fp-1" });
  assert.equal(turnkey.status(), "ACTIVITY_STATUS_COMPLETED");
});

test("the same user rejecting twice still counts once", async () => {
  const turnkey = fakeTurnkey();
  await assert.rejects(
    rejectProposal(open, {
      ...quick,
      rejecters: [turnkey.voter("approver-2"), turnkey.voter("approver-2")],
    }),
  );
});

test("rejects one user at a time and stops once the request closes", async () => {
  const turnkey = fakeTurnkey();
  const closed = await rejectProposal(open, {
    ...quick,
    rejecters: ["approver-1", "approver-2", "bunker-backup"].map(turnkey.voter),
  });
  assert.equal(closed.status, "ACTIVITY_STATUS_REJECTED");
  assert.deepEqual(turnkey.calls, ["approver-1", "approver-2"]);
});

test("closes the request even if the proposer's own rejection doesn't count", async () => {
  const turnkey = fakeTurnkey({ proposerRejectionCounts: false });
  const closed = await rejectProposal(open, {
    ...quick,
    rejecters: ["approver-1", "approver-2", "bunker-backup"].map(turnkey.voter),
  });
  assert.equal(closed.status, "ACTIVITY_STATUS_REJECTED");
  assert.deepEqual(turnkey.calls, [
    "approver-1",
    "approver-2",
    "bunker-backup",
  ]);
});

test("without the backup, a rule that ignores the proposer leaves the request open", async () => {
  const turnkey = fakeTurnkey({ proposerRejectionCounts: false });
  await assert.rejects(
    rejectProposal(open, {
      ...quick,
      rejecters: [turnkey.voter("approver-1"), turnkey.voter("approver-2")],
    }),
    /could still be approved/,
  );
  await turnkey
    .voter("bunker-backup")
    .approveActivity({ organizationId: "org", fingerprint: "fp-1" });
  assert.equal(turnkey.status(), "ACTIVITY_STATUS_COMPLETED");
});

test("a failed rejection is reported, not hidden", async () => {
  const turnkey = fakeTurnkey();
  const broken: QuorumClient = {
    ...turnkey.voter("approver-2"),
    async rejectActivity() {
      throw new Error("network down");
    },
  };
  await assert.rejects(
    rejectProposal(open, {
      ...quick,
      rejecters: [broken, turnkey.voter("bunker-backup")],
    }),
    /could still be approved/,
  );
});

test("surfaces a failed activity", async () => {
  const { client } = fakeApprover("ACTIVITY_STATUS_FAILED");
  await assert.rejects(
    approveProposal(
      { activity: activity("ACTIVITY_STATUS_CONSENSUS_NEEDED") },
      options(client),
    ),
    /FAILED/,
  );
});

test("refuses unexpected statuses instead of approving them", async () => {
  const { client, calls } = fakeApprover("ACTIVITY_STATUS_COMPLETED");
  await assert.rejects(
    approveProposal(
      { activity: activity("ACTIVITY_STATUS_FAILED") },
      options(client),
    ),
  );
  assert.deepEqual(calls, []);
});

test("onApproved runs once the approval is accepted", async () => {
  const { client } = fakeApprover("ACTIVITY_STATUS_COMPLETED");
  let calls = 0;
  await approveProposal(
    { activity: activity("ACTIVITY_STATUS_CONSENSUS_NEEDED") },
    { ...options(client), onApproved: () => calls++ },
  );
  assert.equal(calls, 1);
});

function failingApprover(error: Error): QuorumClient {
  return {
    ...fakeApprover("ACTIVITY_STATUS_COMPLETED").client,
    async approveActivity() {
      throw error;
    },
  };
}

test("onApproved still runs when the approval call fails for an unclear reason", async () => {
  let calls = 0;
  await assert.rejects(
    approveProposal(
      { activity: activity("ACTIVITY_STATUS_CONSENSUS_NEEDED") },
      {
        ...options(failingApprover(new Error("socket hang up"))),
        onApproved: () => calls++,
      },
    ),
  );
  assert.equal(calls, 1, "a timeout may still have approved the activity");
});

test("onApproved does not run when Turnkey clearly refused the approval", async () => {
  const refused = Object.assign(new Error("permission denied"), {
    name: "TurnkeyRequestError",
    code: 7,
  });
  assert.equal(isDefinitiveRejection(refused), true);
  assert.equal(
    isDefinitiveRejection(
      Object.assign(new Error("unavailable"), {
        name: "TurnkeyRequestError",
        code: 14,
      }),
    ),
    false,
  );
  let calls = 0;
  await assert.rejects(
    approveProposal(
      { activity: activity("ACTIVITY_STATUS_CONSENSUS_NEEDED") },
      { ...options(failingApprover(refused)), onApproved: () => calls++ },
    ),
  );
  assert.equal(calls, 0);
});

test("resultOf falls back to the version of a result the server actually returned", () => {
  // Seen live: the SDK sends CREATE_SUB_ORGANIZATION_V8 but looks for
  // createSubOrganizationResultV9, and the server returns ...ResultV8.
  const done = activity("ACTIVITY_STATUS_COMPLETED", {
    result: {
      createSubOrganizationResultV8: { subOrganizationId: "sub-1" },
    },
  });
  assert.equal(
    resultOf<{ subOrganizationId: string }>(
      done,
      "createSubOrganizationResultV9",
    ).subOrganizationId,
    "sub-1",
  );
});

test("resultOf prefers the exact key, then the newest version present", () => {
  const done = activity("ACTIVITY_STATUS_COMPLETED", {
    result: {
      createSubOrganizationResultV7: { v: 7 },
      createSubOrganizationResultV8: { v: 8 },
    },
  });
  assert.equal(
    resultOf<{ v: number }>(done, "createSubOrganizationResultV7").v,
    7,
  );
  assert.equal(
    resultOf<{ v: number }>(done, "createSubOrganizationResultV9").v,
    8,
  );
});

test("resultOf does not match a different result type", () => {
  const done = activity("ACTIVITY_STATUS_COMPLETED", {
    result: { createSubOrganizationResultV8: { v: 8 } },
  });
  assert.throws(
    () => resultOf(done, "createPoliciesResult"),
    (error: unknown) => error instanceof QuorumError,
  );
});
