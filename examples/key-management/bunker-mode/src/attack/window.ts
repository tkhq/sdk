/**
 * The exit race.
 *
 * Leaving the bunker means signing, and the signature reveals the public key.
 * From that moment an attacker who can recover keys has until the exit
 * transaction is final to recover this one and spend first: on Bitcoin by
 * replacing the transaction with a higher fee (full-RBF is the default in
 * Bitcoin Core since 28.0), on EVM chains by getting a competing transaction
 * from the same account included first.
 *
 * This is a deliberately simple model. It is useful for reasoning about
 * orders of magnitude, not for predicting a real attack.
 */

export type Submission = "public-mempool" | "private";

export type ExitPlan = {
  label: string;
  /** Typical time from broadcast to inclusion. */
  inclusionSeconds: number;
  submission: Submission;
};

export type Attacker = {
  label: string;
  /** Time to recover a private key from a public key. */
  breakSeconds: number;
};

export const ATTACKERS: Attacker[] = [
  // Drake's definition of a break: "fast private key recovery (e.g. in one
  // week) on available hardware".
  { label: "slow break (about a week)", breakSeconds: 7 * 24 * 3600 },
  // Google Quantum AI (arXiv 2603.28846) estimates a future quantum computer
  // could recover a key in minutes. Five minutes is an illustrative value.
  { label: "fast break (minutes)", breakSeconds: 5 * 60 },
];

export const EXIT_PLANS: ExitPlan[] = [
  {
    label: "Bitcoin, public mempool, next-block fee",
    inclusionSeconds: 10 * 60,
    submission: "public-mempool",
  },
  {
    label: "Bitcoin, private submission to a miner",
    inclusionSeconds: 10 * 60,
    submission: "private",
  },
  {
    label: "Ethereum, public mempool",
    inclusionSeconds: 12,
    submission: "public-mempool",
  },
];

/**
 * How long the public key is visible before the exit is final. With private
 * submission the key is first seen in the block that already includes it.
 */
export function exposureSeconds(plan: ExitPlan): number {
  return plan.submission === "private" ? 0 : plan.inclusionSeconds;
}

export function attackerWinsExitRace(
  attacker: Attacker,
  plan: ExitPlan,
): boolean {
  return attacker.breakSeconds < exposureSeconds(plan);
}

/**
 * Anything left at, or later sent to, an address whose key is public can be
 * taken at leisure, whatever the attacker's speed.
 */
export function leftoverAtRisk(attacker: Attacker): boolean {
  return Number.isFinite(attacker.breakSeconds);
}
