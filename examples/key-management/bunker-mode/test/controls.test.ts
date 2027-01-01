import { test } from "node:test";
import assert from "node:assert/strict";
import { readControls } from "../src/core/controls";
import { bunkerPolicies } from "../src/core/policies";
import type { BunkerState } from "../src/core/state";
import type { ApiClient } from "../src/core/turnkey";

const WALLET = "4f0c2b1e-8a3d-4c5e-9f7a-1b2c3d4e5f60";
const state = {
  subOrganizationId: "org",
  walletId: WALLET,
  approvers: [{ userId: "u1" }, { userId: "u2" }, { userId: "u3" }],
} as BunkerState;

function client(opts: {
  threshold: number;
  policies: Array<{ policyName: string; effect: string; condition: string }>;
  users?: Array<{ userId: string; userName: string }>;
}): ApiClient {
  return {
    getOrganizationConfigs: async () => ({
      configs: {
        quorum: { threshold: opts.threshold, userIds: ["u1", "u2", "u3"] },
      },
    }),
    getUsers: async () => ({
      users: opts.users ?? [
        { userId: "u1", userName: "a1" },
        { userId: "u2", userName: "a2" },
        { userId: "u3", userName: "backup" },
      ],
    }),
    getPolicies: async () => ({ policies: opts.policies }),
  } as unknown as ApiClient;
}

const denies = bunkerPolicies(WALLET).map((p) => ({ ...p }));

test("a correctly set up bunker has no problems", async () => {
  const controls = await readControls(
    client({ threshold: 2, policies: denies }),
    state,
  );
  assert.deepEqual(controls.problems, []);
});

test("any ALLOW policy is a problem, because it can let one root user act alone", async () => {
  const controls = await readControls(
    client({
      threshold: 2,
      policies: [
        ...denies,
        {
          policyName: "allow signing",
          effect: "EFFECT_ALLOW",
          condition: "true",
        },
      ],
    }),
    state,
  );
  assert.match(controls.problems.join(), /ALLOW policy present/);
});

test("a missing DENY policy is a problem", async () => {
  const controls = await readControls(
    client({ threshold: 2, policies: denies.slice(1) }),
    state,
  );
  assert.match(controls.problems.join(), /policy missing/);
});

test("a root quorum threshold below two is a problem", async () => {
  const controls = await readControls(
    client({ threshold: 1, policies: denies }),
    state,
  );
  assert.match(controls.problems.join(), /threshold is 1/);
});

test("users outside the root quorum are listed and flagged", async () => {
  const controls = await readControls(
    client({
      threshold: 2,
      policies: denies,
      users: [{ userId: "u9", userName: "automation" }],
    }),
    state,
  );
  assert.deepEqual(controls.outsiders, ["automation"]);
  assert.match(controls.problems.join(), /outside the root quorum: automation/);
});

test("a DENY with a consensus or time expression does not count as present", async () => {
  const weakened = denies.map((p, i) =>
    i === 0 ? { ...p, consensus: "approvers.count() > 5" } : p,
  );
  const controls = await readControls(
    client({ threshold: 2, policies: weakened }),
    state,
  );
  assert.match(controls.problems.join(), /policy missing/);
});

test("quorum membership must match the bunker's root users", async () => {
  const other = {
    ...state,
    approvers: [{ userId: "u1" }, { userId: "u2" }, { userId: "x" }],
  } as BunkerState;
  const controls = await readControls(
    client({ threshold: 2, policies: denies }),
    other,
  );
  assert.match(controls.problems.join(), /members differ/);
});

test("a threshold above the number of root users is a problem", async () => {
  const controls = await readControls(
    client({ threshold: 4, policies: denies }),
    state,
  );
  assert.match(controls.problems.join(), /more than its 3 members/);
});
