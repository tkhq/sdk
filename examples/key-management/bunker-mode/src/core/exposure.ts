/** Whether an account's public key can be learned by an attacker. */
export type Exposure = {
  exposed: boolean;
  /** Exposed by how the chain works (Solana), not by anything the account did. */
  byDesign?: boolean;
  reasons: string[];
  notes: string[];
};

export function printExposure(exposure: Exposure): void {
  if (exposure.byDesign) {
    console.log("  public key: public by design");
  } else if (exposure.exposed) {
    console.log("  public key: EXPOSED");
  } else {
    console.log("  public key: not revealed onchain");
  }
  for (const reason of exposure.reasons) console.log(`    - ${reason}`);
  for (const note of exposure.notes) console.log(`    note: ${note}`);
}
