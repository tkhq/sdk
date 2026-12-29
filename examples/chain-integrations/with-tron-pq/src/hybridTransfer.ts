/**
 * Step 2: send a TRX transfer authorized by one ECDSA and one Falcon-512
 * signature.
 *
 * TIP-899 on transactions: "Can coexist; a multi-sig account can be authorized
 * by a mix of ECDSA + FN-DSA-512 + ML-DSA-44 signers, with cumulative
 * weight >= threshold accepted." Both signature sets share one target:
 * `txid = SHA-256(Transaction.raw)`.
 *
 *   Transaction.signature[0]   <- Turnkey, secp256k1  (weight 1)
 *   Transaction.pq_auth_sig[0] <- Falcon-512          (weight 1)
 *                                 threshold 2 -> accepted
 */
import bs58check from 'bs58check';

import * as falcon from './tip899/falcon';
import * as keystore from './tip899/keystore';
import { NILE_ENDPOINT, TronNode } from './tip899/node';
import type { PQAuthSigJson } from './tip899/types';
import { requireEnv, signWithTurnkey } from './turnkey';
import { ACTIVE_PERMISSION_ID } from './addPqSigner';

/** Nile faucet address, used as a harmless default destination. */
const DEFAULT_DESTINATION = 'TY1jfzP3s94oSzYECC89EFn17iA8S4imVZ';

function toHexAddress(base58: string): string {
  return Buffer.from(bs58check.decode(base58)).toString('hex');
}

async function main() {
  const endpoint = process.env.TRON_ENDPOINT ?? NILE_ENDPOINT;
  const node = new TronNode(endpoint);
  const turnkeyAddress = requireEnv('TRON_ADDRESS');
  const destination = process.env.TRON_DESTINATION ?? DEFAULT_DESTINATION;
  const amountSun = Number(process.env.TRON_AMOUNT_SUN ?? '1000');

  if (!(await node.isSchemeActivated('FN_DSA_512'))) {
    throw new Error('FN_DSA_512 is not activated on this chain — run `pnpm run check-network`');
  }

  const pqKey = keystore.loadWithAddress();

  console.log('Hybrid ECDSA + Falcon-512 transfer\n');
  console.log(`  from   : ${turnkeyAddress}`);
  console.log(`  to     : ${destination}`);
  console.log(`  amount : ${amountSun} SUN`);
  console.log(`  PQ key : ${pqKey.address.base58}\n`);

  // 1. Build the unsigned transfer against the 2-of-2 active permission.
  const unsigned = await node.createTrxTransfer({
    ownerAddressHex: toHexAddress(turnkeyAddress),
    toAddressHex: toHexAddress(destination),
    amountSun,
    permissionId: ACTIVE_PERMISSION_ID,
  });
  console.log(`  txID   : ${unsigned.txID}`);

  // 2. Classical leg, in the enclave.
  const ecdsaSignature = await signWithTurnkey({
    rawDataHex: unsigned.raw_data_hex,
    signWith: turnkeyAddress,
  });
  console.log(`  ECDSA  : ${ecdsaSignature.length / 2} bytes (Turnkey)`);

  // 3. Post-quantum leg, over the same txid, resampled into the length window.
  const target = Buffer.from(unsigned.txID, 'hex');
  const pqSignature = falcon.sign(target, pqKey.secretKey);
  if (!falcon.verify(pqSignature, target, pqKey.publicKey)) {
    throw new Error('locally produced Falcon signature failed to verify');
  }
  console.log(
    `  Falcon : ${pqSignature.length} bytes signature + ${pqKey.publicKey.length} bytes public key`,
  );

  const pqAuthSig: PQAuthSigJson = {
    scheme: 'FN_DSA_512',
    public_key: Buffer.from(pqKey.publicKey).toString('hex'),
    signature: Buffer.from(pqSignature).toString('hex'),
  };

  const ecdsaBytes = ecdsaSignature.length / 2;
  const pqBytes = pqSignature.length + pqKey.publicKey.length;
  console.log(
    `\n  Authorization bytes: ${ecdsaBytes} (ECDSA) + ${pqBytes} (PQ) = ${ecdsaBytes + pqBytes}` +
      `\n  That is ~${(pqBytes / ecdsaBytes).toFixed(1)}x the ECDSA leg, which is the cost TIP-899 trades for\n` +
      '  quantum resistance. Phase 2 of the TIP drops the public key from repeat\n' +
      '  transactions to claw some of it back.\n',
  );

  // 4. Broadcast with both signature sets.
  //    The JSON key must be snake_case `pq_auth_sig`. A camelCase `pqAuthSig` is
  //    silently dropped, and the node then reports the transaction as unsigned
  //    or duplicate rather than telling you the field was ignored.
  const result = await node.broadcast({
    ...unsigned,
    signature: [ecdsaSignature],
    pq_auth_sig: [pqAuthSig],
  });

  if (result.result !== true) {
    throw new Error(`broadcast rejected: ${result.code ?? 'unknown'} — ${result.message ?? ''}`);
  }

  console.log('Broadcast with both signatures! 🎉');
  console.log(`  https://nile.tronscan.org/#/transaction/${unsigned.txID}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
