/**
 * The bunker's policy set.
 *
 * The real control is the root quorum: the bunker sub-organization has three
 * root users and a threshold of two, so nothing happens without two of them. Root
 * quorum actions skip the policy engine, so these DENY policies do not bind the
 * root users. They exist so that any non-root user someone adds later (an
 * automation key, a new operator) cannot use, export, delete or re-permission
 * the bunker wallet, even if a broad ALLOW policy is also added.
 *
 * Every DENY is keyed on the wallet ID, never on chain-specific fields such as
 * `eth.tx.to`. A condition that cannot be evaluated for an activity type is
 * skipped rather than treated as a match, so a DENY that mentions
 * Ethereum-only fields would silently stop applying to Bitcoin, Solana or raw
 * payload signing.
 */

export type BunkerPolicy = {
  policyName: string;
  effect: "EFFECT_DENY";
  condition: string;
  notes: string;
};

const WALLET_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function bunkerPolicies(walletId: string): BunkerPolicy[] {
  if (!WALLET_ID_PATTERN.test(walletId)) {
    // The ID is interpolated into policy conditions, so refuse anything that
    // is not a plain UUID.
    throw new Error(`Refusing to build policies for wallet ID "${walletId}"`);
  }

  return [
    {
      policyName: "Bunker: deny all use of the bunker wallet",
      effect: "EFFECT_DENY",
      condition: `wallet.id == '${walletId}'`,
      notes:
        "Matches every activity that resolves this wallet: signing (transactions, raw payloads, sends, swaps, earn), export, new accounts and wallet updates.",
    },
    {
      policyName: "Bunker: deny deleting the bunker wallet",
      effect: "EFFECT_DENY",
      // `activity.kind` matches every version of the activity, so this keeps
      // working if DELETE_WALLETS gets a new version.
      condition: `activity.kind == 'DELETE_WALLETS' && wallets.any(w, w.id == '${walletId}')`,
      notes:
        "Deleting the wallet would destroy its seed. DELETE_WALLETS does not resolve `wallet`, so it needs its own policy.",
    },
    {
      policyName: "Bunker: deny policy changes by non-root users",
      effect: "EFFECT_DENY",
      condition: `activity.resource == 'POLICY' && activity.action in ['UPDATE', 'DELETE']`,
      notes:
        "Stops a non-root user from removing the policies above. The root quorum can still change policies.",
    },
  ];
}
