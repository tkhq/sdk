import * as path from "path";
import * as dotenv from "dotenv";
import {
  createTokenSafetyClient,
  type AddressScreen,
} from "token-safety-check";

// Load environment variables from `.env.local`
dotenv.config({ path: path.resolve(process.cwd(), ".env.local") });

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required env var: ${name}`);
  return value;
}

// The screening client pays for each check itself (x402, USDC on Base) from a
// separate low-balance wallet. It is not the Turnkey wallet that sends funds.
export function createScreeningClient() {
  return createTokenSafetyClient({
    privateKey: requireEnv("SCREENING_PRIVATE_KEY") as `0x${string}`,
    maxUsdPerCheck: Number(process.env.MAX_USD_PER_CHECK ?? "0.02"),
  });
}

export function printScreen(screen: AddressScreen) {
  console.log(
    `Screen of ${screen.address} on ${screen.chain}: ${screen.verdict}`,
  );
  for (const reason of screen.reasons) {
    console.log(`  [${reason.level}] ${reason.code}: ${reason.text}`);
  }
}
