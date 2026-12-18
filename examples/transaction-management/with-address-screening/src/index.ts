import {
  createPublicClient,
  createWalletClient,
  erc20Abi,
  http,
  isAddress,
  parseEther,
  parseUnits,
  type Account,
} from "viem";
import { base } from "viem/chains";
import { Turnkey as TurnkeyServerSDK } from "@turnkey/sdk-server";
import { createAccount } from "@turnkey/viem";
import { SendBlockedError } from "token-safety-check";
import { createScreeningClient, printScreen, requireEnv } from "./screening";

// Native USDC on Base
const USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";

// Usage: pnpm send <recipient> <amount> [usdc|eth] [--allow-caution]
const args = process.argv.slice(2);
const allowCaution = args.includes("--allow-caution");
const [recipient, amount, asset = "usdc"] = args.filter(
  (arg) => !arg.startsWith("--"),
);

async function main() {
  if (
    !recipient ||
    !isAddress(recipient) ||
    !amount ||
    !["usdc", "eth"].includes(asset)
  ) {
    console.error(
      "Usage: pnpm send <recipient> <amount> [usdc|eth] [--allow-caution]",
    );
    process.exit(1);
  }

  // 1. Screen the recipient before anything is signed. `beforeSend` returns the
  //    screen when the verdict is "ok" (or "caution" with allowCaution) and
  //    throws SendBlockedError otherwise. "block" never passes.
  const screener = createScreeningClient();
  try {
    const screen = await screener.beforeSend({
      to: recipient,
      chain: "base",
      allowCaution,
    });
    printScreen(screen);
  } catch (error) {
    if (error instanceof SendBlockedError) {
      printScreen(error.screen);
      console.error(
        error.screen.verdict === "caution"
          ? "Refusing to sign: verdict is caution. Re-run with --allow-caution to send anyway."
          : "Refusing to sign: recipient is blocked.",
      );
      process.exit(1);
    }
    // A failed screen (network error, price above MAX_USD_PER_CHECK, empty
    // screening wallet) also stops here: no screen, no signature.
    throw error;
  }

  // 2. Only now create the Turnkey signer and sign the transfer.
  const turnkeyClient = new TurnkeyServerSDK({
    apiBaseUrl: requireEnv("BASE_URL"),
    apiPrivateKey: requireEnv("API_PRIVATE_KEY"),
    apiPublicKey: requireEnv("API_PUBLIC_KEY"),
    defaultOrganizationId: requireEnv("ORGANIZATION_ID"),
  });

  const turnkeyAccount = await createAccount({
    client: turnkeyClient.apiClient(),
    organizationId: requireEnv("ORGANIZATION_ID"),
    signWith: requireEnv("SIGN_WITH"),
  });

  const transport = http(process.env.RPC_URL || undefined);
  const walletClient = createWalletClient({
    account: turnkeyAccount as Account,
    chain: base,
    transport,
  });
  const publicClient = createPublicClient({ chain: base, transport });

  const hash =
    asset === "eth"
      ? await walletClient.sendTransaction({
          to: recipient,
          value: parseEther(amount),
        })
      : await walletClient.writeContract({
          address: USDC_BASE,
          abi: erc20Abi,
          functionName: "transfer",
          args: [recipient, parseUnits(amount, 6)],
        });

  console.log(`Sent ${amount} ${asset.toUpperCase()} to ${recipient}`);
  console.log(`  https://basescan.org/tx/${hash}`);

  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  console.log(`  status: ${receipt.status}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
