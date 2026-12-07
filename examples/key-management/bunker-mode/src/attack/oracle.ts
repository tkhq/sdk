import * as ecc from "tiny-secp256k1";
import { Keypair, PublicKey } from "@solana/web3.js";

/**
 * A stand-in for a cryptographically relevant quantum computer, or for a
 * classical break of elliptic-curve discrete logs: give it a public key and it
 * returns the private key.
 *
 * Nobody can build this today, so the simulation cheats in the only way that
 * doesn't matter. Every key in a scenario is registered with the oracle up
 * front, which means the oracle can "break" any key it is shown. The only
 * thing that decides whether an attack succeeds is the thing bunker mode
 * controls: whether the attacker can obtain the public key at all.
 */
export class KeyRecoveryOracle {
  private readonly secp256k1 = new Map<string, Uint8Array>();
  private readonly ed25519 = new Map<string, Uint8Array>();
  queries = 0;

  /** Registers a secp256k1 private key under its x-coordinate. */
  registerSecp256k1(privateKey: Uint8Array): void {
    const publicKey = ecc.pointFromScalar(privateKey, true);
    if (!publicKey) throw new Error("invalid secp256k1 private key");
    this.secp256k1.set(
      Buffer.from(publicKey.subarray(1)).toString("hex"),
      privateKey,
    );
  }

  registerEd25519(keypair: Keypair): void {
    this.ed25519.set(keypair.publicKey.toBase58(), keypair.secretKey);
  }

  /**
   * Accepts a 33-byte compressed key, a 65-byte uncompressed key or a 32-byte
   * x-only key, and returns a private key whose public key has that
   * x-coordinate and, for full keys, the same y parity.
   */
  recoverSecp256k1(publicKey: Uint8Array): Uint8Array | undefined {
    this.queries++;
    let x: Uint8Array;
    if (publicKey.length === 32) x = publicKey;
    else if (publicKey.length === 33) x = publicKey.subarray(1);
    else if (publicKey.length === 65) x = publicKey.subarray(1, 33);
    else return undefined;

    const privateKey = this.secp256k1.get(Buffer.from(x).toString("hex"));
    if (!privateKey || publicKey.length === 32) return privateKey;

    // Same x-coordinate, possibly the opposite y: negate to match parity.
    const compressed = ecc.pointCompress(publicKey, true);
    const candidate = ecc.pointFromScalar(privateKey, true)!;
    return candidate[0] === compressed[0]
      ? privateKey
      : (ecc.privateNegate(privateKey) as Uint8Array);
  }

  recoverEd25519(publicKey: Uint8Array): Keypair | undefined {
    this.queries++;
    const secret = this.ed25519.get(new PublicKey(publicKey).toBase58());
    return secret ? Keypair.fromSecretKey(secret) : undefined;
  }
}
