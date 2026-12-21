/**
 * Generate the post-quantum key this account will attest to.
 */
import { bytesToHex } from '@noble/hashes/utils.js';

import * as keystore from './pq/keystore';
import { DEFAULT_SCHEME, measure, requireScheme } from './pq/schemes';

function main() {
  const scheme = requireScheme(process.env.PQ_SCHEME ?? DEFAULT_SCHEME);
  const { publicKey, secretKey } = scheme.signer.keygen();

  keystore.saveKey({
    scheme: scheme.id,
    publicKey: bytesToHex(publicKey),
    secretKey: bytesToHex(secretKey),
  });

  const sizes = measure(scheme);
  console.log(`${scheme.id} key generated 🔐  (${scheme.standard})\n`);
  console.log(`  public key : ${publicKey.length} bytes`);
  console.log(`  secret key : ${secretKey.length} bytes`);
  console.log(`  signature  : ${sizes.signature} bytes`);
  console.log(`\n  saved to   : ${keystore.keyPath()}`);
  console.log(
    "\nThis key is held in plain software — Turnkey's enclaves do not sign\n" +
      "post-quantum schemes. See the README's 'What this does not do'.",
  );
  console.log(
    `\nSet PQ_SCHEME to pick another scheme. Run \`pnpm run size-budget\` to see\n` +
      'why the public key is committed to rather than published.',
  );
}

main();
