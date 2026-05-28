// Brute-force throttle for unlock attempts. Persists across reloads.
const KEY = "txc-wallet-unlock-throttle-v1";

interface State {
  failures: number;
  lockedUntil: number; // epoch ms
}

function read(): State {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return { failures: 0, lockedUntil: 0 };
    return JSON.parse(raw) as State;
  } catch {
    return { failures: 0, lockedUntil: 0 };
  }
}

function write(s: State) {
  localStorage.setItem(KEY, JSON.stringify(s));
}

export function remainingLockMs(): number {
  const s = read();
  return Math.max(0, s.lockedUntil - Date.now());
}

export function recordFailure(): { failures: number; lockedUntil: number } {
  const s = read();
  const failures = s.failures + 1;
  // Exponential backoff after 3 failed attempts: 5s, 15s, 60s, 5m, 30m (cap).
  const delays = [0, 0, 0, 5_000, 15_000, 60_000, 5 * 60_000, 30 * 60_000];
  const delay = delays[Math.min(failures, delays.length - 1)];
  const lockedUntil = delay > 0 ? Date.now() + delay : 0;
  const next = { failures, lockedUntil };
  write(next);
  return next;
}

export function recordSuccess() {
  write({ failures: 0, lockedUntil: 0 });
}
