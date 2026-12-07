/**
 * Offline simulation of an attacker who can recover any private key from its
 * public key. It needs no network access and no Turnkey credentials.
 *
 *   pnpm attack-sim
 */
import { runScenarios } from "../attack/scenarios";
import {
  ATTACKERS,
  EXIT_PLANS,
  attackerWinsExitRace,
  exposureSeconds,
} from "../attack/window";

function main(): void {
  console.log(
    "Simulated attacker: can recover the private key for any public key it sees.\n" +
      "It only sees what is public: addresses, transactions, signatures, shared xpubs.\n",
  );

  let unexpected = 0;
  for (const outcome of runScenarios()) {
    const safe = !outcome.result.compromised;
    if (safe !== outcome.expectSafe) unexpected++;
    const verdict = safe ? "SAFE   " : "DRAINED";
    console.log(`${verdict}  [${outcome.chain}] ${outcome.name}`);
    console.log(`         history: ${outcome.history}`);
    if (outcome.result.compromised) {
      console.log(`         key found via: ${outcome.result.via}`);
      console.log(`         proof: ${outcome.result.proof}`);
    } else {
      console.log(
        "         no public key for this address in anything the attacker can see",
      );
    }
  }

  console.log(
    "\nExit race: the exit transaction reveals the key. Can the attacker spend first?\n",
  );
  for (const plan of EXIT_PLANS) {
    for (const attacker of ATTACKERS) {
      const wins = attackerWinsExitRace(attacker, plan);
      console.log(
        `${wins ? "AT RISK" : "SAFE   "}  ${plan.label} (key visible ~${exposureSeconds(plan)}s) vs ${attacker.label}`,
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
}

main();
