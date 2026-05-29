// Decrypt legacy TXC wallet backup files (`backup_*.txt`).
//
// Format (reverse-engineered from the old web wallet):
//   outer = AES-256-CBC( comma-separated list of "encryptedWif|type", key, ivOuter )
//   inner = AES-256-CBC( wif, key, ivInner )      (each entry inside the list)
//
//   key    = sha256( sha256(password).hex )      // 32 raw bytes
//   ivOut  = first 16 ASCII chars of sha256("private-key-store").hex
//   ivIn   = first 16 ASCII chars of sha256("private-key").hex
//
// Both ciphertexts are base64. PKCS7 padded. Browser-only (uses SubtleCrypto).
import { sha256 } from "@noble/hashes/sha256";

const enc = new TextEncoder();
const dec = new TextDecoder();

function toHex(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += bytes[i].toString(16).padStart(2, "0");
  return s;
}

function b64decode(s: string): Uint8Array {
  // Tolerate whitespace / line breaks that text-file backups may contain.
  const clean = s.replace(/\s+/g, "");
  const bin = atob(clean);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/**
 * Legacy ciphertexts are stored in one of two forms:
 *   - Outer file: base64( hex(cipherBytes) )
 *   - Inner WIF:  hex(cipherBytes)
 * Detect which and return raw bytes.
 */
function decodeCipher(s: string): Uint8Array {
  const clean = s.trim();
  if (/^[0-9a-fA-F]+$/.test(clean) && clean.length % 2 === 0) {
    return hexToBytes(clean);
  }
  const b64 = b64decode(clean);
  const asText = new TextDecoder().decode(b64);
  if (/^[0-9a-fA-F]+$/.test(asText) && asText.length % 2 === 0) {
    return hexToBytes(asText);
  }
  return b64;
}

function deriveKeyBytes(password: string): Uint8Array {
  const first = toHex(sha256(enc.encode(password)));   // 64 hex chars
  return sha256(enc.encode(first));                     // 32 bytes
}

function ivFromTag(tag: string): Uint8Array {
  const hex = toHex(sha256(enc.encode(tag)));
  return enc.encode(hex.slice(0, 16)); // first 16 ASCII hex chars => 16 bytes
}

async function aesCbcDecrypt(
  ciphertext: Uint8Array,
  keyBytes: Uint8Array,
  iv: Uint8Array,
): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    keyBytes as BufferSource,
    { name: "AES-CBC", length: 256 },
    false,
    ["decrypt"],
  );
  const pt = await crypto.subtle.decrypt(
    { name: "AES-CBC", iv: iv as BufferSource },
    key,
    ciphertext as BufferSource,
  );
  return new Uint8Array(pt);
}

export interface LegacyBackupEntry {
  wif: string;
  type: string; // "0" = P2PKH, "1" = P2SH (legacy)
}

export async function decryptLegacyBackup(
  backupText: string,
  password: string,
): Promise<LegacyBackupEntry[]> {
  const key = deriveKeyBytes(password);
  const ivOuter = ivFromTag("private-key-store");
  const ivInner = ivFromTag("private-key");

  let outerPlain: string;
  try {
    const outerBytes = await aesCbcDecrypt(decodeCipher(backupText), key, ivOuter);
    outerPlain = dec.decode(outerBytes);
  } catch {
    throw new Error("Wrong password, or this isn't a TXC backup file.");
  }

  const entries: LegacyBackupEntry[] = [];
  for (const raw of outerPlain.split(",")) {
    const piece = raw.trim();
    if (!piece) continue;
    const [encWif, type = "0"] = piece.split("|");
    if (!encWif) continue;
    try {
      const wifBytes = await aesCbcDecrypt(decodeCipher(encWif), key, ivInner);
      const wif = dec.decode(wifBytes).trim();
      if (wif) entries.push({ wif, type: type.trim() });
    } catch {
      // Skip individual entries that fail; report what we recovered.
    }
  }

  if (entries.length === 0) {
    throw new Error("Backup decrypted but contained no recoverable keys.");
  }
  return entries;
}
