import * as fs from "fs";
import * as path from "path";
// Load .env.local before reading BUNKER_DIR below.
import "./config";
import { EXAMPLE_ROOT, type Chain } from "./config";

/**
 * Everything the scripts need to find the bunker again lives in `.bunker/`,
 * which is gitignored. In this demo the two approver API keys are stored there
 * too, so one person can run every step. In production each approver holds
 * their own credential on their own device (a passkey or a hardware-backed
 * key) and the two keys never sit on the same machine.
 */
// Anchored to the example folder (not the shell's current directory) so the
// keys always land in the gitignored `.bunker/`. BUNKER_DIR points elsewhere,
// for example to keep several bunkers; keep any such folder out of git.
export const STATE_DIR = process.env.BUNKER_DIR
  ? path.resolve(EXAMPLE_ROOT, process.env.BUNKER_DIR)
  : path.join(EXAMPLE_ROOT, ".bunker");
export const STATE_FILE = path.join(STATE_DIR, "state.json");

export type ApproverKey = { publicKey: string; privateKey: string };

export type Approver = {
  name: string;
  userId: string;
  apiPublicKey: string;
  keyFile: string;
};

export type Burn = { at: string; reference: string };

export type BunkerState = {
  version: 1;
  createdAt: string;
  subOrganizationId: string;
  walletId: string;
  approvers: Approver[];
  // Bunkers made by earlier versions of this example also have Solana
  // entries here. They are kept in the file and ignored.
  networks: { evm: string; bitcoin: string };
  accounts: {
    evm: { address: string; path: string };
    bitcoin: { address: string; path: string };
  };
  policyIds: string[];
  burned: Partial<Record<Chain, Burn>>;
};

export function stateExists(): boolean {
  return fs.existsSync(STATE_FILE);
}

export function loadState(): BunkerState {
  if (!stateExists()) {
    throw new Error(
      `No bunker found at ${STATE_FILE}. Run \`pnpm create-bunker\` first.`,
    );
  }
  const state = JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) as BunkerState;
  if (state.version !== 1) {
    throw new Error(`Unsupported state version ${String(state.version)}`);
  }
  return state;
}

export function saveState(state: BunkerState): void {
  fs.mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2) + "\n", {
    mode: 0o600,
  });
}

/** Writes a key file inside `.bunker/` and returns its name (not its path). */
export function saveApproverKey(fileName: string, key: ApproverKey): string {
  fs.mkdirSync(STATE_DIR, { recursive: true, mode: 0o700 });
  const file = path.join(STATE_DIR, fileName);
  if (fs.existsSync(file)) {
    throw new Error(
      `${file} already exists, probably from an earlier run that didn't finish. Check whether that run created a bunker sub-organization, then move the file aside.`,
    );
  }
  fs.writeFileSync(file, JSON.stringify(key, null, 2) + "\n", {
    mode: 0o600,
    flag: "wx", // never overwrite an existing key
  });
  return fileName;
}

export function loadApproverKey(approver: Approver): ApproverKey {
  const file = path.join(STATE_DIR, path.basename(approver.keyFile));
  return JSON.parse(fs.readFileSync(file, "utf8")) as ApproverKey;
}

export function markBurned(chain: Chain, reference: string): void {
  const state = loadState();
  state.burned[chain] = { at: new Date().toISOString(), reference };
  saveState(state);
}
