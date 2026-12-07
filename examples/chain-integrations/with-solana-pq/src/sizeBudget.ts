/**
 * Why a post-quantum public key cannot go on Solana today.
 *
 * This script measures each scheme's real sizes, builds a real memo transaction
 * around them, and serializes it to see what actually fits. Needs no credentials
 * and no network.
 */
import { PublicKey, Transaction, TransactionInstruction } from '@solana/web3.js';

import { MAX_TRANSACTION_BYTES, MAX_TRANSACTION_BYTES_V1, SCHEMES, measure } from './pq/schemes';
import type { SchemeId } from './pq/schemes';

const MEMO_PROGRAM_ID = new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');

/** A placeholder blockhash, so this runs offline. */
const PLACEHOLDER_BLOCKHASH = '11111111111111111111111111111111';

/**
 * Serialized size of a one-signer memo transaction carrying `payloadBytes` of
 * memo data.
 *
 * The fixed overhead is measured from a real serialized transaction; the payload
 * is then added arithmetically, because `@solana/web3.js` refuses to serialize a
 * message larger than the 1232-byte packet limit at all — which is itself a neat
 * demonstration of the constraint this script is about.
 */
function memoTransactionBytes(payloadBytes: number, signer: PublicKey): number {
  const transaction = new Transaction();
  transaction.recentBlockhash = PLACEHOLDER_BLOCKHASH;
  transaction.feePayer = signer;
  transaction.add(
    new TransactionInstruction({
      keys: [{ pubkey: signer, isSigner: true, isWritable: true }],
      programId: MEMO_PROGRAM_ID,
      data: Buffer.alloc(0),
    }),
  );
  // serializeMessage() omits the signature array; add it back explicitly.
  const message = transaction.serializeMessage().length;
  const signatures = 1 + 64; // compact-array length prefix + one ed25519 signature
  // Instruction data length is a compact-u16: 1 byte below 128, 2 below 16384.
  const lengthPrefixGrowth = payloadBytes >= 128 ? 1 : 0;
  return message + signatures + payloadBytes + lengthPrefixGrowth;
}

/** Confirm the arithmetic against a real serialization, at a size that fits. */
function selfCheckOverhead(signer: PublicKey): void {
  const probe = 512;
  const transaction = new Transaction();
  transaction.recentBlockhash = PLACEHOLDER_BLOCKHASH;
  transaction.feePayer = signer;
  transaction.add(
    new TransactionInstruction({
      keys: [{ pubkey: signer, isSigner: true, isWritable: true }],
      programId: MEMO_PROGRAM_ID,
      data: Buffer.alloc(probe),
    }),
  );
  const actual = transaction.serializeMessage().length + 1 + 64;
  const predicted = memoTransactionBytes(probe, signer);
  if (actual !== predicted) {
    throw new Error(`size model is wrong: predicted ${predicted}, actually serialized ${actual}`);
  }
}

function main() {
  const signer = new PublicKey('11111111111111111111111111111112');
  selfCheckOverhead(signer);

  const overhead = memoTransactionBytes(0, signer);
  console.log('Solana transaction size budget\n');
  console.log(`  Current limit (today)        : ${MAX_TRANSACTION_BYTES} bytes`);
  console.log(`  v1 format limit (SIMD-0296)  : ${MAX_TRANSACTION_BYTES_V1} bytes`);
  console.log(`  Empty 1-signer memo tx       : ${overhead} bytes of overhead`);
  console.log(`  Room for memo data today     : ${MAX_TRANSACTION_BYTES - overhead} bytes\n`);

  console.log('Carrying a full PQ public key + signature in one transaction:\n');
  const header = [
    'scheme'.padEnd(19),
    'pub'.padStart(6),
    'sig'.padStart(7),
    'tx total'.padStart(9),
    '1232?'.padStart(7),
    '4096?'.padStart(7),
  ].join('  ');
  console.log(`  ${header}`);
  console.log(`  ${'-'.repeat(header.length)}`);

  for (const id of Object.keys(SCHEMES) as SchemeId[]) {
    const scheme = SCHEMES[id];
    const sizes = measure(scheme);
    const payload = sizes.publicKey + sizes.signature;
    const total = memoTransactionBytes(payload, signer);
    const row = [
      id.padEnd(19),
      String(sizes.publicKey).padStart(6),
      `${sizes.signature}${scheme.variableLengthSignature ? '*' : ''}`.padStart(7),
      String(total).padStart(9),
      (total <= MAX_TRANSACTION_BYTES ? 'fits' : 'no').padStart(7),
      (total <= MAX_TRANSACTION_BYTES_V1 ? 'fits' : 'no').padStart(7),
    ].join('  ');
    console.log(`  ${row}`);
  }
  console.log('\n  * Falcon signature length varies between signatures.');

  console.log(
    [
      '\nWhat this means:',
      '',
      '  - No standardized PQ scheme fits a public key and signature into a',
      "    1232-byte transaction. This is the constraint SIMD-0296's v1 format",
      '    exists to lift, and why it is a prerequisite for native PQ signatures.',
      '  - Falcon-512 is the most compact of the lattice schemes, which is why it',
      '    keeps being named as the likely choice for Solana.',
      '  - SLH-DSA has tiny 32-byte keys but signatures far past even 4096 bytes,',
      '    so it is not a transaction-signing candidate at any limit discussed.',
      '',
      '  So this example commits to a 32-byte sha256 of the PQ public key on',
      '  chain, and keeps the key itself in an off-chain bundle:',
    ].join('\n'),
  );

  const commitmentOnly = memoTransactionBytes(
    Buffer.from(
      // a representative encoded record: see encodeOnChainRecord
      'c29sYW5hLXBxLWF0dGVzdGF0aW9uLXYx'.repeat(8),
      'utf8',
    ).length,
    signer,
  );
  console.log(
    `\n  Commitment-style record tx   : ~${commitmentOnly} bytes  ` +
      `(${commitmentOnly <= MAX_TRANSACTION_BYTES ? 'fits today ✅' : 'does not fit ❌'})`,
  );
}

main();
