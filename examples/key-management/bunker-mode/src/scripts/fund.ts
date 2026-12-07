/**
 * Moves funds into the bunker from wallets in your parent organization.
 *
 * The source wallets sign and pay the fees. The bunker only receives, which
 * reveals nothing about its keys. You can also fund the bunker from any other
 * wallet; this script is a convenience.
 *
 *   pnpm fund
 *   pnpm fund --chains evm --dry-run
 *
 * Before sending, it re-checks that the bunker address has not been exposed.
 */
import { ethers } from "ethers";
import prompts from "prompts";
import {
  networksFromState,
  optionalEnv,
  useGasSponsorship,
} from "../core/config";
import { heading, parseAmount, parseArgs, printBody, run } from "../core/cli";
import { buildSweepCalls } from "../../chains/evm/src/evm";
import {
  buildPaymentPsbt,
  buildSweepPsbt,
  finalizeSigned,
  loadSpendInputs,
  mempool,
} from "../../chains/bitcoin/src/bitcoin";
import {
  buildTransfer,
  connection,
  parseSol,
} from "../../chains/solana/src/solana";
import type { Exposure } from "../core/exposure";
import {
  checkBitcoinAddress,
  checkEvmAddress,
  checkSolanaAddress,
  inspectBitcoin,
  inspectEvm,
  inspectSolana,
  isP2wpkh,
} from "../core/inspect";
import { loadState } from "../core/state";
import { parentClient, waitForTransaction } from "../core/turnkey";

// Smallest balance a new Solana system account can hold (rent exemption).
const SOLANA_RENT_EXEMPT_LAMPORTS = 890_880n;

run(async () => {
  const options = parseArgs();
  const state = loadState();
  const networks = networksFromState(state.networks);
  const sponsor = useGasSponsorship();
  const wants = (chain: "evm" | "bitcoin" | "solana") =>
    options.chains.includes(chain) && !state.burned[chain];

  for (const chain of options.chains) {
    if (state.burned[chain]) {
      console.log(
        `Skipping ${chain}: this bunker was exited. Create a new one.`,
      );
    }
  }

  // Read and validate every input before touching the network.
  const evmSource = optionalEnv("SOURCE_EVM_ADDRESS");
  const btcSource = optionalEnv("SOURCE_BTC_ADDRESS");
  const solSource = optionalEnv("SOURCE_SOLANA_ADDRESS");
  if (!evmSource && !btcSource && !solSource) {
    throw new Error(
      "Nothing to fund from. Set SOURCE_EVM_ADDRESS, SOURCE_BTC_ADDRESS and/or SOURCE_SOLANA_ADDRESS in .env.local.",
    );
  }

  const evm =
    wants("evm") && evmSource
      ? {
          from: checkEvmAddress("SOURCE_EVM_ADDRESS", evmSource),
          wei: parseAmount(
            "FUND_EVM_ETH",
            optionalEnv("FUND_EVM_ETH") ?? "0",
            ethers.parseEther,
          ),
          tokens: networks.evm.tokens.flatMap((token) => {
            const name = `FUND_EVM_${token.symbol}`;
            const value = optionalEnv(name);
            return value
              ? [
                  {
                    address: token.address,
                    balance: parseAmount(name, value, (v) =>
                      ethers.parseUnits(v, token.decimals),
                    ),
                  },
                ]
              : [];
          }),
        }
      : undefined;

  const btcAmount = optionalEnv("FUND_BTC_SATS");
  if (
    wants("bitcoin") &&
    btcSource &&
    btcAmount &&
    btcAmount !== "all" &&
    !/^\d+$/.test(btcAmount)
  ) {
    throw new Error(
      `FUND_BTC_SATS must be a whole number of sats or "all" (got "${btcAmount}").`,
    );
  }
  if (wants("bitcoin") && btcSource && !btcAmount) {
    console.log(
      "Bitcoin: set FUND_BTC_SATS to an amount, or to `all` to sweep the source.",
    );
  }
  const btc =
    wants("bitcoin") && btcSource && btcAmount
      ? {
          from: checkBitcoinAddress(
            "SOURCE_BTC_ADDRESS",
            btcSource,
            networks.bitcoin.network,
          ),
          amount: btcAmount,
          change: checkBitcoinAddress(
            "BTC_CHANGE_ADDRESS",
            optionalEnv("BTC_CHANGE_ADDRESS") ?? btcSource,
            networks.bitcoin.network,
          ),
        }
      : undefined;
  if (btc && !isP2wpkh(btc.from, networks.bitcoin.network)) {
    throw new Error(
      "SOURCE_BTC_ADDRESS must be a P2WPKH address for this script.",
    );
  }

  const solAmount = optionalEnv("FUND_SOL");
  const sol =
    wants("solana") && solSource && solAmount
      ? {
          from: checkSolanaAddress("SOURCE_SOLANA_ADDRESS", solSource),
          lamports: parseAmount("FUND_SOL", solAmount, parseSol),
        }
      : undefined;

  const parent = options.dryRun ? undefined : parentClient();
  const organizationId = parent?.organizationId ?? "<parent organization>";

  // ---- EVM -----------------------------------------------------------------
  if (evm) {
    const to = state.accounts.evm.address;
    heading(`EVM: ${evm.from} -> bunker ${to}`);
    refuseIfExposed("EVM", (await inspectEvm(networks, to)).exposure);
    const calls = buildSweepCalls({
      destination: to,
      wei: evm.wei,
      tokens: evm.tokens,
    });
    if (calls.length === 0) {
      console.log("Nothing to send: set FUND_EVM_ETH and/or FUND_EVM_USDC.");
    } else {
      const body = {
        organizationId,
        from: evm.from,
        caip2: networks.evm.caip2,
        sponsor,
        calls,
      };
      if (options.dryRun) {
        printBody("ethSendTransaction (signed by the source wallet)", body);
      } else if (
        await confirm(
          `Send ${calls.length} transfer(s) to the bunker on ${networks.evm.label}?`,
        )
      ) {
        const { sendTransactionStatusId } =
          await parent!.client.ethSendTransaction(body);
        const status = await waitForTransaction(
          parent!.client,
          organizationId,
          sendTransactionStatusId,
        );
        console.log(
          `${status.txStatus}: ${networks.evm.explorer}/tx/${status.eth?.txHash ?? ""}`,
        );
      }
    }
  }

  // ---- Bitcoin -------------------------------------------------------------
  if (btc) {
    const to = state.accounts.bitcoin.address;
    heading(`Bitcoin: ${btc.from} -> bunker ${to}`);
    refuseIfExposed("Bitcoin", (await inspectBitcoin(networks, to)).exposure);

    const utxos = await loadSpendInputs(networks.bitcoin, btc.from);
    if (utxos.length === 0) throw new Error(`No UTXOs at ${btc.from}.`);
    const feeRate = await mempool.fastestFeeRate(networks.bitcoin);
    // "all" sweeps the source, so no change is left at an address whose key
    // this spend publishes.
    const { psbt, fee } =
      btc.amount === "all"
        ? buildSweepPsbt({
            utxos,
            from: btc.from,
            to,
            feeRate,
            network: networks.bitcoin.network,
          })
        : buildPaymentPsbt({
            utxos,
            from: btc.from,
            to,
            amountSats: Number(btc.amount),
            changeAddress: btc.change,
            feeRate,
            network: networks.bitcoin.network,
          });
    const body = {
      organizationId,
      signWith: btc.from,
      unsignedTransaction: psbt.toHex(),
      type: "TRANSACTION_TYPE_BITCOIN" as const,
    };
    if (options.dryRun) {
      printBody(`signTransaction (fee ${fee} sats at ${feeRate} sat/vB)`, body);
    } else if (
      await confirm(
        `Spend ${utxos.length} UTXO(s) from ${btc.from} (fee ${fee} sats)?`,
      )
    ) {
      const { signedTransaction } = await parent!.client.signTransaction(body);
      const raw = finalizeSigned(signedTransaction, networks.bitcoin.network);
      const txid = await mempool.broadcast(networks.bitcoin, raw);
      console.log(`Broadcast: ${networks.bitcoin.explorer}/tx/${txid}`);
    }
  }

  // ---- Solana --------------------------------------------------------------
  if (sol && sol.lamports > 0n) {
    const to = state.accounts.solana.address;
    heading(`Solana: ${sol.from} -> bunker ${to}`);
    const bunker = await inspectSolana(networks, to);
    if (bunker.lamports + sol.lamports < SOLANA_RENT_EXEMPT_LAMPORTS) {
      throw new Error(
        "A new Solana account needs at least 0.00089088 SOL; raise FUND_SOL.",
      );
    }
    const { blockhash } = await connection(
      networks.solana,
    ).getLatestBlockhash();
    const body = {
      organizationId,
      unsignedTransaction: buildTransfer({
        from: sol.from,
        to,
        lamports: sol.lamports,
        recentBlockhash: blockhash,
      }),
      signWiths: [sol.from],
      caip2: networks.solana.caip2,
      sponsor,
    };
    if (options.dryRun) {
      printBody("solSendTransaction (signed by the source wallet)", body);
    } else if (await confirm(`Send ${solAmount} SOL to the bunker?`)) {
      const { sendTransactionStatusId } =
        await parent!.client.solSendTransaction(body);
      const status = await waitForTransaction(
        parent!.client,
        organizationId,
        sendTransactionStatusId,
      );
      console.log(`${status.txStatus}: ${status.solana?.signature ?? ""}`);
    }
  }
});

function refuseIfExposed(chain: string, exposure: Exposure): void {
  if (exposure.exposed) {
    throw new Error(
      `${chain} bunker address is already exposed (${exposure.reasons.join("; ")}). Create a new bunker instead of funding this one.`,
    );
  }
}

async function confirm(message: string): Promise<boolean> {
  const { ok } = await prompts({
    type: "confirm",
    name: "ok",
    message,
    initial: false,
  });
  return Boolean(ok);
}
