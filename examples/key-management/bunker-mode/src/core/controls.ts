import { bunkerPolicies } from "./policies";
import type { BunkerState } from "./state";
import type { ApiClient } from "./turnkey";

export type Controls = {
  threshold: number;
  quorumSize: number;
  outsiders: string[];
  missingPolicies: string[];
  allowPolicies: string[];
  problems: string[];
};

/**
 * Reads the bunker's Turnkey-side controls. Any ALLOW policy is a problem:
 * an ALLOW can let a single root user act alone (only an explicit DENY stops
 * it), so the bunker should have none.
 */
export async function readControls(
  client: ApiClient,
  state: BunkerState,
): Promise<Controls> {
  const organizationId = state.subOrganizationId;
  const [{ configs }, { users }, { policies }] = await Promise.all([
    client.getOrganizationConfigs({ organizationId }),
    client.getUsers({ organizationId }),
    client.getPolicies({ organizationId }),
  ]);

  const threshold = configs.quorum?.threshold ?? 0;
  const quorumUsers = configs.quorum?.userIds ?? [];
  const outsiders = users
    .filter((u) => !quorumUsers.includes(u.userId))
    .map((u) => u.userName);
  const missingPolicies = bunkerPolicies(state.walletId)
    .filter(
      (expected) =>
        !policies.some(
          (p) =>
            p.effect === "EFFECT_DENY" &&
            p.condition === expected.condition &&
            // A consensus or time expression could stop the DENY applying.
            !p.consensus &&
            !p.time,
        ),
    )
    .map((p) => p.policyName);
  const allowPolicies = policies
    .filter((p) => p.effect === "EFFECT_ALLOW")
    .map((p) => p.policyName);

  const problems: string[] = [];
  if (threshold < 2) {
    problems.push(
      `root quorum threshold is ${threshold}; it must be 2 or more`,
    );
  }
  if (threshold > quorumUsers.length) {
    problems.push(
      `root quorum threshold ${threshold} is more than its ${quorumUsers.length} members, so nothing can be approved`,
    );
  }
  const expectedMembers = state.approvers.map((a) => a.userId).sort();
  if ([...quorumUsers].sort().join() !== expectedMembers.join()) {
    problems.push(
      "root quorum members differ from the root users this bunker was created with",
    );
  }
  for (const name of outsiders) {
    problems.push(
      `user outside the root quorum: ${name} (a bunker should have none)`,
    );
  }
  for (const name of missingPolicies) problems.push(`policy missing: ${name}`);
  for (const name of allowPolicies) {
    problems.push(`ALLOW policy present (a bunker should have none): ${name}`);
  }
  return {
    threshold,
    quorumSize: quorumUsers.length,
    outsiders,
    missingPolicies,
    allowPolicies,
    problems,
  };
}
