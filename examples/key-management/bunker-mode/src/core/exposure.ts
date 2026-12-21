/** Whether an account's public key can be learned by an attacker. */
export type Exposure = {
  exposed: boolean;
  reasons: string[];
  notes: string[];
};

export function printExposure(exposure: Exposure): void {
  if (exposure.exposed) {
    console.log("  public key: EXPOSED");
  } else {
    console.log("  public key: not revealed onchain");
  }
  for (const reason of exposure.reasons) console.log(`    - ${reason}`);
  for (const note of exposure.notes) console.log(`    note: ${note}`);
}
