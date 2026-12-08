import { ethers } from "ethers";
import * as bitcoin from "bitcoinjs-lib";
import type { Networks } from "./config";
import type { Exposure } from "./exposure";
import {
  classifyEvm,
  readEvm,
  type EvmBalances,
} from "../../chains/evm/src/evm";
import {
  addressKind,
  classifyBitcoin,
  mempool,
} from "../../chains/bitcoin/src/bitcoin";

export type ChainView = {
  address: string;
  exposure: Exposure;
  hasFunds: boolean;
  balance: string;
};

export type EvmView = ChainView & { balances: EvmBalances };
export type BitcoinView = ChainView & { sats: number };

export async function inspectEvm(
  networks: Networks,
  address: string,
): Promise<EvmView> {
  const balances = await readEvm(networks.evm, address);
  const tokens = balances.tokens
    .map((t) => `${ethers.formatUnits(t.balance, t.decimals)} ${t.symbol}`)
    .join(", ");
  return {
    address,
    exposure: classifyEvm(balances),
    balances,
    hasFunds: balances.wei > 0n || balances.tokens.some((t) => t.balance > 0n),
    balance: `${ethers.formatEther(balances.wei)} ETH${tokens ? `, ${tokens}` : ""}`,
  };
}

export async function inspectBitcoin(
  networks: Networks,
  address: string,
): Promise<BitcoinView> {
  const [stats, utxos] = await Promise.all([
    mempool.stats(networks.bitcoin, address),
    mempool.utxos(networks.bitcoin, address),
  ]);
  const sats = utxos.reduce((sum, u) => sum + u.value, 0);
  return {
    address,
    exposure: classifyBitcoin({
      address,
      network: networks.bitcoin.network,
      stats,
    }),
    sats,
    hasFunds: sats > 0,
    balance: `${sats} sats`,
  };
}

// ---- Address validation, with the env var name in the error ---------------

export function checkEvmAddress(envName: string, value: string): string {
  try {
    return ethers.getAddress(value);
  } catch {
    throw new Error(`${envName}="${value}" is not a valid EVM address.`);
  }
}

export function checkBitcoinAddress(
  envName: string,
  value: string,
  network: bitcoin.Network,
): string {
  try {
    bitcoin.address.toOutputScript(value, network);
  } catch {
    throw new Error(
      `${envName}="${value}" is not a valid address for this Bitcoin network.`,
    );
  }
  return value;
}

export function isP2wpkh(value: string, network: bitcoin.Network): boolean {
  return addressKind(value, network) === "p2wpkh";
}

/**
 * Checks that the addresses Turnkey returned are the formats we asked for, in
 * the order we asked for them (EVM, then Bitcoin P2WPKH).
 */
export function checkAccountAddresses(
  addresses: { evm: string; bitcoin: string },
  networks: Networks,
): boolean {
  try {
    ethers.getAddress(addresses.evm);
  } catch {
    return false;
  }
  return isP2wpkh(addresses.bitcoin, networks.bitcoin.network);
}

/** Same address, compared by output script (case-insensitive bech32). */
export function sameBitcoinAddress(
  a: string,
  b: string,
  network: bitcoin.Network,
): boolean {
  return bitcoin.address
    .toOutputScript(a, network)
    .equals(bitcoin.address.toOutputScript(b, network));
}
