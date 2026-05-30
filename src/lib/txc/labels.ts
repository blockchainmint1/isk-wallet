const KEY = "txc-wallet-labels-v1";

export function loadLabels(): Record<string, string> {
  if (typeof window === "undefined") return {};
  const raw = localStorage.getItem(KEY);
  if (!raw) return {};
  try {
    return JSON.parse(raw) as Record<string, string>;
  } catch {
    return {};
  }
}

export function saveLabel(address: string, label: string): Record<string, string> {
  const current = loadLabels();
  const next = { ...current, [address]: label.trim() };
  localStorage.setItem(KEY, JSON.stringify(next));
  return next;
}

export function deleteLabel(address: string): Record<string, string> {
  const current = loadLabels();
  const { [address]: _, ...next } = current;
  localStorage.setItem(KEY, JSON.stringify(next));
  return next;
}
