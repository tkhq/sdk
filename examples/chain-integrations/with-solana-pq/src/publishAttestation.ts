/**
 * Publish a post-quantum key binding for a Turnkey Solana account.
 *
 * 1. Build the canonical attestation payload.
 * 2. Sign it with the post-quantum key  -> proof of possession.
 * 3. Sign it with Turnkey's ed25519 key -> the account authorizes the binding.
 * 4. Put the compact record on chain in a memo; keep the full bundle locally.
 */
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { PublicKey, Transaction, TransactionInstruction } from '@solana/web3.js';
import { Turnkey } from '@turnkey/sdk-server';
import { TurnkeySigner } from '@turnkey/solana';
import * as dotenv from 'dotenv';
import * as path from 'path';

dotenv.config({ path: path.resolve(process.cwd(), '.env.local') });

import {
  buildAttestation,
  canonicalPayload,
  encodeOnChainRecord,
  verifyProofOfPossession,
} from './pq/attestation';
import type { AttestationBundle } from './pq/attestation';
import * as keystore from './pq/keystore';
import { MAX_TRANSACTION_BYTES, requireScheme } from './pq/schemes';
import { broadcast, connect } from './solanaNetwork';

const MEMO_PROGRAM_ID = new PublicKey('MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr');

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`missing ${name} — copy .env.local.example to .env.local`);
  }
  return value;
}

async function main() {
  const organizationId = requireEnv('ORGANIZATION_ID');
  const account = requireEnv('SOLANA_ADDRESS');

  const stored = keystore.loadKey();
  const scheme = requireScheme(stored.scheme);
  const pqPublicKey = hexToBytes(stored.publicKey);
  const pqSecretKey = hexToBytes(stored.secretKey);

  console.log('Publishing a post-quantum key attestation\n');
  console.log(`  Solana account : ${account}`);
  console.log(`  PQ scheme      : ${scheme.id}  (${scheme.standard})`);

  // 1. Canonical payload.
  const attestation = buildAttestation({
    scheme: scheme.id,
    account,
    pqPublicKey,
  });
  const payload = canonicalPayload(attestation);
  console.log(`  commitment     : ${attestation.publicKeyCommitment}`);
  console.log(`  payload        : ${payload.length} bytes\n`);

  // 2. Proof of possession, from the PQ key.
  const pqSignature = scheme.signer.sign(payload, pqSecretKey);
  if (!scheme.signer.verify(pqSignature, payload, pqPublicKey)) {
    throw new Error('PQ proof of possession failed to verify locally');
  }
  console.log(`  PQ signature   : ${pqSignature.length} bytes ✅`);

  // 3. The account authorizes the binding, in the enclave.
  const turnkeyClient = new Turnkey({
    apiBaseUrl: process.env.BASE_URL ?? 'https://api.turnkey.com',
    apiPublicKey: requireEnv('API_PUBLIC_KEY'),
    apiPrivateKey: requireEnv('API_PRIVATE_KEY'),
    defaultOrganizationId: organizationId,
  });
  const turnkeySigner = new TurnkeySigner({
    organizationId,
    client: turnkeyClient.apiClient(),
  });
  const ed25519Signature = await turnkeySigner.signMessage(payload, account);
  console.log(`  ed25519 sig    : ${ed25519Signature.length} bytes (Turnkey) ✅`);

  // 4. Compact record on chain; full bundle off chain.
  const record = encodeOnChainRecord(attestation, ed25519Signature);
  const bundle: AttestationBundle = {
    attestation,
    publicKey: bytesToHex(pqPublicKey),
    pqSignature: bytesToHex(pqSignature),
    ed25519Signature: bytesToHex(ed25519Signature),
  };
  if (!verifyProofOfPossession(bundle)) {
    throw new Error('bundle failed its own verification');
  }

  const onChainBytes = Buffer.from(record, 'utf8').length;
  const fullBytes = pqPublicKey.length + pqSignature.length;
  console.log(
    `\n  on-chain record: ${onChainBytes} bytes` +
      `\n  if we inlined the key + PQ signature instead: ${fullBytes} bytes, ` +
      `which does not fit in ${MAX_TRANSACTION_BYTES} (see \`pnpm run size-budget\`)\n`,
  );

  const connection = connect(process.env.SOLANA_NODE ?? 'https://api.devnet.solana.com');
  const transaction = new Transaction();
  transaction.recentBlockhash = (await connection.getLatestBlockhash()).blockhash;
  transaction.feePayer = new PublicKey(account);
  transaction.add(
    new TransactionInstruction({
      keys: [{ pubkey: new PublicKey(account), isSigner: true, isWritable: true }],
      programId: MEMO_PROGRAM_ID,
      data: Buffer.from(record, 'utf8'),
    }),
  );

  const signed = await turnkeySigner.signTransaction(transaction, account);
  const signature = await broadcast(connection, signed);

  keystore.saveBundle(bundle);
  console.log(`  bundle saved   : ${keystore.bundlePath()}`);
  console.log(
    `\nKeep that bundle. The chain only holds the commitment; the bundle is what\n` +
      'proves which public key the commitment refers to.\n',
  );
  console.log(`Verify it with:\n  pnpm run verify-attestation ${signature}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
