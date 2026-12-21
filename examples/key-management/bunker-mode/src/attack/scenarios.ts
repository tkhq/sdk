/**
 * Attack scenarios: accounts with different histories, and what the attacker
 * can see of each. See THREAT_MODEL.md.
 */
import { ethers } from "ethers";
import * as bitcoin from "bitcoinjs-lib";
import * as ecc from "tiny-secp256k1";
import { BIP32Factory } from "bip32";
import {
  attack,
  type Artifact,
  type AttackResult,
  type Target,
} from "./attacker";

bitcoin.initEccLib(ecc);
const bip32 = BIP32Factory(ecc);
const NETWORK = bitcoin.networks.testnet;

export type Scenario = {
  name: string;
  chain: "EVM" | "Bitcoin";
  /** What the account has done, in plain words. */
  history: string;
  /** Whether bunker mode should keep this account safe. */
  expectSafe: boolean;
  target: Target;
  artifacts: Artifact[];
};

/** Deterministic test keys, so the simulation prints the same thing every run. */
const testKey = (label: string) =>
  ethers.getBytes(ethers.id(`bunker-mode attack simulation: ${label}`));
const evmWallet = (label: string) =>
  new ethers.Wallet(ethers.hexlify(testKey(label)));

function p2wpkh(label: string) {
  const privateKey = testKey(label);
  const publicKey = Buffer.from(ecc.pointFromScalar(privateKey, true)!);
  const { address, output } = bitcoin.payments.p2wpkh({
    pubkey: publicKey,
    network: NETWORK,
  });
  return { privateKey, publicKey, address: address!, output: output! };
}
type P2wpkh = ReturnType<typeof p2wpkh>;
const btcTarget = (address: string): Target => ({
  chain: "bitcoin",
  address,
  network: NETWORK,
});

/** A signed EIP-1559 transfer from `from`, as it would appear onchain. */
function evmTransfer(from: ethers.Wallet, to: string, nonce: number): Artifact {
  const tx = ethers.Transaction.from({
    type: 2,
    chainId: 84532,
    nonce,
    to,
    value: ethers.parseEther("0.1"),
    gasLimit: 21_000,
    maxFeePerGas: ethers.parseUnits("2", "gwei"),
    maxPriorityFeePerGas: ethers.parseUnits("1", "gwei"),
  });
  tx.signature = from.signingKey.sign(tx.unsignedHash);
  return { kind: "evm-transaction", raw: tx.serialized };
}

/**
 * A Bitcoin transaction spending a P2WPKH output of `from`, signed for real
 * so its witness carries `from`'s public key exactly as a mined spend would.
 */
function btcSpend(
  from: P2wpkh,
  to: Buffer,
  previousTxid: string,
  change?: Buffer,
): Artifact {
  const tx = new bitcoin.Transaction();
  tx.version = 2;
  tx.addInput(Buffer.from(previousTxid, "hex").reverse(), 0);
  tx.addOutput(to, change ? 40_000 : 90_000);
  if (change) tx.addOutput(change, 50_000);
  const scriptCode = bitcoin.payments.p2pkh({ pubkey: from.publicKey }).output!;
  const hash = tx.hashForWitnessV0(
    0,
    scriptCode,
    100_000,
    bitcoin.Transaction.SIGHASH_ALL,
  );
  const signature = bitcoin.script.signature.encode(
    Buffer.from(ecc.sign(hash, from.privateKey)),
    bitcoin.Transaction.SIGHASH_ALL,
  );
  tx.setWitness(0, [signature, from.publicKey]);
  return { kind: "bitcoin-transaction", txHex: tx.toHex() };
}

function permit(signer: ethers.Wallet, spender: string): Artifact {
  const domain = {
    name: "USD Coin",
    version: "2",
    chainId: 84532,
    verifyingContract: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
  };
  const types = {
    Permit: ["owner", "spender", "value", "nonce", "deadline"].map((name) => ({
      name,
      type: name === "owner" || name === "spender" ? "address" : "uint256",
    })),
  };
  const value = {
    owner: signer.address,
    spender,
    value: 1_000_000n,
    nonce: 0n,
    deadline: 2_000_000_000n,
  };
  const digest = ethers.TypedDataEncoder.hash(domain, types, value);
  const signature = signer.signingKey.sign(digest).serialized;
  return { kind: "eip712-signature", domain, types, value, signature };
}

export function buildScenarios(): Scenario[] {
  const dapp = "0x000000000000000000000000000000000000dEaD";
  const source = evmWallet("exposed source wallet");
  const bunker = evmWallet("evm bunker");
  const permitter = evmWallet("permit signer");
  const delegated = evmWallet("7702 delegated");

  const btcSource = p2wpkh("btc exposed source");
  const btcBunker = p2wpkh("btc bunker");
  const funding = btcSpend(btcSource, btcBunker.output, "11".repeat(32));
  const payee = p2wpkh("btc ops payee");
  const partial = p2wpkh("btc ops partial");
  const reused = p2wpkh("btc ops reused");
  const spender = p2wpkh("btc ops spender");
  const change = p2wpkh("btc ops fresh change");

  // BIP-86 Taproot key with no script tree: the address is the output key.
  const taproot = bitcoin.payments.p2tr({
    internalPubkey: Buffer.from(
      ecc.pointFromScalar(testKey("btc taproot"), true)!.subarray(1),
    ),
    network: NETWORK,
  }).address!;
  const p2pk = bitcoin.payments.p2pk({
    pubkey: Buffer.from(ecc.pointFromScalar(testKey("btc p2pk"), true)!),
  }).output!;
  const hdAccount = bip32
    .fromSeed(Buffer.from(testKey("btc hd seed")), NETWORK)
    .derivePath("m/84'/1'/0'");
  const unusedChild = bitcoin.payments.p2wpkh({
    pubkey: hdAccount.derive(0).derive(5).publicKey,
    network: NETWORK,
  }).address!;

  return [
    // ---- EVM ----
    {
      name: "EVM bunker that has only received funds",
      chain: "EVM",
      history: "received ETH from an exposed wallet, never signed anything",
      expectSafe: true,
      target: { chain: "evm", address: bunker.address },
      // The attacker sees the funding transaction, but the source signed it.
      artifacts: [evmTransfer(source, bunker.address, 7)],
    },
    {
      name: "EVM account that has sent a transaction",
      chain: "EVM",
      history: "sent one transfer",
      expectSafe: false,
      target: { chain: "evm", address: source.address },
      artifacts: [evmTransfer(source, dapp, 7)],
    },
    {
      name: "EVM account that only signed a permit",
      chain: "EVM",
      history:
        "never sent a transaction (nonce 0), but signed an EIP-2612 permit for a dapp",
      expectSafe: false,
      target: { chain: "evm", address: permitter.address },
      artifacts: [permit(permitter, dapp)],
    },
    {
      name: "EVM account set up for gas-sponsored batching",
      chain: "EVM",
      history: "signed an EIP-7702 authorization to a batching contract",
      expectSafe: false,
      target: { chain: "evm", address: delegated.address },
      artifacts: [
        {
          kind: "eip7702-authorization",
          authorization: delegated.authorizeSync({
            address: "0x000000000000000000000000000000000000beef",
            nonce: 0,
            chainId: 84532,
          }),
        },
      ],
    },
    {
      name: "EVM bunker after its exit sweep",
      chain: "EVM",
      history: "exited the bunker by signing one sweep transaction",
      expectSafe: false,
      target: { chain: "evm", address: bunker.address },
      artifacts: [evmTransfer(bunker, source.address, 0)],
    },

    // ---- Bitcoin ----
    {
      name: "Bitcoin P2WPKH bunker that has only received funds",
      chain: "Bitcoin",
      history: "received a payment, never spent",
      expectSafe: true,
      target: btcTarget(btcBunker.address),
      artifacts: [funding],
    },
    {
      name: "Bitcoin P2WPKH address that has spent",
      chain: "Bitcoin",
      history:
        "spent once; any coins still at the address (or sent there later) are exposed",
      expectSafe: false,
      target: btcTarget(btcSource.address),
      artifacts: [funding],
    },
    {
      name: "Bitcoin Taproot (P2TR) address that has only received funds",
      chain: "Bitcoin",
      history: "received a payment, never spent",
      expectSafe: false,
      target: btcTarget(taproot),
      artifacts: [],
    },
    {
      name: "Bitcoin P2PK output (early-era coins)",
      chain: "Bitcoin",
      history: "received a payment to a bare public key",
      expectSafe: false,
      target: { chain: "bitcoin-p2pk", outputScriptHex: p2pk.toString("hex") },
      artifacts: [],
    },
    {
      name: "Fresh P2WPKH address under a shared xpub",
      chain: "Bitcoin",
      history:
        "never used, but the account xpub was given to a watch-only service",
      expectSafe: false,
      target: btcTarget(unusedChild),
      artifacts: [
        {
          kind: "xpub",
          xpub: hdAccount.neutered().toBase58(),
          network: NETWORK,
          gapLimit: 20,
        },
      ],
    },

    // ---- Bitcoin operational wallets: every spend reveals the spending
    // address's key, so spend each address fully, send change to a fresh
    // address, and move anything that lands at a spent address. ----
    {
      name: "Bitcoin address that spent only some of its UTXOs",
      chain: "Bitcoin",
      history:
        "held two UTXOs and spent one; the other is still at the address under a revealed key",
      expectSafe: false,
      target: btcTarget(partial.address),
      artifacts: [btcSpend(partial, payee.output, "22".repeat(32))],
    },
    {
      name: "Bitcoin address that received a deposit after it spent",
      chain: "Bitcoin",
      history:
        "spent everything, then someone paid the old address again; the new coins sit under a revealed key",
      expectSafe: false,
      target: btcTarget(reused.address),
      artifacts: [
        btcSpend(reused, payee.output, "33".repeat(32)),
        btcSpend(btcSource, reused.output, "44".repeat(32)),
      ],
    },
    {
      name: "Bitcoin single-use change address",
      chain: "Bitcoin",
      history:
        "received the change from a payment, or a sweep of exposed addresses; the spend revealed the spending address's key, not this one",
      expectSafe: true,
      target: btcTarget(change.address),
      artifacts: [
        btcSpend(spender, payee.output, "55".repeat(32), change.output),
      ],
    },
  ];
}

export type ScenarioOutcome = Scenario & { result: AttackResult };

export function runScenarios(): ScenarioOutcome[] {
  return buildScenarios().map((s) => ({
    ...s,
    result: attack(s.target, s.artifacts),
  }));
}

// ---- The exit race -----------------------------------------------------------
//
// Leaving the bunker means signing, and the signature reveals the key. Until
// the exit is final, an attacker who can recover keys can try to spend first:
// on Bitcoin by replacing the transaction with a higher fee (full-RBF is the
// default since Bitcoin Core 28.0), on EVM chains by getting a competing
// transaction from the same account included first. A deliberately simple
// model, for orders of magnitude only.

export type ExitPlan = {
  label: string;
  /** How long the key is visible before the exit is final. Zero for private submission: the key is first seen in the block that includes it. */
  exposureSeconds: number;
};
export type Attacker = { label: string; breakSeconds: number };

export const ATTACKERS: Attacker[] = [
  // Drake's definition of a break: "fast private key recovery (e.g. in one
  // week) on available hardware".
  { label: "slow break (about a week)", breakSeconds: 7 * 24 * 3600 },
  // Google Quantum AI (arXiv 2603.28846) estimates a future quantum computer
  // could recover a key in minutes. Five minutes is an illustrative value.
  { label: "fast break (minutes)", breakSeconds: 5 * 60 },
];

export const EXIT_PLANS: ExitPlan[] = [
  { label: "Bitcoin, public mempool, next-block fee", exposureSeconds: 600 },
  { label: "Bitcoin, private submission to a miner", exposureSeconds: 0 },
  { label: "Ethereum, public mempool", exposureSeconds: 12 },
];

export const attackerWinsExitRace = (attacker: Attacker, plan: ExitPlan) =>
  attacker.breakSeconds < plan.exposureSeconds;
