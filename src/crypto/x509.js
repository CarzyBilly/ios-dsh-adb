import { randomBytes, sign, constants, createPublicKey } from 'node:crypto';

// Hand-rolled DER encoder, only enough for a v3 self-signed RSA certificate.
// Node has no X.509 generation API, and the iOS build has no openssl binary.

function derLength(n) {
  if (n < 0x80) return Buffer.from([n]);
  const bytes = [];
  let v = n;
  while (v > 0) { bytes.unshift(v & 0xff); v >>= 8; }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

export function tlv(tag, payload) {
  return Buffer.concat([Buffer.from([tag]), derLength(payload.length), payload]);
}

const seq = (...parts) => tlv(0x30, Buffer.concat(parts));
const set = (...parts) => tlv(0x31, Buffer.concat(parts));
const int = (buf) => {
  let b = Buffer.from(buf);
  while (b.length > 1 && b[0] === 0x00) b = b.subarray(1);
  if (b[0] & 0x80) b = Buffer.concat([Buffer.from([0]), b]);
  return tlv(0x02, b);
};
const oid = (bytes) => tlv(0x06, Buffer.from(bytes));
const nul = () => Buffer.from([0x05, 0x00]);
const utf8 = (s) => tlv(0x0c, Buffer.from(s, 'utf8'));
const utcTime = (s) => tlv(0x17, Buffer.from(s, 'ascii'));
const bitString = (buf) => tlv(0x03, Buffer.concat([Buffer.from([0x00]), buf]));

const OID_SHA256_WITH_RSA = [0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0b];
const OID_CN = [0x55, 0x04, 0x03];

/**
 * Build a self-signed certificate for the given RSA key.
 * The pairing code explicitly accepts any peer certificate, so only structural
 * validity matters; the certificate's public key is what adbd remembers.
 */
export function createSelfSignedCertificate(privateKey, { commonName = 'adb', days = 3650 } = {}) {
  const spki = createPublicKey(privateKey).export({ type: 'spki', format: 'der' });
  const serial = randomBytes(16);
  serial[0] &= 0x7f;

  const name = seq(set(seq(oid(OID_CN), utf8(commonName))));
  const algorithm = seq(oid(OID_SHA256_WITH_RSA), nul());
  const validity = seq(utcTime('200101000000Z'), utcTime('491231235959Z'));

  const tbs = seq(
    tlv(0xa0, int(Buffer.from([2]))), // [0] version, v3
    int(serial),
    algorithm,
    name,
    validity,
    name,
    spki,
  );

  const signature = sign('sha256', tbs, { key: privateKey, padding: constants.RSA_PKCS1_PADDING });

  const cert = seq(tbs, algorithm, bitString(signature));
  return { der: cert, pem: toPem(cert) };
}

export function toPem(der) {
  const b64 = der.toString('base64');
  const lines = b64.match(/.{1,64}/g).join('\n');
  return `-----BEGIN CERTIFICATE-----\n${lines}\n-----END CERTIFICATE-----\n`;
}
