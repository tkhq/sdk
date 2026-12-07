/**
 * Quantum (or classical-break) attack scenarios. See THREAT_MODEL.md.
 *
 * The oracle can recover any key in the scenario world, so each test asks one
 * question: given only public artifacts, can the attacker get the public key?
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { runScenarios } from "../src/attack/scenarios";
import {
  ATTACKERS,
  EXIT_PLANS,
  attackerWinsExitRace,
  exposureSeconds,
  leftoverAtRisk,
} from "../src/attack/window";

const outcomes = runScenarios();
const byName = (name: string) => {
  const found = outcomes.find((o) => o.name === name);
  assert.ok(found, `missing scenario: ${name}`);
  return found;
};

for (const outcome of outcomes) {
  test(`${outcome.expectSafe ? "survives" : "drained"}: ${outcome.name}`, () => {
    assert.equal(
      !outcome.result.compromised,
      outcome.expectSafe,
      outcome.history,
    );
  });
}

test("only accounts that never revealed a key survive: bunkers, fresh change and fresh sweep targets", () => {
  const survivors = outcomes
    .filter((o) => !o.result.compromised)
    .map((o) => o.name)
    .sort();
  assert.deepEqual(survivors, [
    "Bitcoin P2WPKH bunker that has only received funds",
    "Bitcoin fresh address that received a sweep of exposed addresses",
    "Bitcoin single-use change address",
    "EVM bunker that has only received funds",
  ]);
});

test("the attacker saw the funding transaction but could not use it against the bunker", () => {
  const bunker = byName("EVM bunker that has only received funds");
  assert.equal(
    bunker.artifacts.length,
    1,
    "the funding transaction is visible to the attacker",
  );
  assert.equal(bunker.result.compromised, false);
});

test("an offchain permit is enough to drain an account that never sent a transaction", () => {
  const permit = byName("EVM account that only signed a permit");
  assert.ok(permit.result.compromised);
  assert.match(permit.result.via, /EIP-712/);
});

test("an EIP-7702 authorization exposes the account", () => {
  const delegated = byName("EVM account set up for gas-sponsored batching");
  assert.ok(delegated.result.compromised);
  assert.match(delegated.result.via, /7702/);
});

test("exiting burns the bunker: the same address is drainable after its exit sweep", () => {
  assert.equal(
    byName("EVM bunker that has only received funds").result.compromised,
    false,
  );
  assert.equal(
    byName("EVM bunker after its exit sweep").result.compromised,
    true,
  );
});

test("Taproot is drainable before it ever spends; P2WPKH is not", () => {
  assert.ok(
    byName("Bitcoin Taproot (P2TR) address that has only received funds").result
      .compromised,
  );
  assert.equal(
    byName("Bitcoin P2WPKH bunker that has only received funds").result
      .compromised,
    false,
  );
});

test("a shared xpub exposes addresses that have never been used", () => {
  const xpub = byName("Fresh P2WPKH address under a shared xpub");
  assert.ok(xpub.result.compromised);
  assert.match(xpub.result.via, /xpub/);
});

test("Solana has no fresh-address protection", () => {
  const solana = byName("Solana account that has only received funds");
  assert.ok(solana.result.compromised);
  assert.match(solana.result.via, /address itself/);
});

// ---- Exit race -------------------------------------------------------------

const slow = ATTACKERS.find((a) => a.label.startsWith("slow"))!;
const fast = ATTACKERS.find((a) => a.label.startsWith("fast"))!;
const plan = (prefix: string) =>
  EXIT_PLANS.find((p) => p.label.startsWith(prefix))!;

test("a slow (about a week) break cannot win any exit race", () => {
  for (const p of EXIT_PLANS)
    assert.equal(attackerWinsExitRace(slow, p), false, p.label);
});

test("a minutes-scale break can front-run a Bitcoin exit in the public mempool", () => {
  assert.equal(attackerWinsExitRace(fast, plan("Bitcoin, public")), true);
});

test("private submission closes the mempool window", () => {
  const p = plan("Bitcoin, private");
  assert.equal(exposureSeconds(p), 0);
  assert.equal(attackerWinsExitRace(fast, p), false);
});

test("funds left at a burned address are at risk from any attacker", () => {
  for (const attacker of ATTACKERS)
    assert.equal(leftoverAtRisk(attacker), true);
});
