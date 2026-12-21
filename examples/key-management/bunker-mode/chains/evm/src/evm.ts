import { ethers } from "ethers";
import type { Erc20, EvmNetwork } from "../../../src/core/config";
import type { Exposure } from "../../../src/core/exposure";

export const ERC20_ABI = [
  "function balanceOf(address owner) view returns (uint256)",
  "function transfer(address to, uint256 amount) returns (bool)",
];

// EIP-7702 delegated accounts carry this code prefix followed by the delegate.
const DELEGATION_PREFIX = "0xef0100";

/**
 * An EVM address only commits to keccak256(publicKey). The public key becomes
 * recoverable from any ECDSA signature the key produces: a sent transaction,
 * an EIP-7702 authorization, or an offchain signature such as a permit or a
 * sign-in message. Only the first two leave a trace we can check onchain.
 */
export function classifyEvm(input: { nonce: number; code: string }): Exposure {
  const reasons: string[] = [];
  const code = input.code.toLowerCase();

  if (input.nonce > 0) {
    reasons.push(
      `nonce is ${input.nonce}: the account has signed onchain, so its public key can be recovered from those signatures`,
    );
  }
  if (code.startsWith(DELEGATION_PREFIX)) {
    reasons.push(
      "the account is EIP-7702 delegated: the authorization was signed by this key",
    );
  } else if (code !== "0x" && code !== "") {
    reasons.push("the address has contract code, so it is not a plain account");
  }

  return {
    exposed: reasons.length > 0,
    reasons,
    notes: [
      "Offchain signatures (permits, EIP-712 orders, sign-in messages) also reveal the public key and cannot be detected onchain. Never sign anything with a bunker account.",
    ],
  };
}

export type EvmBalances = {
  nonce: number;
  code: string;
  wei: bigint;
  tokens: Array<Erc20 & { balance: bigint }>;
};

export async function readEvm(
  network: EvmNetwork,
  address: string,
): Promise<EvmBalances> {
  const provider = new ethers.JsonRpcProvider(network.rpcUrl, network.chainId, {
    staticNetwork: true,
  });
  // A static network skips ethers' own chain detection, so check that the RPC
  // (which EVM_RPC_URL can override) really serves the bunker's chain.
  const served = Number(await provider.send("eth_chainId", []));
  if (served !== network.chainId) {
    throw new Error(
      `The EVM RPC at ${network.rpcUrl} serves chain ${served}, but this bunker is on ${network.label} (${network.chainId}). Check EVM_RPC_URL.`,
    );
  }
  const [nonce, code, wei] = await Promise.all([
    // "pending" also counts a transaction that is signed but not yet mined.
    provider.getTransactionCount(address, "pending"),
    provider.getCode(address),
    provider.getBalance(address),
  ]);
  const tokens = await Promise.all(
    network.tokens.map(async (token) => {
      const contract = new ethers.Contract(token.address, ERC20_ABI, provider);
      const balance = (await contract.getFunction("balanceOf")(
        address,
      )) as bigint;
      return { ...token, balance };
    }),
  );
  return { nonce, code, wei, tokens };
}

export type EvmCall = { to: string; value?: string; data?: string };

const erc20 = new ethers.Interface(ERC20_ABI);

/**
 * Builds one batch of transfers: each token with a non-zero amount, then the
 * native ETH. For the exit, pass the full balances: with gas sponsorship the
 * paymaster pays for gas, so everything moves and nothing is left behind at an
 * address whose key the exit reveals.
 */
export function buildSweepCalls(input: {
  destination: string;
  wei: bigint;
  tokens: Array<{ address: string; balance: bigint }>;
}): EvmCall[] {
  const destination = ethers.getAddress(input.destination);
  const calls: EvmCall[] = [];

  for (const token of input.tokens) {
    if (token.balance > 0n) {
      calls.push({
        to: ethers.getAddress(token.address),
        value: "0",
        data: erc20.encodeFunctionData("transfer", [
          destination,
          token.balance,
        ]),
      });
    }
  }
  if (input.wei > 0n) {
    calls.push({ to: destination, value: input.wei.toString() });
  }
  return calls;
}

export function sameEvmAddress(a: string, b: string): boolean {
  return ethers.getAddress(a) === ethers.getAddress(b);
}
