// Write text to the clipboard and auto-clear it after `ms`.
// Best-effort: clear only fires if the clipboard still contains our value
// (so we don't clobber whatever the user has copied since).
export async function copySensitive(value: string, ms = 30_000): Promise<void> {
  await navigator.clipboard.writeText(value);
  setTimeout(async () => {
    try {
      const current = await navigator.clipboard.readText();
      if (current === value) {
        await navigator.clipboard.writeText("");
      }
    } catch {
      // Many browsers gate readText; fall back to unconditional clear.
      try {
        await navigator.clipboard.writeText("");
      } catch {
        /* ignore */
      }
    }
  }, ms);
}
