/**
 * Offline simulation of an attacker who can recover any private key from its
 * public key. It needs no network access and no Turnkey credentials.
 *
 *   pnpm attack-sim
 */
import {
  ATTACKERS,
  EXIT_PLANS,
  attackerWinsExitRace,
  runScenarios,
} from "../attack/scenarios";

console.log(
  "Simulated attacker: can recover the private key for any public key it sees.\n" +
    "It only sees what is public: addresses, transactions, signatures, shared xpubs.\n",
);

let unexpected = 0;
for (const o of runScenarios()) {
  if (!o.result.compromised !== o.expectSafe) unexpected++;
  console.log(
    `${o.result.compromised ? "DRAINED" : "SAFE   "}  [${o.chain}] ${o.name}`,
  );
  console.log(`         history: ${o.history}`);
  console.log(
    o.result.compromised
      ? `         key found via: ${o.result.via}`
      : "         no public key for this address in anything the attacker can see",
  );
}

console.log(
  "\nExit race: the exit transaction reveals the key. Can the attacker spend first?\n",
);
for (const plan of EXIT_PLANS) {
  for (const attacker of ATTACKERS) {
    console.log(
      `${attackerWinsExitRace(attacker, plan) ? "AT RISK" : "SAFE   "}  ${plan.label} (key visible ~${plan.exposureSeconds}s) vs ${attacker.label}`,
    );
  }
}
console.log(
  "\nAfter the exit, anything left at or later sent to the old address is exposed to any attacker.",
);

if (unexpected > 0) {
  console.error(
    `\n${unexpected} scenario(s) did not match the expected outcome.`,
  );
  process.exit(1);
}
