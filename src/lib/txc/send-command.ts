// Shared command-mode parser used by the Send panel.
// Supports four input styles:
//   1. Pure JSON object:        { "isk1q…": 0.5, "K…": 0.25 }
//   2. Embedded JSON:           sendmany "" '{ "isk1q…": 0.5 }'
//   3. Multi-line addr amount:  K…A 0.5\nK…B 0.25
//   4. Flat token stream:       sendmany K…A 0.5 K…B 0.25
//
// Verbs `send` / `sendtoaddress` / `sendmany` are optional and stripped.

import { txcToSats } from "./units";

export interface ParsedRecipient { address: string; amountSats: number }
export interface RecipientRow { address: string; amount: string }

function parseJsonObject(src: string): ParsedRecipient[] {
  const obj = JSON.parse(src) as Record<string, number | string>;
  return Object.entries(obj).map(([address, amt]) => ({
    address: address.trim(),
    amountSats: txcToSats(String(amt)),
  }));
}

// Extract the first balanced {...} block (ignoring braces inside strings).
function extractJsonObject(text: string): string | null {
  const start = text.indexOf("{");
  if (start < 0) return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

export function parseSendCommand(text: string): ParsedRecipient[] {
  const trimmed = text.trim();
  if (!trimmed) throw new Error("Empty command");

  // Pure JSON object
  if (trimmed.startsWith("{")) return parseJsonObject(trimmed);

  // Embedded JSON, e.g. `sendmany "" '{...}'`
  const jsonBlock = extractJsonObject(trimmed);
  if (jsonBlock) return parseJsonObject(jsonBlock);

  // Multi-line: each non-empty line = "addr amount"
  if (trimmed.includes("\n")) {
    return trimmed
      .split(/\n+/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((line) => {
        const parts = line.split(/\s+/);
        if (/^(send|sendtoaddress|sendmany)$/i.test(parts[0])) parts.shift();
        if (parts.length < 2) throw new Error(`Bad line: "${line}"`);
        return { address: parts[0], amountSats: txcToSats(parts[1]) };
      });
  }

  // Flat token stream: addr1 amt1 addr2 amt2 …
  const tokens = trimmed.split(/\s+/);
  if (/^(send|sendtoaddress|sendmany)$/i.test(tokens[0])) tokens.shift();
  if (tokens.length % 2 !== 0) throw new Error("Expected pairs of <address> <amount>");
  const out: ParsedRecipient[] = [];
  for (let i = 0; i < tokens.length; i += 2) {
    out.push({ address: tokens[i], amountSats: txcToSats(tokens[i + 1]) });
  }
  return out;
}
