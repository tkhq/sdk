/**
 * Bitcoin operational wallets: Turnkey and chain I/O. Works on any Turnkey HD
 * wallet. The signer is your existing API user (API_PUBLIC_KEY /
 * API_PRIVATE_KEY) and your existing policies apply; there is no root quorum
 * here, because this is the everyday wallet.
 */
import type * as bitcoin from "bitcoinjs-lib";
import { Turnkey } from "@turnkey/sdk-server";
import {
  loadBitcoinNetwork,
  requireEnv,
  type BitcoinNetwork,
} from "../../../../src/core/config";
import { resultOf, type Activity } from "../../../../src/core/quorum";
import type { ApiClient } from "../../../../src/core/turnkey";
import { addressKind, mempool, type SpendInput } from "../bitcoin";
import {
  assertFresh,
  combineSigned,
  nextChangePath,
  outputScriptHex,
  report,
  type AddressReport,
  type Built,
} from "./plan";

export type WalletAccount = {
  address: string;
  path: string;
  addressFormat: string;
};

function operationalClient(): {
  client: ApiClient;
  organizationId: string;
} {
  // The wallet can live in your parent organization or a sub-organization.
  const organizationId =
    process.env.BTC_ORGANIZATION_ID?.trim() || requireEnv("ORGANIZATION_ID");
  const client = new Turnkey({
    apiBaseUrl: process.env.BASE_URL?.trim() || "https://api.turnkey.com",
    apiPublicKey: requireEnv("API_PUBLIC_KEY"),
    apiPrivateKey: requireEnv("API_PRIVATE_KEY"),
    defaultOrganizationId: organizationId,
  }).apiClient();
  return { client, organizationId };
}

/** Every account in the wallet, across all pages. */
async function listAccounts(
  client: ApiClient,
  organizationId: string,
  walletId: string,
): Promise<WalletAccount[]> {
  const all: WalletAccount[] = [];
  let after: string | undefined;
  for (;;) {
    const { accounts } = await client.getWalletAccounts({
      organizationId,
      walletId,
      paginationOptions: { limit: "100", ...(after ? { after } : {}) },
    });
    all.push(
      ...accounts.map((a) => ({
        address: a.address,
        path: a.path,
        addressFormat: a.addressFormat,
      })),
    );
    if (accounts.length < 100) return all;
    after = accounts[accounts.length - 1]!.walletAccountId;
  }
}

/**
 * The wallet's accounts whose address is valid on `net`, one per output
 * script. This goes by the address, not the account's format name: signet
 * and testnet accounts on one key share an address, and an address that
 * shows on the chain must be scanned whichever format created it.
 */
export function bitcoinAccounts(
  accounts: WalletAccount[],
  net: BitcoinNetwork,
): WalletAccount[] {
  const seen = new Set<string>();
  return accounts.filter((a) => {
    if (addressKind(a.address, net.network) === "unknown") return false;
    const script = outputScriptHex(a.address, net.network);
    if (seen.has(script)) return false;
    seen.add(script);
    return true;
  });
}

/** Classifies each of the wallet's Bitcoin addresses from public chain data. */
async function scanWallet(
  net: BitcoinNetwork,
  accounts: WalletAccount[],
): Promise<AddressReport[]> {
  const reports: AddressReport[] = [];
  // A few at a time, to stay polite to the public API.
  for (let i = 0; i < accounts.length; i += 4) {
    const batch = accounts.slice(i, i + 4);
    reports.push(
      ...(await Promise.all(
        batch.map(async (a) => {
          const [stats, utxos] = await Promise.all([
            mempool.stats(net, a.address),
            mempool.utxos(net, a.address),
          ]);
          return report({
            address: a.address,
            path: a.path,
            network: net.network,
            stats,
            // Previous transactions are fetched later, only for what is spent.
            utxos: utxos.map((u) => ({ ...u, txHex: "" })),
          });
        }),
      )),
    );
  }
  return reports;
}

/** Fetches the previous transactions a PSBT needs for the given addresses. */
export async function withTxHex(
  net: BitcoinNetwork,
  reports: AddressReport[],
): Promise<AddressReport[]> {
  return Promise.all(
    reports.map(async (r) => ({
      ...r,
      utxos: await Promise.all(
        r.utxos.map(
          async (u): Promise<SpendInput> => ({
            ...u,
            txHex: u.txHex || (await mempool.txHex(net, u.txid)),
          }),
        ),
      ),
    })),
  );
}

/**
 * Creates a new wallet account at the next change path this wallet hasn't
 * used, and checks onchain that the address is unused. The onchain check
 * can't see offchain use, such as an exported or imported seed.
 */
async function createFreshAddress(input: {
  client: ApiClient;
  organizationId: string;
  walletId: string;
  net: BitcoinNetwork;
  allAccounts: WalletAccount[];
  reports: AddressReport[];
}): Promise<{ address: string; path: string }> {
  // Every account counts, whatever its format: two formats at one path share
  // a key, and a Taproot account at that path would already expose it.
  const path = nextChangePath(
    input.net.path,
    input.allAccounts.map((a) => a.path),
  );
  const response = await input.client.createWalletAccounts({
    organizationId: input.organizationId,
    walletId: input.walletId,
    accounts: [
      {
        curve: "CURVE_SECP256K1",
        pathFormat: "PATH_FORMAT_BIP32",
        path,
        addressFormat: input.net.addressFormat,
      },
    ],
  });
  const activity = response.activity as Activity;
  if (activity.status !== "ACTIVITY_STATUS_COMPLETED") {
    throw new Error(
      `Creating a fresh address is ${activity.status} (activity ${activity.id}). If your policies need an approval, approve it and rerun.`,
    );
  }
  const [address] = resultOf<{ addresses: string[] }>(
    activity,
    "createWalletAccountsResult",
  ).addresses;
  if (!address) throw new Error("createWalletAccounts returned no address.");
  assertFresh({
    address,
    network: input.net.network,
    stats: await mempool.stats(input.net, address),
    walletReports: input.reports,
    role: "New address",
  });
  return { address, path };
}

/**
 * Has Turnkey sign the PSBT once per input address (each call signs only the
 * inputs that address owns), then merges the signatures and finalizes.
 */
async function signAndFinalize(input: {
  client: ApiClient;
  organizationId: string;
  psbt: bitcoin.Psbt;
  signers: string[];
  network: bitcoin.Network;
}): Promise<string> {
  const signed: string[] = [];
  for (const signWith of input.signers) {
    const response = await input.client.signTransaction({
      organizationId: input.organizationId,
      signWith,
      unsignedTransaction: input.psbt.toHex(),
      type: "TRANSACTION_TYPE_BITCOIN",
    });
    const activity = response.activity as Activity;
    if (activity.status !== "ACTIVITY_STATUS_COMPLETED") {
      throw new Error(
        `Signing with ${signWith} is ${activity.status} (activity ${activity.id}). Nothing was broadcast. If a policy needs an approval, approve it and rerun; if it was denied, check your policies.`,
      );
    }
    signed.push(
      resultOf<{ signedTransaction: string }>(activity, "signTransactionResult")
        .signedTransaction,
    );
    console.log(`  signed inputs owned by ${signWith}`);
  }
  const merged = combineSigned(input.psbt, signed, input.network);
  merged.finalizeAllInputs();
  return merged.extractTransaction().toHex();
}

/**
 * Broadcasts, or prints the raw transaction when BTC_BROADCAST=print.
 * Returns true if it broadcast.
 */
export async function broadcastOrPrint(
  net: BitcoinNetwork,
  raw: string,
): Promise<boolean> {
  if (process.env.BTC_BROADCAST === "print") {
    console.log(`Signed transaction (not broadcast):\n${raw}`);
    return false;
  }
  const txid = await mempool.broadcast(net, raw);
  console.log(`Broadcast: ${net.explorer}/tx/${txid}`);
  return true;
}

/**
 * The wallet a btc:* command works on, on BTC_NETWORK: its accounts, and the
 * scan, fresh-address and signing steps bound to it.
 */
export async function openWallet(walletId: string) {
  const net = loadBitcoinNetwork();
  const { client, organizationId } = operationalClient();
  const accounts = await listAccounts(client, organizationId, walletId);
  return {
    net,
    scan: () => scanWallet(net, bitcoinAccounts(accounts, net)),
    nextChangePath: () =>
      nextChangePath(
        net.path,
        accounts.map((a) => a.path),
      ),
    createFreshAddress: (reports: AddressReport[]) =>
      createFreshAddress({
        client,
        organizationId,
        walletId,
        net,
        allAccounts: accounts,
        reports,
      }),
    sign: (built: Built) =>
      signAndFinalize({
        client,
        organizationId,
        psbt: built.psbt,
        signers: built.signers,
        network: net.network,
      }),
  };
}

export function checkMaxFee(fee: number, maxFee: number | undefined): void {
  if (maxFee !== undefined && fee > maxFee) {
    throw new Error(
      `The fee ${fee} sats is above --max-fee ${maxFee}. Nothing was signed.`,
    );
  }
}
