import {
  randomBytes,
  scryptSync,
  createCipheriv,
  createDecipheriv,
} from "node:crypto";

// AES-256-GCM authenticated encryption with scrypt key derivation.
//
// GCM verifies an authentication tag on every decrypt, so a wrong password or a
// single altered byte makes decryption throw rather than silently return
// corrupt data. That is the core guarantee against silent data loss.
//
// Envelope layout (raw bytes, then base64-encoded for storage):
//   key-based:      [0x01][iv:12][tag:16][ciphertext]
//   password-based: [0x02][salt:16][iv:12][tag:16][ciphertext]
//   with its cost:  [0x03][log2(N):1][salt:16][iv:12][tag:16][ciphertext]
// The salt and IV are not secret and are stored next to the ciphertext; the
// password is the only secret. The leading byte identifies the layout so the
// scheme can evolve later without breaking data already on disk.

const KEY_FORMAT = 0x01;
const PASSWORD_FORMAT = 0x02; // up to v2.1.0, always with OLD_COST_LOG2
const PASSWORD_COST_FORMAT = 0x03;

const SALT_BYTES = 16;
const IV_BYTES = 12; // GCM standard nonce length
const TAG_BYTES = 16;
const KEY_BYTES = 32; // AES-256

// scrypt cost: higher N means slower derivation, which throttles brute-force
// guessing of the master password. 2^17 takes about half a second and 128 MB.
const OLD_COST_LOG2 = 15;
const COST_LOG2 = 17;
// A file says how much work it needs, so a harmful one could ask for all the memory.
const MAX_COST_LOG2 = 20;
const SCRYPT_R = 8;

// A fixed known value encrypted by createVerifier; being able to decrypt it back
// proves the password is correct without unlocking any real data.
const VERIFIER_PLAINTEXT = "one-finance::master-password::v1";

export function generateSalt(): Buffer {
  return randomBytes(SALT_BYTES);
}

export function deriveKey(password: string, salt: Buffer, costLog2 = OLD_COST_LOG2): Buffer {
  if (typeof password !== "string") {
    throw new TypeError("password must be a string");
  }
  if (!Buffer.isBuffer(salt) || salt.length !== SALT_BYTES) {
    throw new Error(`salt must be a ${SALT_BYTES}-byte Buffer`);
  }
  if (costLog2 < OLD_COST_LOG2 || costLog2 > MAX_COST_LOG2) {
    throw new Error("Unsupported key derivation cost");
  }
  const N = 2 ** costLog2;
  // Node refuses scrypt above maxmem, and it needs a little more than 128 * N * r.
  return scryptSync(password, salt, KEY_BYTES, { N, r: SCRYPT_R, p: 1, maxmem: 256 * N * SCRYPT_R });
}

function assertKey(key: Buffer): void {
  if (!Buffer.isBuffer(key) || key.length !== KEY_BYTES) {
    throw new Error(`key must be a ${KEY_BYTES}-byte Buffer`);
  }
}

// A fresh random IV is generated here on every call. Reusing an IV with the same
// key would break GCM, so callers never get to supply one.
function aesGcmEncrypt(
  plaintext: string,
  key: Buffer
): { iv: Buffer; tag: Buffer; ciphertext: Buffer } {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return { iv, tag: cipher.getAuthTag(), ciphertext };
}

function aesGcmDecrypt(iv: Buffer, tag: Buffer, ciphertext: Buffer, key: Buffer): string {
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  // final() throws if the tag does not verify (wrong key or tampered bytes).
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}

export function encryptWithKey(plaintext: string, key: Buffer): string {
  assertKey(key);
  const { iv, tag, ciphertext } = aesGcmEncrypt(plaintext, key);
  return Buffer.concat([Buffer.from([KEY_FORMAT]), iv, tag, ciphertext]).toString("base64");
}

export function decryptWithKey(envelope: string, key: Buffer): string {
  assertKey(key);
  const buf = Buffer.from(envelope, "base64");
  if (buf.length < 1 + IV_BYTES + TAG_BYTES || buf[0] !== KEY_FORMAT) {
    throw new Error("Invalid or unsupported encryption envelope");
  }
  let offset = 1;
  const iv = buf.subarray(offset, offset + IV_BYTES);
  offset += IV_BYTES;
  const tag = buf.subarray(offset, offset + TAG_BYTES);
  offset += TAG_BYTES;
  const ciphertext = buf.subarray(offset);
  return aesGcmDecrypt(iv, tag, ciphertext, key);
}

function encryptWithPassword(plaintext: string, password: string, header: number[], costLog2: number): string {
  const salt = generateSalt();
  const { iv, tag, ciphertext } = aesGcmEncrypt(plaintext, deriveKey(password, salt, costLog2));
  return Buffer.concat([Buffer.from(header), salt, iv, tag, ciphertext]).toString("base64");
}

export function encryptString(plaintext: string, password: string): string {
  return encryptWithPassword(plaintext, password, [PASSWORD_COST_FORMAT, COST_LOG2], COST_LOG2);
}

export function decryptString(envelope: string, password: string): string {
  const buf = Buffer.from(envelope, "base64");
  const hasCost = buf[0] === PASSWORD_COST_FORMAT;
  let offset = hasCost ? 2 : 1;
  if (buf.length < offset + SALT_BYTES + IV_BYTES + TAG_BYTES || (!hasCost && buf[0] !== PASSWORD_FORMAT)) {
    throw new Error("Invalid or unsupported encryption envelope");
  }
  const costLog2 = hasCost ? buf[1] : OLD_COST_LOG2;
  const salt = buf.subarray(offset, offset + SALT_BYTES);
  offset += SALT_BYTES;
  const iv = buf.subarray(offset, offset + IV_BYTES);
  offset += IV_BYTES;
  const tag = buf.subarray(offset, offset + TAG_BYTES);
  offset += TAG_BYTES;
  const ciphertext = buf.subarray(offset);
  return aesGcmDecrypt(iv, tag, ciphertext, deriveKey(password, salt, costLog2));
}

// Keeps the old format and cost. The verifier sits next to the database, which can be
// used to guess the password just as well, so a higher cost would only slow down
// unlocking and stop v2.1.0 from opening the folder.
export function createVerifier(password: string): string {
  return encryptWithPassword(VERIFIER_PLAINTEXT, password, [PASSWORD_FORMAT], OLD_COST_LOG2);
}

export function verifyPassword(verifier: string, password: string): boolean {
  try {
    return decryptString(verifier, password) === VERIFIER_PLAINTEXT;
  } catch {
    return false;
  }
}
