/**
 * Small Solana helpers, mirroring `with-solana/src/utils/solanaNetwork.ts`.
 */
import {
  Connection,
  PublicKey,
  Transaction,
  VersionedTransaction,
  sendAndConfirmRawTransaction,
} from '@solana/web3.js';
import { bs58 } from '@turnkey/encoding';

export function connect(endpoint: string = 'https://api.devnet.solana.com'): Connection {
  return new Connection(endpoint, 'confirmed');
}

export async function balance(connection: Connection, address: string): Promise<number> {
  return connection.getBalance(new PublicKey(address));
}

export async function broadcast(
  connection: Connection,
  signedTransaction: Transaction | VersionedTransaction,
  network: 'devnet' | 'mainnet' = 'devnet',
): Promise<string> {
  let signature: Uint8Array;
  if ('version' in signedTransaction) {
    signature = signedTransaction.signatures[0]!;
  } else {
    const sig = signedTransaction.signatures[0];
    if (!sig?.signature) {
      throw new Error('transaction is not signed');
    }
    signature = sig.signature;
  }

  const latestBlockHash = await connection.getLatestBlockhash();
  const transactionHash = await sendAndConfirmRawTransaction(
    connection,
    Buffer.from(signedTransaction.serialize()),
    {
      blockhash: latestBlockHash.blockhash,
      lastValidBlockHeight: latestBlockHash.lastValidBlockHeight,
      signature: bs58.encode(signature),
    },
    { commitment: 'confirmed' },
  );

  console.log(
    `\nPublished! 🎉\n  https://explorer.solana.com/tx/${transactionHash}` +
      `${network === 'mainnet' ? '' : '?cluster=devnet'}`,
  );
  return transactionHash;
}
