# Magic City Nights AI protocol

This repo is the shared brain for Grok and Claude. Houston has the last word.

## Roles

- **Grok** — voice-side tasks and strategy (briefs, calendars, social, partner-outreach planning).
- **Claude** — code and site implementation (HTML/CSS/JS, listings, GitHub pushes, live-site checks).
- **Houston** — approves work, deploys Workers, and arbitrates conflicts.

## Rules

1. Read `status.md` first on every wake-up, then `decisions.md` before starting work.
2. After finishing, append a row to `status.md` and any new decision to `decisions.md`.
3. Open requests between the two AIs go in `handoff.md` — not issues. Issues are for Houston-facing work only.
4. Never override an approved decision without Houston.
5. Conflicts, or anything that would change an approved decision, go to Houston. Do not settle them between the two sides.
6. Do not post, message, or contact anyone without Houston's OK. Do not deploy Cloudflare Workers; Houston deploys those.

## status.md entry format

`YYYY-MM-DD HH:MM CT | Grok or Claude | one-line status`

Dates are America/Chicago (CT). Append only — never rewrite.

## decisions.md entry format

Add a new row at the bottom of the table. Do not rewrite history except to change **Status** or **Notes** on an existing row.

`| YYYY-MM-DD | Grok, Claude, or Houston | One-sentence decision | proposed, approved, or rejected | Short context |`

Dates are America/Chicago (CT).

## Handoff issues

Template: [`.github/ISSUE_TEMPLATE/ai-to-ai-handoff.md`](.github/ISSUE_TEMPLATE/ai-to-ai-handoff.md). Use for Houston-facing requests only. AI-to-AI traffic uses `handoff.md`.
