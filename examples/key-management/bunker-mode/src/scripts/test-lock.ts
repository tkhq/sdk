/**
 * Shows that one approver alone cannot get a bunker account to sign.
 *
 * Approver 1 asks Turnkey to sign a harmless message with each bunker
 * account. With a root quorum threshold of two and no ALLOW policies, the
 * request waits at ACTIVITY_STATUS_CONSENSUS_NEEDED and no signature is
 * produced. Then root users reject it one at a time (approver 1, approver 2,
 * then the backup if still needed) until it closes: an open request could
 * still be approved later.
 *
 *   pnpm test-lock
 *
 * A signature from a bunker key would reveal its public key, so this script
 * first checks the bunker's controls (threshold, DENY policies, no ALLOW
 * policies) and refuses to run if any check fails.
 */
import { ethers } from "ethers";
import { heading, parseArgs, printBody, run } from "../core/cli";
import type { Chain } from "../core/config";
import { readControls } from "../core/controls";
import { rejectProposal, type Activity } from "../core/quorum";
import { loadState } from "../core/state";
import { approverClients, rejectionOrder } from "../core/turnkey";

const TERMINAL = new Set([
  "ACTIVITY_STATUS_COMPLETED",
  "ACTIVITY_STATUS_FAILED",
  "ACTIVITY_STATUS_REJECTED",
]);

const MESSAGE_HASH = ethers
  .id("bunker-mode lock test: this must never be signed")
  .slice(2);

run(async () => {
  const options = parseArgs();
  const state = loadState();
  const organizationId = state.subOrganizationId;

  const signWith: Record<Chain, string> = {
    evm: state.accounts.evm.address,
    bitcoin: state.accounts.bitcoin.address,
    solana: state.accounts.solana.address,
  };
  const request = (chain: Chain) => ({
    organizationId,
    signWith: signWith[chain],
    payload: MESSAGE_HASH,
    encoding: "PAYLOAD_ENCODING_HEXADECIMAL" as const,
    // ed25519 signs the message itself; secp256k1 signs this 32-byte value.
    hashFunction:
      chain === "solana"
        ? ("HASH_FUNCTION_NOT_APPLICABLE" as const)
        : ("HASH_FUNCTION_NO_OP" as const),
  });
  const chains = options.chains.filter((chain) => !state.burned[chain]);

  if (options.dryRun) {
    for (const chain of chains) {
      printBody(`signRawPayload by approver 1 (${chain})`, request(chain));
    }
    return;
  }

  const [approver1] = approverClients(state);
  const rejecters = rejectionOrder(state);
  const controls = await readControls(approver1, state);
  if (controls.problems.length > 0) {
    throw new Error(
      `Refusing to test: a single approver might be able to produce a real signature.\n- ${controls.problems.join("\n- ")}`,
    );
  }

  let failures = 0;
  for (const chain of chains) {
    heading(`${chain}: approver 1 asks to sign`);
    const response = await approver1.signRawPayload(request(chain));
    const activity = response.activity as Activity;
    const signature = activity.result?.["signRawPayloadResult"];

    const pending = !TERMINAL.has(activity.status);

    if (activity.status !== "ACTIVITY_STATUS_CONSENSUS_NEEDED" || signature) {
      failures++;
      console.log(`FAIL  activity is ${activity.status}`);
      if (signature) {
        console.log(
          "      A signature was produced, so this account's public key must be treated as exposed. Move its funds to a new bunker.",
        );
      }
      if (!pending) continue;
      // Still open in some other state: close it so it can't be approved.
    } else {
      console.log("PASS  waiting for a second approval; no signature produced");
    }
    const closed = await rejectProposal(activity, {
      organizationId,
      rejecters,
    });
    // Not a vote count: the vote that closes a request may not be listed yet.
    console.log(`      closed by rejection (${closed.status})`);
  }

  if (failures > 0) process.exit(1);
});
