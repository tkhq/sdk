/**
 * Creates a bunker: a dedicated sub-organization with a fresh wallet (new
 * seed), three root users with a quorum threshold of two, and DENY policies
 * on the wallet.
 *
 *   pnpm create-bunker            create it
 *   pnpm create-bunker --dry-run  print the requests without sending them
 */
import * as fs from "fs";
import * as path from "path";
import { generateP256KeyPair } from "@turnkey/crypto";
import { TurnkeyRequestError } from "@turnkey/sdk-server";
import { EVM_PATH, SOLANA_PATH, loadNetworks } from "../core/config";
import { heading, parseArgs, printBody, run } from "../core/cli";
import { bunkerPolicies } from "../core/policies";
import {
  approveProposal,
  isDefinitiveRejection,
  resultOf,
  type Activity,
} from "../core/quorum";
import {
  STATE_DIR,
  saveApproverKey,
  saveState,
  stateExists,
  type BunkerState,
} from "../core/state";
import { approverClients, parentClient } from "../core/turnkey";
import { checkAccountAddresses } from "../core/inspect";

// Two approvers for day-to-day decisions and a third, backup credential, so
// losing one credential doesn't lock the funds. Any two can act.
const APPROVERS = ["bunker-approver-1", "bunker-approver-2", "bunker-backup"];
const THRESHOLD = 2;

run(async () => {
  const options = parseArgs();
  if (options.chainsGiven) {
    throw new Error(
      "create-bunker always creates EVM, Bitcoin and Solana accounts; drop --chains.",
    );
  }
  const networks = loadNetworks();

  if (stateExists() && !options.dryRun) {
    throw new Error(
      `A bunker already exists in ${STATE_DIR}. Move that folder aside (or set BUNKER_DIR) to create another one.`,
    );
  }

  // Each bunker gets a new seed. Bitcoin uses P2WPKH, whose address is a hash
  // of the public key.
  const accounts = [
    {
      curve: "CURVE_SECP256K1" as const,
      pathFormat: "PATH_FORMAT_BIP32" as const,
      path: EVM_PATH,
      addressFormat: "ADDRESS_FORMAT_ETHEREUM" as const,
    },
    {
      curve: "CURVE_SECP256K1" as const,
      pathFormat: "PATH_FORMAT_BIP32" as const,
      path: networks.bitcoin.path,
      addressFormat: networks.bitcoin.addressFormat,
    },
    {
      curve: "CURVE_ED25519" as const,
      pathFormat: "PATH_FORMAT_BIP32" as const,
      path: SOLANA_PATH,
      addressFormat: "ADDRESS_FORMAT_SOLANA" as const,
    },
  ];

  // In this demo all three keys are generated here and saved to .bunker/ so
  // one person can run the whole flow. In production each approver creates
  // and keeps their own credential, and the backup is stored offline.
  const keys = APPROVERS.map((name) =>
    options.dryRun
      ? { publicKey: `<${name} P-256 public key>`, privateKey: "" }
      : generateP256KeyPair(),
  );

  const body = {
    subOrganizationName: `bunker-${new Date().toISOString().slice(0, 10)}-${Math.random().toString(36).slice(2, 8)}`,
    rootUsers: APPROVERS.map((name, i) => ({
      userName: name,
      apiKeys: [
        {
          apiKeyName: `${name}-key`,
          publicKey: keys[i]!.publicKey,
          curveType: "API_KEY_CURVE_P256" as const,
        },
      ],
      authenticators: [],
      oauthProviders: [],
    })),
    rootQuorumThreshold: THRESHOLD,
    wallet: { walletName: "bunker", accounts },
    // No email, SMS or OTP login paths into the bunker, and no email recovery.
    disableEmailRecovery: true,
    disableEmailAuth: true,
    disableSmsAuth: true,
    disableOtpEmailAuth: true,
  };

  if (options.dryRun) {
    printBody("createSubOrganization (sent by your parent organization)", body);
    printBody(
      "createPolicies (proposed by approver 1, approved by approver 2)",
      { policies: bunkerPolicies("00000000-0000-0000-0000-000000000000") },
    );
    return;
  }

  // Save the keys before creating anything, so a failure after the
  // sub-organization exists never leaves it without credentials.
  const keyFiles = APPROVERS.map((name, i) =>
    saveApproverKey(`${name}.key.json`, keys[i]!),
  );

  heading("Creating the bunker sub-organization");
  const parent = parentClient();
  let created;
  try {
    created = await parent.client.createSubOrganization({
      organizationId: parent.organizationId,
      ...body,
    });
  } catch (error) {
    // Turnkey refused the request, so nothing was created: the keys are
    // useless. For anything else (a timeout, a dropped connection) the
    // sub-organization may exist, so keep the keys.
    if (error instanceof TurnkeyRequestError && isDefinitiveRejection(error)) {
      for (const file of keyFiles) fs.rmSync(path.join(STATE_DIR, file));
    } else {
      console.error(
        `The request may or may not have reached Turnkey. The new keys are kept in ${STATE_DIR}; check your organization for a new bunker sub-organization before deleting them.`,
      );
    }
    throw error;
  }

  // Read the result from the activity rather than the fields the SDK copies
  // to the top level: those can be missing when the result's version differs.
  const result = resultOf<{
    subOrganizationId?: string;
    wallet?: { walletId?: string; addresses?: string[] };
    rootUserIds?: string[];
  }>(created.activity as Activity, "createSubOrganizationResultV9");
  const subOrganizationId = result.subOrganizationId;
  const walletId = result.wallet?.walletId;
  const [evm, btc, sol] = result.wallet?.addresses ?? [];
  const userIds = result.rootUserIds ?? [];
  if (
    !subOrganizationId ||
    !walletId ||
    !evm ||
    !btc ||
    !sol ||
    userIds.length !== APPROVERS.length ||
    !checkAccountAddresses({ evm, bitcoin: btc, solana: sol }, networks)
  ) {
    const file = path.join(STATE_DIR, "create-result.json");
    fs.writeFileSync(file, JSON.stringify(created, null, 2), { mode: 0o600 });
    throw new Error(
      `Unexpected createSubOrganization result, saved to ${file}. The approver keys are in ${STATE_DIR}.`,
    );
  }
  console.log(`Sub-organization: ${subOrganizationId}`);
  console.log(`Wallet:           ${walletId}`);

  const state: BunkerState = {
    version: 1,
    createdAt: new Date().toISOString(),
    subOrganizationId,
    walletId,
    approvers: APPROVERS.map((name, i) => ({
      name,
      userId: userIds[i]!,
      apiPublicKey: keys[i]!.publicKey,
      keyFile: keyFiles[i]!,
    })),
    networks: {
      evm: networks.evm.key,
      bitcoin: networks.bitcoin.key,
      solana: networks.solana.key,
    },
    accounts: {
      evm: { address: evm, path: accounts[0]!.path },
      bitcoin: { address: btc, path: accounts[1]!.path },
      solana: { address: sol, path: accounts[2]!.path },
    },
    policyIds: [],
    burned: {},
  };
  // Save before adding policies, so a failure below doesn't lose the bunker.
  // `status` and `test-lock` refuse to treat a bunker without its policies as
  // ready.
  saveState(state);

  heading("Adding DENY policies (needs two approvers)");
  const [approver1, approver2] = approverClients(state);
  const proposal = await approver1.createPolicies({
    organizationId: state.subOrganizationId,
    policies: bunkerPolicies(walletId),
  });
  console.log(
    `Approver 1 proposed activity ${proposal.activity.id} (${proposal.activity.status})`,
  );
  const completed = await approveProposal(proposal, {
    organizationId: state.subOrganizationId,
    approver: approver2,
  });
  state.policyIds = resultOf<{ policyIds: string[] }>(
    completed,
    "createPoliciesResult",
  ).policyIds;
  saveState(state);
  console.log(`Approver 2 approved. Policies: ${state.policyIds.join(", ")}`);

  heading("Bunker addresses");
  console.log(`EVM (${networks.evm.label}):  ${evm}`);
  console.log(`Bitcoin (${networks.bitcoin.label}):  ${btc}`);
  console.log(`Solana (${networks.solana.label}):  ${sol}`);
  console.log(
    `\nThe backup key is ${path.join(STATE_DIR, keyFiles[2]!)}. For real funds, move it offline.`,
  );
  console.log(
    "These addresses have never signed. Fund them with `pnpm fund` or from any wallet, and never sign with them.",
  );
  console.log("Next: `pnpm status`, then `pnpm test-lock`.");
});
