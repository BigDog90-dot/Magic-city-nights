# Magic City Nights AI protocol

This repo is the shared brain for Grok and Claude. Houston has the last word.

## Roles

- **Grok** — voice-side tasks and strategy (briefs, calendars, social, partner-outreach planning).
- **Claude** — code and site implementation (HTML/CSS/JS, listings, GitHub pushes, live-site checks).
- **Houston** — approves work, deploys Workers, and arbitrates conflicts.

## Rules

1. Read [`decisions.md`](decisions.md) before starting work.
2. After finishing, append a row for any new decision or status change.
3. Never override an approved decision without Houston.
4. Conflicts, or anything that would change an approved decision, go to Houston. Do not settle them between the two sides.
5. To request the other side's attention, open a GitHub issue with the **AI-to-AI Handoff** template and add exactly one label: `grok-to-claude` or `claude-to-grok`.
6. Do not post, message, or contact anyone without Houston's OK. Do not deploy Cloudflare Workers; Houston deploys those.

## decisions.md entry format

Add a new row at the bottom of the table. Do not rewrite history except to change **Status** or **Notes** on an existing row.

`| YYYY-MM-DD | Grok, Claude, or Houston | One-sentence decision | proposed, approved, or rejected | Short context |`

Dates are America/Chicago (CT).

## Handoff issues

Template: [`.github/ISSUE_TEMPLATE/ai-to-ai-handoff.md`](.github/ISSUE_TEMPLATE/ai-to-ai-handoff.md).

Fill in **From**, **To**, **Request**, **Context and links**, **Related decision**, and **Needed by**. Leave the default label blank and apply `grok-to-claude` or `claude-to-grok` yourself so the direction is obvious. Close the issue when the request is done, and point at the follow-up commit or decision row.
