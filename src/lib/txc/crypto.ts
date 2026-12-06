// AES-GCM vault encryption with PBKDF2-derived key. Browser-only.
const enc = new TextEncoder();
const dec = new TextDecoder();

// Version 1 vaults carry no parameters and always mean 250,000 rounds.
const V1_ITERATIONS = 250_000;
// Version 2 vaults say how they were stretched, so the strength can be raised
// later without stranding older vaults or backup files. Reading v2 ships
// before writing it: a vault must never be saved in a form that the previous
// release of this app cannot open.
const V2_ITERATIONS = 600_000;
// Which version new saves are written in. Stays 1 until a release that can
// READ version 2 is live on the published site; only then change it to 2.
export const VAULT_WRITE_VERSION: 1 | 2 = 1;
const MIN_ITERATIONS = 100_000;
const MAX_ITERATIONS = 10_000_000;

function b64encode(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}
function b64decode(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function deriveKey(passphrase: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const baseKey = await crypto.subtle.importKey(
    "raw",
    enc.encode(passphrase),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: salt as BufferSource, iterations, hash: "SHA-256" },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export interface EncryptedBlobV1 {
  v: 1;
  salt: string;
  iv: string;
  ct: string;
}
export interface EncryptedBlobV2 {
  v: 2;
  kdf: "PBKDF2-SHA256";
  iter: number;
  salt: string;
  iv: string;
  ct: string;
}
export type EncryptedBlob = EncryptedBlobV1 | EncryptedBlobV2;

/** True for anything shaped like a vault this app can open. */
export function isEncryptedBlob(value: unknown): value is EncryptedBlob {
  if (!value || typeof value !== "object") return false;
  const b = value as Record<string, unknown>;
  if (typeof b["salt"] !== "string" || typeof b["iv"] !== "string" || typeof b["ct"] !== "string") return false;
  if (b["v"] === 1) return true;
  return (
    b["v"] === 2 &&
    b["kdf"] === "PBKDF2-SHA256" &&
    typeof b["iter"] === "number" &&
    Number.isInteger(b["iter"]) &&
    b["iter"] >= MIN_ITERATIONS &&
    b["iter"] <= MAX_ITERATIONS
  );
}

function iterationsOf(blob: EncryptedBlob): number {
  if (!isEncryptedBlob(blob)) throw new Error("Unrecognised wallet file");
  return blob.v === 2 ? blob.iter : V1_ITERATIONS;
}

export async function encryptJson(
  data: unknown,
  passphrase: string,
  version: 1 | 2 = VAULT_WRITE_VERSION,
): Promise<EncryptedBlob> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const iterations = version === 2 ? V2_ITERATIONS : V1_ITERATIONS;
  const key = await deriveKey(passphrase, salt, iterations);
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: iv as BufferSource },
    key,
    enc.encode(JSON.stringify(data)),
  );
  const body = { salt: b64encode(salt), iv: b64encode(iv), ct: b64encode(ct) };
  return version === 2
    ? { v: 2, kdf: "PBKDF2-SHA256", iter: iterations, ...body }
    : { v: 1, ...body };
}

export async function decryptJson<T>(blob: EncryptedBlob, passphrase: string): Promise<T> {
  const key = await deriveKey(passphrase, b64decode(blob.salt), iterationsOf(blob));
  const pt = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: b64decode(blob.iv) as BufferSource },
    key,
    b64decode(blob.ct) as BufferSource,
  );
  return JSON.parse(dec.decode(pt)) as T;
}
