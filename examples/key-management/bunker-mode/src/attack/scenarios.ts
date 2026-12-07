import { ethers } from "ethers";
import * as bitcoin from "bitcoinjs-lib";
import * as ecc from "tiny-secp256k1";
import { BIP32Factory } from "bip32";
import { Keypair } from "@solana/web3.js";
import { KeyRecoveryOracle } from "./oracle";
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
  chain: "EVM" | "Bitcoin" | "Solana";
  /** What the account has done, in plain words. */
  history: string;
  /** Whether bunker mode should keep this account safe. */
  expectSafe: boolean;
  target: Target;
  artifacts: Artifact[];
};

/** Deterministic test keys, so the simulation prints the same thing every run. */
function testKey(label: string): Uint8Array {
  return ethers.getBytes(ethers.id(`bunker-mode attack simulation: ${label}`));
}

function evmWallet(label: string, oracle: KeyRecoveryOracle): ethers.Wallet {
  const key = testKey(label);
  oracle.registerSecp256k1(key);
  return new ethers.Wallet(ethers.hexlify(key));
}

function p2wpkh(label: string, oracle: KeyRecoveryOracle) {
  const privateKey = testKey(label);
  oracle.registerSecp256k1(privateKey);
  const publicKey = Buffer.from(ecc.pointFromScalar(privateKey, true)!);
  const payment = bitcoin.payments.p2wpkh({
    pubkey: publicKey,
    network: NETWORK,
  });
  return {
    privateKey,
    publicKey,
    address: payment.address!,
    output: payment.output!,
  };
}

/** BIP-86 style Taproot key: Q = P + H_TapTweak(P)G, with no script tree. */
function p2tr(label: string, oracle: KeyRecoveryOracle) {
  let privateKey = testKey(label);
  const point = ecc.pointFromScalar(privateKey, true)!;
  if (point[0] === 0x03) privateKey = ecc.privateNegate(privateKey);
  const internal = Buffer.from(point.subarray(1));
  const tweak = bitcoin.crypto.taggedHash("TapTweak", internal);
  const tweaked = ecc.privateAdd(privateKey, tweak)!;
  // A real attacker would solve for this key directly from the address.
  oracle.registerSecp256k1(tweaked);
  return bitcoin.payments.p2tr({ internalPubkey: internal, network: NETWORK })
    .address!;
}

function solanaAccount(label: string, oracle: KeyRecoveryOracle): Keypair {
  const keypair = Keypair.fromSeed(testKey(label));
  oracle.registerEd25519(keypair);
  return keypair;
}

const PERMIT_TYPES = {
  Permit: [
    { name: "owner", type: "address" },
    { name: "spender", type: "address" },
    { name: "value", type: "uint256" },
    { name: "nonce", type: "uint256" },
    { name: "deadline", type: "uint256" },
  ],
};

/** A signed EIP-1559 transfer from `from`, as it would appear onchain. */
function signedTransfer(
  from: ethers.Wallet,
  to: string,
  nonce: number,
): string {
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
  return tx.serialized;
}

/**
 * A Bitcoin transaction spending a P2WPKH output of `from`, signed for real
 * so its witness carries `from`'s public key exactly as a mined spend would.
 */
function signedSpend(
  from: ReturnType<typeof p2wpkh>,
  toOutput: Buffer,
  previousTxid: string,
  changeOutput?: Buffer,
): string {
  const tx = new bitcoin.Transaction();
  tx.version = 2;
  tx.addInput(Buffer.from(previousTxid, "hex").reverse(), 0);
  tx.addOutput(toOutput, changeOutput ? 40_000 : 90_000);
  if (changeOutput) tx.addOutput(changeOutput, 50_000);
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
  return tx.toHex();
}

export function buildScenarios(): {
  oracle: KeyRecoveryOracle;
  scenarios: Scenario[];
} {
  const oracle = new KeyRecoveryOracle();
  const scenarios: Scenario[] = [];
  const source = evmWallet("exposed source wallet", oracle);
  const dapp = "0x000000000000000000000000000000000000dEaD";

  // ---- EVM ---------------------------------------------------------------
  const bunker = evmWallet("evm bunker", oracle);
  scenarios.push({
    name: "EVM bunker that has only received funds",
    chain: "EVM",
    history: "received ETH from an exposed wallet, never signed anything",
    expectSafe: true,
    target: { chain: "evm", address: bunker.address },
    // The attacker sees the funding transaction, but it was signed by the source.
    artifacts: [
      {
        chain: "evm",
        kind: "signed-transaction",
        raw: signedTransfer(source, bunker.address, 7),
      },
    ],
  });

  scenarios.push({
    name: "EVM account that has sent a transaction",
    chain: "EVM",
    history: "sent one transfer",
    expectSafe: false,
    target: { chain: "evm", address: source.address },
    artifacts: [
      {
        chain: "evm",
        kind: "signed-transaction",
        raw: signedTransfer(source, dapp, 7),
      },
    ],
  });

  const permitter = evmWallet("permit signer", oracle);
  const permitValue = {
    owner: permitter.address,
    spender: dapp,
    value: 1_000_000n,
    nonce: 0n,
    deadline: 2_000_000_000n,
  };
  const permitDomain = {
    name: "USD Coin",
    version: "2",
    chainId: 84532,
    verifyingContract: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
  };
  scenarios.push({
    name: "EVM account that only signed a permit",
    chain: "EVM",
    history:
      "never sent a transaction (nonce 0), but signed an EIP-2612 permit for a dapp",
    expectSafe: false,
    target: { chain: "evm", address: permitter.address },
    artifacts: [
      {
        chain: "evm",
        kind: "eip712-signature",
        domain: permitDomain,
        types: PERMIT_TYPES,
        value: permitValue,
        signature: permitter.signingKey.sign(
          ethers.TypedDataEncoder.hash(permitDomain, PERMIT_TYPES, permitValue),
        ).serialized,
      },
    ],
  });

  const signer = evmWallet("sign-in signer", oracle);
  const siwe = `example.com wants you to sign in with your Ethereum account:\n${signer.address}`;
  scenarios.push({
    name: "EVM account that only signed in to a website",
    chain: "EVM",
    history: "never sent a transaction, but signed a sign-in message",
    expectSafe: false,
    target: { chain: "evm", address: signer.address },
    artifacts: [
      {
        chain: "evm",
        kind: "personal-sign",
        message: siwe,
        signature: signer.signMessageSync(siwe),
      },
    ],
  });

  const delegated = evmWallet("7702 delegated", oracle);
  scenarios.push({
    name: "EVM account set up for gas-sponsored batching",
    chain: "EVM",
    history: "signed an EIP-7702 authorization to a batching contract",
    expectSafe: false,
    target: { chain: "evm", address: delegated.address },
    artifacts: [
      {
        chain: "evm",
        kind: "eip7702-authorization",
        authorization: delegated.authorizeSync({
          address: "0x000000000000000000000000000000000000beef",
          nonce: 0,
          chainId: 84532,
        }),
      },
    ],
  });

  const careless = evmWallet("evm bunker that signed", oracle);
  const carelessPermit = { ...permitValue, owner: careless.address };
  scenarios.push({
    name: "EVM bunker that signed one permit",
    chain: "EVM",
    history:
      "a bunker account that never sent a transaction, but was used once to sign a permit",
    expectSafe: false,
    target: { chain: "evm", address: careless.address },
    artifacts: [
      {
        chain: "evm",
        kind: "eip712-signature",
        domain: permitDomain,
        types: PERMIT_TYPES,
        value: carelessPermit,
        signature: careless.signingKey.sign(
          ethers.TypedDataEncoder.hash(
            permitDomain,
            PERMIT_TYPES,
            carelessPermit,
          ),
        ).serialized,
      },
    ],
  });

  scenarios.push({
    name: "EVM bunker after its exit sweep",
    chain: "EVM",
    history: "exited the bunker by signing one sweep transaction",
    expectSafe: false,
    target: { chain: "evm", address: bunker.address },
    artifacts: [
      {
        chain: "evm",
        kind: "signed-transaction",
        raw: signedTransfer(bunker, source.address, 0),
      },
    ],
  });

  // ---- Bitcoin -----------------------------------------------------------
  const btcSource = p2wpkh("btc exposed source", oracle);
  const btcBunker = p2wpkh("btc bunker", oracle);
  const funding = signedSpend(btcSource, btcBunker.output, "11".repeat(32));

  scenarios.push({
    name: "Bitcoin P2WPKH bunker that has only received funds",
    chain: "Bitcoin",
    history: "received a payment, never spent",
    expectSafe: true,
    target: { chain: "bitcoin", address: btcBunker.address, network: NETWORK },
    artifacts: [{ chain: "bitcoin", kind: "transaction", txHex: funding }],
  });

  scenarios.push({
    name: "Bitcoin P2WPKH address that has spent",
    chain: "Bitcoin",
    history:
      "spent once; any coins still at the address (or sent there later) are exposed",
    expectSafe: false,
    target: { chain: "bitcoin", address: btcSource.address, network: NETWORK },
    artifacts: [{ chain: "bitcoin", kind: "transaction", txHex: funding }],
  });

  scenarios.push({
    name: "Bitcoin Taproot (P2TR) address that has only received funds",
    chain: "Bitcoin",
    history: "received a payment, never spent",
    expectSafe: false,
    target: {
      chain: "bitcoin",
      address: p2tr("btc taproot", oracle),
      network: NETWORK,
    },
    artifacts: [],
  });

  const p2pkKey = testKey("btc p2pk");
  oracle.registerSecp256k1(p2pkKey);
  scenarios.push({
    name: "Bitcoin P2PK output (early-era coins)",
    chain: "Bitcoin",
    history: "received a payment to a bare public key",
    expectSafe: false,
    target: {
      chain: "bitcoin-p2pk",
      outputScriptHex: bitcoin.payments
        .p2pk({ pubkey: Buffer.from(ecc.pointFromScalar(p2pkKey, true)!) })
        .output!.toString("hex"),
    },
    artifacts: [],
  });

  const root = bip32.fromSeed(Buffer.from(testKey("btc hd seed")), NETWORK);
  const account = root.derivePath("m/84'/1'/0'");
  const child = account.derive(0).derive(5);
  oracle.registerSecp256k1(child.privateKey!);
  scenarios.push({
    name: "Fresh P2WPKH address under a shared xpub",
    chain: "Bitcoin",
    history:
      "never used, but the account xpub was given to a watch-only service",
    expectSafe: false,
    target: {
      chain: "bitcoin",
      address: bitcoin.payments.p2wpkh({
        pubkey: child.publicKey,
        network: NETWORK,
      }).address!,
      network: NETWORK,
    },
    artifacts: [
      {
        chain: "bitcoin",
        kind: "xpub",
        xpub: account.neutered().toBase58(),
        network: NETWORK,
        gapLimit: 20,
      },
    ],
  });

  // ---- Bitcoin operational wallets ---------------------------------------
  // A wallet that spends regularly. Every spend reveals the spending
  // address's key, so the rules are: spend every UTXO at an address at once,
  // send change to a fresh address, and move anything that lands at a spent
  // address.
  const payee = p2wpkh("btc ops payee", oracle);

  const partial = p2wpkh("btc ops partial", oracle);
  scenarios.push({
    name: "Bitcoin address that spent only some of its UTXOs",
    chain: "Bitcoin",
    history:
      "held two UTXOs and spent one; the other is still at the address under a revealed key",
    expectSafe: false,
    target: { chain: "bitcoin", address: partial.address, network: NETWORK },
    artifacts: [
      {
        chain: "bitcoin",
        kind: "transaction",
        txHex: signedSpend(partial, payee.output, "22".repeat(32)),
      },
    ],
  });

  const reused = p2wpkh("btc ops reused", oracle);
  scenarios.push({
    name: "Bitcoin address that received a deposit after it spent",
    chain: "Bitcoin",
    history:
      "spent everything, then someone paid the old address again; the new coins sit under a revealed key",
    expectSafe: false,
    target: { chain: "bitcoin", address: reused.address, network: NETWORK },
    artifacts: [
      {
        chain: "bitcoin",
        kind: "transaction",
        txHex: signedSpend(reused, payee.output, "33".repeat(32)),
      },
      {
        chain: "bitcoin",
        kind: "transaction",
        txHex: signedSpend(btcSource, reused.output, "44".repeat(32)),
      },
    ],
  });

  const spender = p2wpkh("btc ops spender", oracle);
  const change = p2wpkh("btc ops fresh change", oracle);
  scenarios.push({
    name: "Bitcoin single-use change address",
    chain: "Bitcoin",
    history:
      "received the change from a payment; the payment revealed the spending address's key, not this one",
    expectSafe: true,
    target: { chain: "bitcoin", address: change.address, network: NETWORK },
    artifacts: [
      {
        chain: "bitcoin",
        kind: "transaction",
        txHex: signedSpend(
          spender,
          payee.output,
          "55".repeat(32),
          change.output,
        ),
      },
    ],
  });

  const sweepTarget = p2wpkh("btc ops sweep target", oracle);
  scenarios.push({
    name: "Bitcoin fresh address that received a sweep of exposed addresses",
    chain: "Bitcoin",
    history:
      "received everything from addresses whose keys were already revealed; never spent",
    expectSafe: true,
    target: {
      chain: "bitcoin",
      address: sweepTarget.address,
      network: NETWORK,
    },
    artifacts: [
      {
        chain: "bitcoin",
        kind: "transaction",
        txHex: signedSpend(reused, sweepTarget.output, "66".repeat(32)),
      },
    ],
  });

  // ---- Solana ------------------------------------------------------------
  scenarios.push({
    name: "Solana account that has only received funds",
    chain: "Solana",
    history: "received SOL, never signed",
    expectSafe: false,
    target: {
      chain: "solana",
      address: solanaAccount("solana bunker", oracle).publicKey.toBase58(),
    },
    artifacts: [],
  });

  return { oracle, scenarios };
}

export type ScenarioOutcome = Scenario & { result: AttackResult };

export function runScenarios(): ScenarioOutcome[] {
  const { oracle, scenarios } = buildScenarios();
  return scenarios.map((scenario) => ({
    ...scenario,
    result: attack(scenario.target, scenario.artifacts, oracle),
  }));
}
