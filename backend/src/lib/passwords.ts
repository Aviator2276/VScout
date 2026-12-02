// Password hashing with scrypt (memory-hard KDF from node:crypto) and generated passphrases
// (three words + two digits, about 40 bits, REQUIREMENTS §3.1).
import { randomBytes, randomInt, scrypt, timingSafeEqual } from "node:crypto"
import { WORDS } from "./wordlist.js"

// OWASP's scrypt setting for N=2^15: r=8, p=3 (older hashes with p=1 still verify and are
// upgraded on the next successful login, see needsRehash)
const N = 1 << 15
const r = 8
const p = 3
const KEYLEN = 32
const MAXMEM = 64 * 1024 * 1024

function derive(password: string, salt: Buffer, n: number, rr: number, pp: number) {
  return new Promise<Buffer>((resolve, reject) =>
    scrypt(password.normalize("NFKC"), salt, KEYLEN, { N: n, r: rr, p: pp, maxmem: MAXMEM }, (err, key) =>
      err ? reject(err) : resolve(key)
    )
  )
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16)
  const key = await derive(password, salt, N, r, p)
  return `scrypt$${N}$${r}$${p}$${salt.toString("base64url")}$${key.toString("base64url")}`
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$")
  if (parts.length !== 6 || parts[0] !== "scrypt") return false
  const [, n, rr, pp, salt, hash] = parts as [string, string, string, string, string, string]
  const expected = Buffer.from(hash, "base64url")
  const key = await derive(password, Buffer.from(salt, "base64url"), Number(n), Number(rr), Number(pp))
  return key.length === expected.length && timingSafeEqual(key, expected)
}

/** True when a stored hash uses weaker parameters than new hashes do. */
export function needsRehash(stored: string): boolean {
  const parts = stored.split("$")
  return parts[0] !== "scrypt" || Number(parts[1]) < N || Number(parts[2]) < r || Number(parts[3]) < p
}

/** A dummy verify so unknown usernames take as long as known ones. */
let dummyHash: Promise<string> | null = null
export async function burnPasswordCheck(password: string): Promise<void> {
  dummyHash ??= hashPassword("not-a-real-password")
  await verifyPassword(password, await dummyHash)
}

export function generatePassphrase(): string {
  const w = () => WORDS[randomInt(WORDS.length)]
  return `${w()} ${w()} ${w()} ${String(randomInt(100)).padStart(2, "0")}`
}
