import * as path from "path";
import * as dotenv from "dotenv";
import * as bitcoin from "bitcoinjs-lib";

/** The example's folder (where package.json, .env.local and .bunker/ live). */
export const EXAMPLE_ROOT = path.resolve(__dirname, "..", "..");

dotenv.config({ path: path.join(EXAMPLE_ROOT, ".env.local") });

// ---------------------------------------------------------------------------
// Networks. Everything defaults to a testnet. Mainnet needs ALLOW_MAINNET=true.
// ---------------------------------------------------------------------------

export type Erc20 = { symbol: string; address: string; decimals: number };

export type EvmNetwork = {
  key: string;
  label: string;
  caip2: "eip155:84532" | "eip155:11155111" | "eip155:8453";
  chainId: number;
  rpcUrl: string;
  explorer: string;
  tokens: Erc20[];
  mainnet: boolean;
};

export const EVM_NETWORKS: Record<string, EvmNetwork> = {
  "base-sepolia": {
    key: "base-sepolia",
    label: "Base Sepolia",
    caip2: "eip155:84532",
    chainId: 84532,
    rpcUrl: optionalEnv("EVM_RPC_URL") ?? "https://sepolia.base.org",
    explorer: "https://sepolia.basescan.org",
    tokens: [
      {
        symbol: "USDC",
        address: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
        decimals: 6,
      },
    ],
    mainnet: false,
  },
  sepolia: {
    key: "sepolia",
    label: "Ethereum Sepolia",
    caip2: "eip155:11155111",
    chainId: 11155111,
    rpcUrl:
      optionalEnv("EVM_RPC_URL") ??
      "https://ethereum-sepolia-rpc.publicnode.com",
    explorer: "https://sepolia.etherscan.io",
    tokens: [
      {
        symbol: "USDC",
        address: "0x1c7D4B196Cb0C7B01d743Fbc6116a902379C7238",
        decimals: 6,
      },
    ],
    mainnet: false,
  },
  base: {
    key: "base",
    label: "Base",
    caip2: "eip155:8453",
    chainId: 8453,
    rpcUrl: optionalEnv("EVM_RPC_URL") ?? "https://mainnet.base.org",
    explorer: "https://basescan.org",
    tokens: [
      {
        symbol: "USDC",
        address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
        decimals: 6,
      },
    ],
    mainnet: true,
  },
};

export type BitcoinNetwork = {
  key: string;
  label: string;
  // Only P2WPKH formats: the address commits to a hash of the public key.
  addressFormat:
    | "ADDRESS_FORMAT_BITCOIN_SIGNET_P2WPKH"
    | "ADDRESS_FORMAT_BITCOIN_TESTNET_P2WPKH"
    | "ADDRESS_FORMAT_BITCOIN_MAINNET_P2WPKH";
  // BIP-84 path. Coin type 1' for test networks, 0' for mainnet.
  path: string;
  mempoolApi: string;
  explorer: string;
  network: bitcoin.Network;
  mainnet: boolean;
};

export const BITCOIN_NETWORKS: Record<string, BitcoinNetwork> = {
  signet: {
    key: "signet",
    label: "Bitcoin Signet",
    addressFormat: "ADDRESS_FORMAT_BITCOIN_SIGNET_P2WPKH",
    path: "m/84'/1'/0'/0/0",
    mempoolApi: "https://mempool.space/signet/api",
    explorer: "https://mempool.space/signet",
    network: bitcoin.networks.testnet,
    mainnet: false,
  },
  testnet4: {
    key: "testnet4",
    label: "Bitcoin Testnet4",
    addressFormat: "ADDRESS_FORMAT_BITCOIN_TESTNET_P2WPKH",
    path: "m/84'/1'/0'/0/0",
    mempoolApi: "https://mempool.space/testnet4/api",
    explorer: "https://mempool.space/testnet4",
    network: bitcoin.networks.testnet,
    mainnet: false,
  },
  mainnet: {
    key: "mainnet",
    label: "Bitcoin",
    addressFormat: "ADDRESS_FORMAT_BITCOIN_MAINNET_P2WPKH",
    path: "m/84'/0'/0'/0/0",
    mempoolApi: "https://mempool.space/api",
    explorer: "https://mempool.space",
    network: bitcoin.networks.bitcoin,
    mainnet: true,
  },
};

export type SolanaNetwork = {
  key: string;
  label: string;
  caip2: "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1" | "solana:mainnet";
  genesisHash: string;
  rpcUrl: string;
  explorerSuffix: string;
  mainnet: boolean;
};

export const SOLANA_NETWORKS: Record<string, SolanaNetwork> = {
  devnet: {
    key: "devnet",
    label: "Solana Devnet",
    caip2: "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
    genesisHash: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
    rpcUrl: optionalEnv("SOLANA_RPC_URL") ?? "https://api.devnet.solana.com",
    explorerSuffix: "?cluster=devnet",
    mainnet: false,
  },
  mainnet: {
    key: "mainnet",
    label: "Solana",
    caip2: "solana:mainnet",
    genesisHash: "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d",
    rpcUrl:
      optionalEnv("SOLANA_RPC_URL") ?? "https://api.mainnet-beta.solana.com",
    explorerSuffix: "",
    mainnet: true,
  },
};

// Standard account paths. The EVM and Bitcoin paths end in two non-hardened
// levels (BIP-44 and BIP-84), which only matters if the account-level xpub is
// shared: never share it. Each bunker also has its own seed, so nothing leaked
// from another wallet can reach it.
export const EVM_PATH = "m/44'/60'/0'/0/0";
export const SOLANA_PATH = "m/44'/501'/0'/0'";

// ---------------------------------------------------------------------------
// Environment
// ---------------------------------------------------------------------------

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value || value.trim() === "") {
    throw new Error(
      `Missing ${name}. Copy .env.local.example to .env.local and fill it in.`,
    );
  }
  return value.trim();
}

export function optionalEnv(name: string): string | undefined {
  const value = process.env[name];
  return value && value.trim() !== "" ? value.trim() : undefined;
}

function pick<T extends { mainnet: boolean; label: string }>(
  table: Record<string, T>,
  envName: string,
  fallback: string,
  fixed = false,
): T {
  const key = (fixed ? fallback : (process.env[envName] ?? fallback))
    .trim()
    .toLowerCase();
  const value = table[key];
  if (!value) {
    throw new Error(
      `Unknown ${envName}="${key}". Valid values: ${Object.keys(table).join(", ")}`,
    );
  }
  if (value.mainnet && process.env.ALLOW_MAINNET !== "true") {
    throw new Error(
      `${envName}="${key}" is a mainnet. Set ALLOW_MAINNET=true if you really mean it.`,
    );
  }
  if (value.mainnet) {
    console.warn(
      `WARNING: ${value.label} is a mainnet. Real funds are at stake.`,
    );
  }
  return value;
}

export type Networks = {
  evm: EvmNetwork;
  bitcoin: BitcoinNetwork;
  solana: SolanaNetwork;
};

/** Just the Bitcoin network (BTC_NETWORK), for the operational-wallet commands. */
export function loadBitcoinNetwork(): BitcoinNetwork {
  return pick(BITCOIN_NETWORKS, "BTC_NETWORK", "signet");
}

export function loadNetworks(): Networks {
  return {
    evm: pick(EVM_NETWORKS, "EVM_NETWORK", "base-sepolia"),
    bitcoin: pick(BITCOIN_NETWORKS, "BTC_NETWORK", "signet"),
    solana: pick(SOLANA_NETWORKS, "SOLANA_NETWORK", "devnet"),
  };
}

/**
 * Networks a bunker was created on. Scripts use these rather than the current
 * env, so changing EVM_NETWORK later can't point a script at the wrong chain.
 */
export function networksFromState(saved: {
  evm: string;
  bitcoin: string;
  solana: string;
}): Networks {
  return {
    evm: pick(EVM_NETWORKS, "saved EVM network", saved.evm, true),
    bitcoin: pick(
      BITCOIN_NETWORKS,
      "saved Bitcoin network",
      saved.bitcoin,
      true,
    ),
    solana: pick(SOLANA_NETWORKS, "saved Solana network", saved.solana, true),
  };
}

export function useGasSponsorship(): boolean {
  return (process.env.USE_GAS_SPONSORSHIP ?? "true").toLowerCase() === "true";
}

export const CHAINS = ["evm", "bitcoin", "solana"] as const;
export type Chain = (typeof CHAINS)[number];
