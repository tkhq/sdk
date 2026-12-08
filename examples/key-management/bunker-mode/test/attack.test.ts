/**
 * Attack scenarios. See THREAT_MODEL.md. The simulated attacker can break any
 * key it sees, so each test asks one question: given only public artifacts,
 * can the attacker get the public key?
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ATTACKERS,
  EXIT_PLANS,
  attackerWinsExitRace,
  runScenarios,
} from "../src/attack/scenarios";

const outcomes = runScenarios();
const via = (name: string) => {
  const o = outcomes.find((x) => x.name === name);
  assert.ok(o?.result.compromised, `expected drained: ${name}`);
  return o.result.via;
};

for (const o of outcomes) {
  test(`${o.expectSafe ? "survives" : "drained"}: ${o.name}`, () => {
    assert.equal(!o.result.compromised, o.expectSafe, o.history);
  });
}

test("only addresses that never revealed a key survive", () => {
  assert.deepEqual(
    outcomes
      .filter((o) => !o.result.compromised)
      .map((o) => o.name)
      .sort(),
    [
      "Bitcoin P2WPKH bunker that has only received funds",
      "Bitcoin single-use change address",
      "EVM bunker that has only received funds",
    ],
  );
});

test("each leak is found where the threat model says", () => {
  assert.match(via("EVM account that only signed a permit"), /EIP-712/);
  assert.match(via("EVM account set up for gas-sponsored batching"), /7702/);
  assert.match(via("Fresh P2WPKH address under a shared xpub"), /xpub/);
  assert.match(
    via("Bitcoin Taproot (P2TR) address that has only received funds"),
    /Taproot/,
  );
});

test("exit race: only a fast break against a public mempool exit wins", () => {
  const wins = EXIT_PLANS.flatMap((p) =>
    ATTACKERS.filter((a) => attackerWinsExitRace(a, p)).map(
      (a) => `${p.label} / ${a.label}`,
    ),
  );
  assert.deepEqual(wins, [
    "Bitcoin, public mempool, next-block fee / fast break (minutes)",
  ]);
});
