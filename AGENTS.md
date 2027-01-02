# Log every change in PROGRESS.md — required

Reed follows this project by reading `PROGRESS.md`, not the code. Every pull
request (and every task that changes this repo) adds one entry to the **top**
of `PROGRESS.md`, newest first, committed with the change:

```
## YYYY-MM-DD — <one-line title in plain English>
- **Built by:** Codex | Claude Code | <person>
- **What changed:** what someone using the forecast will notice, in 1–3 sentences.
- **Why:** the reason, in Reed's words if he gave one.
- **Try it:** where to look or what to tap to see it.
- **What's next:** the next step, or "Nothing planned".
- **Watch out:** anything broken, risky, half-done, or waiting on Reed. "Nothing" if none.
- **PR:** #<number>, or the commit if there was no pull request
```

Rules:

- Plain English a non-engineer understands: no file names, function names or
  code terms. Under 120 words per entry.
- If the change needs a data re-run, a setting, a secret, or an account
  someone must create, say so under **Watch out**.
- Never rewrite or delete older entries.
- The automated data commits on the `data` branch do not get entries.
