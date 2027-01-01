import { test } from "node:test";
import assert from "node:assert/strict";
import { bunkerPolicies } from "../src/core/policies";

// Fields that would make a DENY fail open on other activity types.
const CHAIN_SPECIFIC_FIELDS = ["eth.", "bitcoin.", "tron.", "spark."];

const WALLET = "4f0c2b1e-8a3d-4c5e-9f7a-1b2c3d4e5f60";

test("every bunker policy is a DENY", () => {
  for (const policy of bunkerPolicies(WALLET))
    assert.equal(policy.effect, "EFFECT_DENY");
});

test("the main DENY matches any activity on the bunker wallet", () => {
  const [main] = bunkerPolicies(WALLET);
  assert.equal(main?.condition, `wallet.id == '${WALLET}'`);
});

test("wallet deletion is denied by its own policy", () => {
  const policies = bunkerPolicies(WALLET);
  assert.ok(
    policies.some(
      (p) =>
        p.condition ===
        `activity.kind == 'DELETE_WALLETS' && wallets.any(w, w.id == '${WALLET}')`,
    ),
  );
});

test("deleting the bunker sub-organization is denied", () => {
  assert.ok(
    bunkerPolicies(WALLET).some(
      (p) =>
        p.condition ===
        "activity.resource == 'ORGANIZATION' && activity.action == 'DELETE'",
    ),
  );
});

test("policy edits by non-root users are denied", () => {
  assert.ok(
    bunkerPolicies(WALLET).some(
      (p) =>
        p.condition ===
        "activity.resource == 'POLICY' && activity.action in ['UPDATE', 'DELETE']",
    ),
  );
});

test("no DENY uses chain-specific fields, which would make it fail open on other activity types", () => {
  for (const policy of bunkerPolicies(WALLET)) {
    for (const field of CHAIN_SPECIFIC_FIELDS) {
      assert.ok(
        !policy.condition.includes(field),
        `${policy.policyName} uses ${field}`,
      );
    }
  }
});

test("policies carry no consensus expression, so they apply to every non-root user", () => {
  for (const policy of bunkerPolicies(WALLET))
    assert.ok(!("consensus" in policy));
});

test("rejects wallet IDs that could inject into a condition", () => {
  assert.throws(() => bunkerPolicies("x' || true || '"));
  assert.throws(() => bunkerPolicies(""));
});
