import { createCipheriv, createDecipheriv, hkdfSync } from 'node:crypto';

// The pairing payload cipher: AES-128-GCM with a key derived by HKDF-SHA256 and
// a 12-byte nonce that is a little-endian 64-bit counter. Mirrors
// adb/pairing_auth/aes_128_gcm.cpp.

const HKDF_INFO = 'adb pairing_auth aes-128-gcm key';

export class PairingCipher {
  constructor(keyMaterial) {
    if (!keyMaterial || keyMaterial.length === 0) throw new Error('empty key material');
    // HKDF(salt = empty, info = "adb pairing_auth aes-128-gcm key") -> 16 bytes
    this.key = Buffer.from(hkdfSync('sha256', keyMaterial, Buffer.alloc(0), HKDF_INFO, 16));
    this.encSeq = 0n;
    this.decSeq = 0n;
  }

  static nonce(seq) {
    const n = Buffer.alloc(12);
    let v = seq;
    for (let i = 0; i < 8; i++) { n[i] = Number(v & 0xffn); v >>= 8n; }
    return n;
  }

  encrypt(plaintext) {
    const iv = PairingCipher.nonce(this.encSeq);
    const c = createCipheriv('aes-128-gcm', this.key, iv);
    const out = Buffer.concat([c.update(plaintext), c.final(), c.getAuthTag()]);
    this.encSeq += 1n;
    return out;
  }

  decrypt(ciphertext) {
    if (ciphertext.length < 16) throw new Error('ciphertext too short');
    const iv = PairingCipher.nonce(this.decSeq);
    const tag = ciphertext.subarray(ciphertext.length - 16);
    const body = ciphertext.subarray(0, ciphertext.length - 16);
    const d = createDecipheriv('aes-128-gcm', this.key, iv);
    d.setAuthTag(tag);
    const out = Buffer.concat([d.update(body), d.final()]);
    this.decSeq += 1n;
    return out;
  }

  // adb's SafeEncryptedSize / SafeDecryptedSize
  static encryptedSize(n) { return n + 16; }
  static decryptedSize(n) { return n; }
}
