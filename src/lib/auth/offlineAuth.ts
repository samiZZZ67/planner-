export const SESSION_TOKEN_KEY = 'np_session_token';
export const LAST_ACTIVITY_KEY = 'np_session_last_activity';
export const SESSION_LOCKED_KEY = 'np_session_locked';
export const SESSION_LOGOUT_SIGNAL_KEY = 'np_session_logout_signal';
export const OFFLINE_SESSION_ACTIVE_KEY = 'np_offline_session_active';
export const OFFLINE_VERIFIER_KEY = 'np_offline_auth_verifier';
export const OFFLINE_VERIFIER_META_KEY = 'offlineAuthVerifier';

/** 5 hours of inactivity before auto-locking (while preserving the saved session). */
export const SESSION_IDLE_LIMIT_MS = 5 * 60 * 60 * 1000;

const VERIFIER_VERSION = 1;
const WEBCRYPTO_PBKDF2_ITERATIONS = 100_000;
const FALLBACK_PBKDF2_ITERATIONS = 20_000;
const SALT_BYTES = 16;
const DERIVED_KEY_BYTES = 32;

export type VerifierAlgorithm = 'pbkdf2-sha256-webcrypto' | 'pbkdf2-sha256-js';

export interface OfflinePasswordVerifier {
  version: number;
  algorithm: VerifierAlgorithm;
  iterations: number;
  salt: string;
  hash: string;
  updatedAt: number;
}

export interface OfflinePasswordVerifyResult {
  ok: boolean;
  reason: 'matched' | 'mismatch' | 'not_configured';
}

function safeGetStorage(kind: 'local' | 'session'): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    const store = kind === 'local'
      ? (typeof localStorage !== 'undefined' ? localStorage : window.localStorage)
      : (typeof sessionStorage !== 'undefined' ? sessionStorage : window.sessionStorage);
    return store ?? null;
  } catch {
    return null;
  }
}

function safeGetItem(kind: 'local' | 'session', key: string): string | null {
  const store = safeGetStorage(kind);
  if (!store) return null;
  try {
    return store.getItem(key);
  } catch {
    return null;
  }
}

function safeSetItem(kind: 'local' | 'session', key: string, value: string): void {
  const store = safeGetStorage(kind);
  if (!store) return;
  try {
    store.setItem(key, value);
  } catch {
    // Ignore storage quota or WebView restrictions.
  }
}

function safeRemoveItem(kind: 'local' | 'session', key: string): void {
  const store = safeGetStorage(kind);
  if (!store) return;
  try {
    store.removeItem(key);
  } catch {
    // Ignore storage restrictions.
  }
}

/**
 * Retrieve the persistent session bearer token cleanly without destroying localStorage.
 * Mirrors across localStorage and sessionStorage so reloads, new tabs, PWA launches,
 * and offline->online background sync preserve authentication seamlessly.
 */
export function getStoredSessionToken(): string | null {
  if (typeof window === 'undefined') return null;
  const fromLocal = safeGetItem('local', SESSION_TOKEN_KEY);
  const fromSession = safeGetItem('session', SESSION_TOKEN_KEY);

  if (fromLocal) {
    if (fromSession !== fromLocal) {
      safeSetItem('session', SESSION_TOKEN_KEY, fromLocal);
    }
    return fromLocal;
  }

  if (fromSession) {
    safeSetItem('local', SESSION_TOKEN_KEY, fromSession);
    return fromSession;
  }

  return null;
}

/**
 * Save session token persistently in both localStorage and sessionStorage so it remains
 * available across tabs, restarts, offline mode, and even after the 5-hour idle lock.
 */
export function storeSessionToken(token: string): void {
  if (typeof window === 'undefined' || !token) return;
  safeSetItem('local', SESSION_TOKEN_KEY, token);
  safeSetItem('session', SESSION_TOKEN_KEY, token);
}

/** Clear session bearer tokens cleanly (used on explicit Sign Out or revoked 401 server tokens). */
export function clearStoredSessionToken(): void {
  if (typeof window === 'undefined') return;
  safeRemoveItem('session', SESSION_TOKEN_KEY);
  safeRemoveItem('local', SESSION_TOKEN_KEY);
}

export function isSessionLocked(): boolean {
  return safeGetItem('local', SESSION_LOCKED_KEY) === '1';
}

export function isOfflineSessionActive(): boolean {
  return safeGetItem('local', OFFLINE_SESSION_ACTIVE_KEY) === '1';
}

export function getLastActivityTimestamp(): number {
  const raw = safeGetItem('local', LAST_ACTIVITY_KEY);
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

export function recordSessionActivity(timestamp: number = Date.now()): number {
  safeSetItem('local', LAST_ACTIVITY_KEY, String(timestamp));
  return timestamp;
}

/**
 * Lock the workspace UI after 5 hours of inactivity or manual lock WITHOUT erasing
 * the saved session token or calling /api/logout. Cloud sync & session stay saved.
 */
export function markSessionLocked(): void {
  safeSetItem('local', SESSION_LOCKED_KEY, '1');
}

/** Mark workspace unlocked and reset the 5-hour idle timer. */
export function markSessionUnlocked(options?: { offline?: boolean; now?: number }): number {
  const ts = options?.now ?? Date.now();
  safeRemoveItem('local', SESSION_LOCKED_KEY);
  recordSessionActivity(ts);
  if (options?.offline) {
    safeSetItem('local', OFFLINE_SESSION_ACTIVE_KEY, '1');
  } else {
    safeRemoveItem('local', OFFLINE_SESSION_ACTIVE_KEY);
  }
  return ts;
}

/** Clear active session state on explicit Sign Out while leaving synced offline DB data intact. */
export function clearSavedSessionState(): void {
  clearStoredSessionToken();
  safeRemoveItem('local', LAST_ACTIVITY_KEY);
  safeRemoveItem('local', SESSION_LOCKED_KEY);
  safeRemoveItem('local', OFFLINE_SESSION_ACTIVE_KEY);
  safeSetItem('local', SESSION_LOGOUT_SIGNAL_KEY, String(Date.now()));
}

export function hasSessionIdleExpired(lastActivityMs: number, now: number = Date.now()): boolean {
  if (!lastActivityMs || !Number.isFinite(lastActivityMs)) return true;
  return now - lastActivityMs >= SESSION_IDLE_LIMIT_MS;
}

// ── Hex & Constant-Time Helpers ──────────────────────────────────────────────

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  const len = Math.floor(clean.length / 2);
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    bytes[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16) & 0xff;
  }
  return bytes;
}

function constantTimeHexEquals(aHex: string, bHex: string): boolean {
  if (aHex.length !== bHex.length || aHex.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < aHex.length; i += 1) {
    diff |= aHex.charCodeAt(i) ^ bHex.charCodeAt(i);
  }
  return diff === 0;
}

function generateRandomSalt(length: number = SALT_BYTES): Uint8Array {
  const buf = new Uint8Array(length);
  if (typeof globalThis.crypto?.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(buf);
    return buf;
  }
  for (let i = 0; i < length; i += 1) {
    buf[i] = Math.floor(Math.random() * 256);
  }
  return buf;
}

// ── Pure-TS SHA-256 + PBKDF2 Fallback (for insecure non-HTTPS LAN origins) ──

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function sha256Bytes(input: Uint8Array): Uint8Array {
  const len = input.length;
  const bitLenHi = Math.floor((len * 8) / 0x100000000);
  const bitLenLo = (len * 8) >>> 0;
  const paddedLen = Math.ceil((len + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(input);
  padded[len] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 8, bitLenHi, false);
  view.setUint32(paddedLen - 4, bitLenLo, false);

  const h = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
      const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i += 1) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (hh + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      hh = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h[0] = (h[0] + a) >>> 0;
    h[1] = (h[1] + b) >>> 0;
    h[2] = (h[2] + c) >>> 0;
    h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0;
    h[5] = (h[5] + f) >>> 0;
    h[6] = (h[6] + g) >>> 0;
    h[7] = (h[7] + hh) >>> 0;
  }

  const digest = new Uint8Array(32);
  const digestView = new DataView(digest.buffer);
  for (let i = 0; i < 8; i += 1) {
    digestView.setUint32(i * 4, h[i], false);
  }
  return digest;
}

function hmacSha256Bytes(keyBytes: Uint8Array, messageBytes: Uint8Array): Uint8Array {
  const keyBlock = new Uint8Array(64);
  if (keyBytes.length > 64) {
    keyBlock.set(sha256Bytes(keyBytes));
  } else {
    keyBlock.set(keyBytes);
  }

  const innerInput = new Uint8Array(64 + messageBytes.length);
  const outerInput = new Uint8Array(64 + 32);
  for (let i = 0; i < 64; i += 1) {
    innerInput[i] = keyBlock[i] ^ 0x36;
    outerInput[i] = keyBlock[i] ^ 0x5c;
  }
  innerInput.set(messageBytes, 64);
  outerInput.set(sha256Bytes(innerInput), 64);
  return sha256Bytes(outerInput);
}

export function pbkdf2Sha256Js(
  password: string,
  salt: Uint8Array,
  iterations: number,
  keyLen: number = DERIVED_KEY_BYTES
): Uint8Array {
  const pwdBytes = new TextEncoder().encode(password);
  const blocks = Math.ceil(keyLen / 32);
  const out = new Uint8Array(blocks * 32);
  const block1Input = new Uint8Array(salt.length + 4);
  block1Input.set(salt);

  for (let blockIdx = 1; blockIdx <= blocks; blockIdx += 1) {
    block1Input[salt.length] = (blockIdx >>> 24) & 0xff;
    block1Input[salt.length + 1] = (blockIdx >>> 16) & 0xff;
    block1Input[salt.length + 2] = (blockIdx >>> 8) & 0xff;
    block1Input[salt.length + 3] = blockIdx & 0xff;

    let u = hmacSha256Bytes(pwdBytes, block1Input);
    const t = new Uint8Array(u);
    for (let iter = 1; iter < iterations; iter += 1) {
      u = hmacSha256Bytes(pwdBytes, u);
      for (let b = 0; b < 32; b += 1) {
        t[b] ^= u[b];
      }
    }
    out.set(t, (blockIdx - 1) * 32);
  }

  return out.slice(0, keyLen);
}

async function pbkdf2Sha256WebCrypto(
  password: string,
  salt: Uint8Array,
  iterations: number,
  keyLen: number = DERIVED_KEY_BYTES
): Promise<Uint8Array> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('WebCrypto SubtleCrypto is unavailable');
  }
  const enc = new TextEncoder();
  const baseKey = await subtle.importKey(
    'raw',
    enc.encode(password),
    { name: 'PBKDF2' },
    false,
    ['deriveBits']
  );
  const saltCopy = new Uint8Array(salt);
  const bits = await subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: saltCopy,
      iterations,
      hash: 'SHA-256',
    },
    baseKey,
    keyLen * 8
  );
  return new Uint8Array(bits);
}

async function deriveVerifierHash(
  password: string,
  salt: Uint8Array,
  algorithm: VerifierAlgorithm,
  iterations: number
): Promise<string> {
  if (algorithm === 'pbkdf2-sha256-webcrypto') {
    const derived = await pbkdf2Sha256WebCrypto(password, salt, iterations);
    return bytesToHex(derived);
  }
  const derived = pbkdf2Sha256Js(password, salt, iterations);
  return bytesToHex(derived);
}

function isValidVerifier(candidate: unknown): candidate is OfflinePasswordVerifier {
  if (!candidate || typeof candidate !== 'object') return false;
  const v = candidate as Record<string, unknown>;
  return (
    v.version === VERIFIER_VERSION &&
    (v.algorithm === 'pbkdf2-sha256-webcrypto' || v.algorithm === 'pbkdf2-sha256-js') &&
    typeof v.iterations === 'number' &&
    v.iterations > 0 &&
    typeof v.salt === 'string' &&
    v.salt.length >= 16 &&
    typeof v.hash === 'string' &&
    v.hash.length === DERIVED_KEY_BYTES * 2 &&
    typeof v.updatedAt === 'number'
  );
}

async function readVerifierFromIndexedDb(): Promise<OfflinePasswordVerifier | null> {
  try {
    const { db } = await import('@/lib/db');
    const row = await db.meta.get(OFFLINE_VERIFIER_META_KEY);
    return isValidVerifier(row?.value) ? row!.value : null;
  } catch {
    return null;
  }
}

async function writeVerifierToIndexedDb(verifier: OfflinePasswordVerifier): Promise<void> {
  try {
    const { db } = await import('@/lib/db');
    await db.meta.put({ key: OFFLINE_VERIFIER_META_KEY, value: verifier });
  } catch {
    // IndexedDB may be unavailable in restricted contexts; localStorage copy still works.
  }
}

export function getLocalOfflinePasswordVerifier(): OfflinePasswordVerifier | null {
  const raw = safeGetItem('local', OFFLINE_VERIFIER_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return isValidVerifier(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function hasOfflinePasswordVerifierSync(): boolean {
  return getLocalOfflinePasswordVerifier() !== null;
}

export async function loadOfflinePasswordVerifier(): Promise<OfflinePasswordVerifier | null> {
  const fromLocal = getLocalOfflinePasswordVerifier();
  if (fromLocal) return fromLocal;
  const fromDb = await readVerifierFromIndexedDb();
  if (fromDb) {
    safeSetItem('local', OFFLINE_VERIFIER_KEY, JSON.stringify(fromDb));
    return fromDb;
  }
  return null;
}

/**
 * Synchronize a salted PBKDF2-SHA256 verifier (never storing plaintext passwords)
 * into both localStorage and IndexedDB after any verified online login/unlock.
 */
export async function syncOfflinePasswordVerifier(password: string): Promise<OfflinePasswordVerifier | null> {
  if (!password) return null;
  const saltBytes = generateRandomSalt();
  const hasWebCrypto = Boolean(globalThis.crypto?.subtle);
  const algorithm: VerifierAlgorithm = hasWebCrypto ? 'pbkdf2-sha256-webcrypto' : 'pbkdf2-sha256-js';
  const iterations = hasWebCrypto ? WEBCRYPTO_PBKDF2_ITERATIONS : FALLBACK_PBKDF2_ITERATIONS;

  let hash: string;
  let finalAlgorithm = algorithm;
  let finalIterations = iterations;
  try {
    hash = await deriveVerifierHash(password, saltBytes, algorithm, iterations);
  } catch {
    finalAlgorithm = 'pbkdf2-sha256-js';
    finalIterations = FALLBACK_PBKDF2_ITERATIONS;
    hash = pbkdf2Sha256Js(password, saltBytes, finalIterations).reduce(
      (acc, byte) => acc + byte.toString(16).padStart(2, '0'),
      ''
    );
  }

  const verifier: OfflinePasswordVerifier = {
    version: VERIFIER_VERSION,
    algorithm: finalAlgorithm,
    iterations: finalIterations,
    salt: bytesToHex(saltBytes),
    hash,
    updatedAt: Date.now(),
  };

  safeSetItem('local', OFFLINE_VERIFIER_KEY, JSON.stringify(verifier));
  await writeVerifierToIndexedDb(verifier);
  return verifier;
}

/**
 * Verify an entered password against the synchronized offline PBKDF2-SHA256 verifier.
 */
export async function verifyOfflinePassword(password: string): Promise<OfflinePasswordVerifyResult> {
  const verifier = await loadOfflinePasswordVerifier();
  if (!verifier) {
    return { ok: false, reason: 'not_configured' };
  }
  const saltBytes = hexToBytes(verifier.salt);
  const candidates = password.trim() && password.trim() !== password
    ? [password, password.trim()]
    : [password];

  for (const candidate of candidates) {
    if (!candidate) continue;
    let derivedHex: string;
    if (verifier.algorithm === 'pbkdf2-sha256-webcrypto' && !globalThis.crypto?.subtle) {
      // Cross-compatible PBKDF2-SHA256 derivation when offline in an insecure HTTP context
      derivedHex = bytesToHex(pbkdf2Sha256Js(candidate, saltBytes, verifier.iterations));
    } else {
      derivedHex = await deriveVerifierHash(
        candidate,
        saltBytes,
        verifier.algorithm,
        verifier.iterations
      );
    }
    if (constantTimeHexEquals(derivedHex, verifier.hash)) {
      return { ok: true, reason: 'matched' };
    }
  }

  return { ok: false, reason: 'mismatch' };
}

export interface StartupAuthResolution {
  authenticated: boolean;
  shouldVerifyOnline: boolean;
  reason: 'locked' | 'missing_session' | 'idle_expired' | 'offline_active' | 'verify_online';
}

/**
 * Determine initial auth gate state on boot without requiring tab-scoped sessionStorage
 * or discarding saved credentials when 5-hour idle lock activates.
 */
export function resolveStartupAuthState(params: {
  hasToken: boolean;
  locked: boolean;
  offlineSessionActive: boolean;
  lastActivityMs: number;
  online: boolean;
  now?: number;
}): StartupAuthResolution {
  const now = params.now ?? Date.now();
  if (params.locked) {
    return { authenticated: false, shouldVerifyOnline: false, reason: 'locked' };
  }

  if (!params.hasToken && !params.offlineSessionActive) {
    return { authenticated: false, shouldVerifyOnline: false, reason: 'missing_session' };
  }

  if (hasSessionIdleExpired(params.lastActivityMs, now)) {
    return { authenticated: false, shouldVerifyOnline: false, reason: 'idle_expired' };
  }

  if (!params.online || !params.hasToken) {
    return { authenticated: true, shouldVerifyOnline: false, reason: 'offline_active' };
  }

  return { authenticated: true, shouldVerifyOnline: true, reason: 'verify_online' };
}
