import { createCipheriv, createDecipheriv, randomBytes } from "crypto";

// Encryption at rest for clinical text produced by the AI features (transcripts, summaries,
// follow-ups). AES-256-GCM with CLINICAL_DATA_KEY (32 bytes, base64). Stored as
// "v1:<iv>:<tag>:<data>" (base64 parts); the version prefix allows a future key rotation.
// Without the key the features that store clinical text stay off — plain text is never written.

const VERSION = "v1";

function key(): Buffer | null {
  const raw = process.env.CLINICAL_DATA_KEY;
  if (!raw) return null;
  const buf = Buffer.from(raw, "base64");
  return buf.length === 32 ? buf : null;
}

export const clinicalCryptoReady = () => key() !== null;

export class ClinicalCryptoError extends Error {
  constructor(message = "A proteção de dados clínicos não está configurada.") {
    super(message);
    this.name = "ClinicalCryptoError";
  }
}

export function encryptText(plain: string): string {
  const k = key();
  if (!k) throw new ClinicalCryptoError();
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", k, iv);
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return [VERSION, iv.toString("base64"), cipher.getAuthTag().toString("base64"), data.toString("base64")].join(":");
}

export function decryptText(stored: string): string {
  const k = key();
  if (!k) throw new ClinicalCryptoError();
  const [version, iv, tag, data] = stored.split(":");
  if (version !== VERSION || !iv || !tag || data === undefined) throw new ClinicalCryptoError("Dado clínico em formato desconhecido.");
  const decipher = createDecipheriv("aes-256-gcm", k, Buffer.from(iv, "base64"));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(data, "base64")), decipher.final()]).toString("utf8");
}

export const encryptJson = (value: unknown) => encryptText(JSON.stringify(value));
export const decryptJson = <T>(stored: string): T => JSON.parse(decryptText(stored)) as T;
