/**
 * Verify a published attestation, the way a third party would.
 *
 * Reads the memo back off the chain, then checks:
 *   1. the on-chain record parses and matches the local bundle
 *   2. the ed25519 signature is valid for the Solana account that signed it
 *   3. the PQ public key in the bundle matches the on-chain commitment
 *   4. the PQ proof of possession is valid
 *
 * Usage: pnpm run verify-attestation <transaction-signature>
 */
import { ed25519 } from '@noble/curves/ed25519.js';
import { hexToBytes } from '@noble/hashes/utils.js';
import { PublicKey } from '@solana/web3.js';
import * as dotenv from 'dotenv';
import * as path from 'path';

dotenv.config({ path: path.resolve(process.cwd(), '.env.local') });

import {
  canonicalPayload,
  commitToPublicKey,
  decodeOnChainRecord,
  verifyProofOfPossession,
} from './pq/attestation';
import * as keystore from './pq/keystore';
import { connect } from './solanaNetwork';

let failures = 0;

function check(name: string, assertion: () => boolean | void) {
  try {
    const result = assertion();
    if (result === false) throw new Error('check returned false');
    console.log(`  ✅ ${name}`);
  } catch (error) {
    failures++;
    console.log(`  ❌ ${name}\n       ${(error as Error).message}`);
  }
}

async function main() {
  const transactionSignature = process.argv[2];
  if (!transactionSignature) {
    throw new Error('usage: pnpm run verify-attestation <transaction-signature>');
  }

  const bundle = keystore.loadBundle();
  const connection = connect(process.env.SOLANA_NODE ?? 'https://api.devnet.solana.com');

  console.log(`Verifying attestation in ${transactionSignature}\n`);

  const transaction = await connection.getTransaction(transactionSignature, {
    maxSupportedTransactionVersion: 0,
  });
  if (!transaction) {
    throw new Error('transaction not found — is it confirmed on this cluster?');
  }

  // The memo program logs its data as `Program log: Memo (len N): "<record>"`.
  const logs = transaction.meta?.logMessages ?? [];
  const memoLog = logs.find((line) => line.includes('Memo (len'));
  const recorded = memoLog?.match(/"(.*)"$/)?.[1];
  if (!recorded) {
    throw new Error(`no memo found in transaction logs:\n${logs.join('\n')}`);
  }

  const onChain = decodeOnChainRecord(recorded);
  const payload = canonicalPayload(onChain.attestation);

  console.log(`  account    : ${onChain.attestation.account}`);
  console.log(`  scheme     : ${onChain.attestation.scheme}`);
  console.log(`  commitment : ${onChain.attestation.publicKeyCommitment}`);
  console.log(`  issued at  : ${new Date(onChain.attestation.issuedAt * 1000).toISOString()}\n`);

  check(
    'on-chain record matches the local bundle',
    () => JSON.stringify(onChain.attestation) === JSON.stringify(bundle.attestation),
  );

  check('ed25519 signature is valid for the attesting account', () =>
    ed25519.verify(
      onChain.ed25519Signature,
      payload,
      new PublicKey(onChain.attestation.account).toBytes(),
    ),
  );

  check(
    "bundle's PQ public key matches the on-chain commitment",
    () =>
      commitToPublicKey(hexToBytes(bundle.publicKey)) === onChain.attestation.publicKeyCommitment,
  );

  check('PQ proof of possession is valid', () => verifyProofOfPossession(bundle));

  check('a tampered public key is rejected', () => {
    const tampered = hexToBytes(bundle.publicKey);
    tampered[0] ^= 0xff;
    return commitToPublicKey(tampered) !== onChain.attestation.publicKeyCommitment;
  });

  console.log(
    failures === 0
      ? '\nAttestation verified. ✅\n\nThis account stated, on chain and before any quantum adversary existed,\n' +
          'which post-quantum key it intends to be recognized by.'
      : `\n${failures} check(s) failed. ❌`,
  );
  if (failures > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
