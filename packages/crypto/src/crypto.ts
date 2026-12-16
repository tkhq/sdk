export interface KeyPair {
  privateKey: string;
  publicKey: string;
}

export interface P256KeyPair extends KeyPair {
  publicKeyUncompressed: string;
}
