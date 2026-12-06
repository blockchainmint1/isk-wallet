# Roadmap — security audit follow-up (ISK-Wallet-Audit.md)

Done: H2, H1 (idle auto-lock), H3, M1, M3, M4, M5, L1, L2, L3, L4, L5, L7, L8 (retry, second host, unknown coinbase treated as locked), L9, M2 steps 1 and 2 (new saves are v2 at 600k rounds; live site confirmed to read v2 on Dec 6 2026), and L10 duplicate check plus old-backup password reminder.

Open:
- [ ] M2: password strength check at creation/change — waits on Bobby (changes what passwords are accepted).
- [ ] H1: replace inline-script allowance in the page security policy with a per-request nonce — needs its own careful rollout; a mistake blanks the site.
- [ ] L6: offer to wipe old-wallet data right after import — Bobby earlier chose to keep old data; not changed.
- [ ] L10: imported single keys always show the Legacy address — waits on Bobby (changes which address an imported key shows).
