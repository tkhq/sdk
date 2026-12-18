/**
 * Minimal HTTP client for a TRON full node.
 *
 * We talk to the node's HTTP API directly rather than through TronWeb because
 * TronWeb has no notion of `Transaction.pq_auth_sig` and drops the field when it
 * serializes a transaction. The node's JSON endpoints accept the field as-is, so
 * plain HTTP is the shortest honest path to a TIP-899 transaction.
 */
import type { PQAuthSigJson } from './types';
import { SCHEME_CHAIN_PARAMETER } from './types';
import type { PQScheme } from './types';

export const NILE_ENDPOINT = 'https://nile.trongrid.io';

export interface UnsignedTransaction {
  txID: string;
  raw_data: Record<string, unknown>;
  raw_data_hex: string;
  visible?: boolean;
}

/** A transaction carrying any mix of ECDSA and PQ signatures. */
export type SignedTransaction = UnsignedTransaction & {
  signature?: string[];
  pq_auth_sig?: PQAuthSigJson[];
};

export interface BroadcastResult {
  result?: boolean;
  code?: string;
  txid?: string;
  /** The node hex-encodes this. `message` below is the decoded text. */
  message?: string;
}

export class TronNode {
  constructor(private readonly endpoint: string = NILE_ENDPOINT) {}

  private async post<T>(route: string, body: unknown = {}): Promise<T> {
    const response = await fetch(`${this.endpoint}${route}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      throw new Error(`${route} failed: HTTP ${response.status}`);
    }
    return (await response.json()) as T;
  }

  async codeVersion(): Promise<string | undefined> {
    const info = await this.post<{
      configNodeInfo?: { codeVersion?: string };
    }>('/wallet/getnodeinfo');
    return info.configNodeInfo?.codeVersion;
  }

  /**
   * Read a scheme's activation state.
   *
   * TIP-899 gates each scheme behind its own on-chain proposal
   * (`ALLOW_FN_DSA_512` = 1000, `ALLOW_ML_DSA_44` = 1001) and both are disabled
   * by default. A node that has the code but not the proposal will reject PQ
   * signatures, so check this before signing anything.
   */
  async isSchemeActivated(scheme: PQScheme): Promise<boolean> {
    const key = SCHEME_CHAIN_PARAMETER[scheme];
    const params = await this.post<{
      chainParameter?: { key: string; value?: number }[];
    }>('/wallet/getchainparameters');
    const entry = params.chainParameter?.find((p) => p.key === key);
    // An absent key means the proposal has never been activated on this chain.
    return entry?.value === 1;
  }

  async getAccount(addressHex: string): Promise<Record<string, unknown>> {
    return this.post('/wallet/getaccount', { address: addressHex });
  }

  async createTrxTransfer(input: {
    ownerAddressHex: string;
    toAddressHex: string;
    amountSun: number;
    /** Which `Permission` authorizes this transaction. Omit for owner. */
    permissionId?: number;
  }): Promise<UnsignedTransaction> {
    const result = await this.post<UnsignedTransaction & { Error?: string }>(
      '/wallet/createtransaction',
      {
        owner_address: input.ownerAddressHex,
        to_address: input.toAddressHex,
        amount: input.amountSun,
        ...(input.permissionId === undefined ? {} : { permission_id: input.permissionId }),
      },
    );
    if (!result.raw_data_hex) {
      throw new Error(`could not build transfer: ${result.Error ?? 'unknown'}`);
    }
    return result;
  }

  /** Build an `AccountPermissionUpdate` transaction. */
  async createAccountPermissionUpdate(body: Record<string, unknown>): Promise<UnsignedTransaction> {
    const result = await this.post<UnsignedTransaction & { Error?: string }>(
      '/wallet/accountpermissionupdate',
      body,
    );
    if (!result.raw_data_hex) {
      throw new Error(`could not build permission update: ${result.Error ?? 'unknown'}`);
    }
    return result;
  }

  async broadcast(transaction: SignedTransaction): Promise<BroadcastResult> {
    const result = await this.post<BroadcastResult>('/wallet/broadcasttransaction', transaction);
    const message = decodeNodeMessage(result.message);
    return message === undefined ? result : { ...result, message };
  }
}

/**
 * The node hex-encodes the `message` field of an error response. Decoding it is
 * the difference between "SIGERROR" and "pq_auth_sig size is out of bounds".
 */
export function decodeNodeMessage(message?: string): string | undefined {
  if (!message) return message;
  if (!/^[0-9a-fA-F]+$/.test(message) || message.length % 2 !== 0) {
    return message;
  }
  return Buffer.from(message, 'hex').toString('utf8');
}
