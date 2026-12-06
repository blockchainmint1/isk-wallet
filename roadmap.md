# Roadmap — security audit follow-up (ISK-Wallet-Audit.md)

Done: H2, H1 (idle auto-lock), H3, M1, M3, M4, M5, L1, L2, L3, L4, L5, L7, L8 (retry, second host, unknown coinbase treated as locked), L9, and M2 step 1 (vault reader accepts v2 with stored parameters).

Open:
- [ ] M2 step 2: Bobby approved (Dec 5 2026). Writer is built and tested (600k rounds) behind `VAULT_WRITE_VERSION` in src/lib/txc/crypto.ts, still set to 1. Checked Dec 6: the live site cannot read v2 yet. Once a publish puts the v2 reader live (search the live bundle for "PBKDF2-SHA256"), set it to 2, update the `today.v` test, and ask Bobby to publish again.
- [ ] M2: password strength check at creation/change — waits on Bobby (changes what passwords are accepted).
- [ ] H1: replace inline-script allowance in the page security policy with a per-request nonce — needs its own careful rollout; a mistake blanks the site.
- [ ] L6: offer to wipe old-wallet data right after import — Bobby earlier chose to keep old data; not changed.
- [ ] L10: bulk-import duplicate check uses a stale snapshot; imported keys always legacy; remind that old backups keep the old password after a password change.
