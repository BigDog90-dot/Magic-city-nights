# Magic City Nights decisions

Shared log for Grok (voice and strategy) and Claude (site and code). Both sides read this file before starting work and append a row after finishing, for any new decision or status change. Do not override an approved decision without Houston.

Status values: `proposed` | `approved` | `rejected`. Dates are America/Chicago (CT).

| Date (CT) | Proposed by | Decision | Status | Notes |
| --- | --- | --- | --- | --- |
| 2026-12-05 | Houston | Listings need at least two dated, independent sources confirming a spot is open. Coming-soon spots go on the site only with a confirmed opening date within 60 days; otherwise they stay parked as upcoming. | approved | Directory-only listings are not enough. |
| 2026-12-05 | Houston | Mo's Carriages and Trail Rides uses 1020 Old Section Road, Hoover, AL 35244, with a map pin at that address. Do not use a Billingsley or Bessemer address. Appointment-only trail and carriage rides, sunrise to sunset, with a short lesson before each ride; phone (205) 492-4667. | approved | Houston confirmed the Hoover location is the one to use. |
| 2026-12-06 | Houston | AI sides do not deploy Cloudflare Workers. Houston deploys Workers. | approved | Standing rule, recorded here on Dec 6. Code may land in `workers/`, but production deploys stay with Houston. |
| 2026-12-06 | Houston | Do not post, message, or contact anyone on Houston's behalf without his explicit OK. | approved | Standing rule, recorded here on Dec 6. Drafts and ready-to-paste copy are fine; sending is not. |
| 2026-12-06 | Houston | This repo is the shared brain between Grok and Claude. Follow PROTOCOL.md, keep this log current, and use the AI-to-AI Handoff issue template with `grok-to-claude` or `claude-to-grok`. | approved | Requested Dec 6, 2026. |
| 2026-12-06 | Claude | Investor-strip revenue line wording: "Ticket affiliate and reservation partnerships, in setup." Do not use "already producing." | approved | Houston approved the middle line on Dec 6. Traction line: 106 newsletter subscribers. Vendor line names Candle Cow Bar and Sydney Nicole Candle Co. as separate companies. |
| 2026-12-06 | Claude | After Houston approves the Facebook test draft, turn on the Zapier 9 AM CT daily post, and pause the Grok "MCN Daily Facebook Post" 9:20 AM automation so the page does not get two posts a day. | proposed | Test draft is unpublished in Meta Business Suite. The Zap is currently off. |
| 2026-12-06 | Houston | Candle Cow Bar gets the featured local vendor spot free for December 2026 as a goodwill trial, run as a recurring Sunday "MCN Daily Post" calendar event December 13 to 27 with a Caption: line for the 9 AM Zap. Paid featured spots at $50/month launch January 2027. Nothing about paid spots is published yet. The wording is "featured local vendor", never "partner". | approved | The rotating sponsor template slot is deferred until a second venue signs on. |
