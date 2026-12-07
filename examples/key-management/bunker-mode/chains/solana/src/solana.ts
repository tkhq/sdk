import {
  Connection,
  PublicKey,
  SystemProgram,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import type { SolanaNetwork } from "../../../src/core/config";
import type { Exposure } from "../../../src/core/exposure";

export const SOLANA_FEE_LAMPORTS = 5_000n;
export const LAMPORTS_PER_SOL = 1_000_000_000n;

/**
 * A Solana address is the ed25519 public key itself, so there is no hash to
 * hide behind. A Solana "bunker" can't keep the key secret. What this example
 * gives you on Solana is a seed-backed account that nobody can sign with
 * except the root quorum, which keeps you ready for Solana's announced
 * post-quantum recovery path (see the README).
 */
export function classifySolana(): Exposure {
  return {
    exposed: true,
    byDesign: true,
    reasons: ["a Solana address is its ed25519 public key"],
    notes: [
      "Expected. Solana accounts can't be shielded by a fresh address; see the README for what does help.",
    ],
  };
}

export function connection(network: SolanaNetwork): Connection {
  return new Connection(network.rpcUrl, "confirmed");
}

export async function lamports(
  network: SolanaNetwork,
  address: string,
): Promise<bigint> {
  const rpc = connection(network);
  await checkCluster(network, rpc);
  return BigInt(await rpc.getBalance(new PublicKey(address)));
}

const checkedClusters = new Set<string>();

/** Checks that the RPC (which SOLANA_RPC_URL can override) serves the right cluster. */
async function checkCluster(
  network: SolanaNetwork,
  rpc: Connection,
): Promise<void> {
  if (checkedClusters.has(network.rpcUrl)) return;
  const genesis = await rpc.getGenesisHash();
  if (genesis !== network.genesisHash) {
    throw new Error(
      `The Solana RPC at ${network.rpcUrl} serves a different cluster than ${network.label}. Check SOLANA_RPC_URL.`,
    );
  }
  checkedClusters.add(network.rpcUrl);
}

/** Unsigned v0 transfer, hex-encoded the way `solSendTransaction` expects. */
export function buildTransfer(input: {
  from: string;
  to: string;
  lamports: bigint;
  recentBlockhash: string;
}): string {
  const from = new PublicKey(input.from);
  const message = new TransactionMessage({
    payerKey: from,
    recentBlockhash: input.recentBlockhash,
    instructions: [
      SystemProgram.transfer({
        fromPubkey: from,
        toPubkey: new PublicKey(input.to),
        lamports: input.lamports,
      }),
    ],
  }).compileToV0Message();
  return Buffer.from(new VersionedTransaction(message).serialize()).toString(
    "hex",
  );
}

export function formatSol(value: bigint): string {
  const whole = value / LAMPORTS_PER_SOL;
  const fraction = (value % LAMPORTS_PER_SOL).toString().padStart(9, "0");
  return `${whole}.${fraction}`;
}

export function parseSol(value: string): bigint {
  const [whole = "0", fraction = ""] = value.trim().split(".");
  if (!/^\d+$/.test(whole) || !/^\d*$/.test(fraction) || fraction.length > 9) {
    throw new Error(`Invalid SOL amount "${value}"`);
  }
  return (
    BigInt(whole) * LAMPORTS_PER_SOL + BigInt(fraction.padEnd(9, "0") || "0")
  );
}
