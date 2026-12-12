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
| 2026-12-06 | Houston | December "MCN Daily Post" captions use the tracked link https://magiccitynights.com/?utm_source=facebook&utm_medium=social&utm_campaign=candlecow-dec2026 so Houston can show Candle Cow Bar click numbers for the January paid-spot pitch. | approved | In the GoatCounter dashboard at mcn.goatcounter.com, use the Campaigns widget: campaign candlecow-dec2026, source facebook. Chose utm_campaign and utm_source instead of ?ref= because ?ref= is reserved for Magic City Rewards referral codes and is stripped from the URL. |
| 2026-12-06 | Houston | The 9 AM Zapier daily Facebook Zap stays OFF until Houston approves a test draft. The Zap now strips a leading Caption: prefix, expands recurring calendar instances so the Sunday series can post on December 13, 20, and 27, and the calendar copy is written to drive traffic to magiccitynights.com with Candle Cow Bar as this month's featured local vendor. | approved | Zap 01a24878-a757-7bd8-b1a3-4d40d70913c7, version 01a24c53-19b6-7cbf-a91b-abf00fd6686c. PUBLISH_LIVE is false, so a run would only save an unpublished Meta draft. Tracked link and the free-December / paid-January-2027 decisions stay as logged. |
| 2026-12-10 | Houston | Add HeyCatch analytics (SDK 0.8.6 from esm.sh) to index, signin, profile and privacy, with sign-in identity by account uid (email as a property), events newsletter_signup, sponsor_request_submitted and signup_completed, and 36 short-link pages /a–/z and /0–/9 that forward with utm_campaign=heycatch. GoatCounter stays. | approved | Houston asked for it Dec 10 per heycatch.ai/agents.md. admin.html left out so his own visits are not counted. Short links are instant forwarding pages, not 302s, since GitHub Pages has no redirects. Member identity needs the workers/rewards change (login/signup now return uid); Houston deploys it. Privacy page updated. |
| 2026-12-11 | Houston | Magic City Rewards is hidden from the site. The code and REWARDS_CONFIG are kept in the repo, nothing is deleted, and the Cloudflare rewards worker (workers/rewards/) is not deployed. Relaunch is planned for Jan 1 to Feb 14, 2027, with claims near the end, after the budget, official rules, winner cap and daily limits are settled (see the checklist below). | approved | Off switch: ACCOUNTS_CONFIG.rewardsEnabled in accounts-config.js (feeds REWARDS_CONFIG.enabled in index.html). While it is false the homepage shows no balance, card, toasts or referral prompts, signin.html and profile.html redirect to /, and the Rewards sections of privacy.html are commented out. To relaunch, set it to true and set the new window in REWARDS_CONFIG. |

## Rewards relaunch checklist (target: Jan 1 to Feb 14, 2027)

Added 2026-12-11 per Houston. Nothing below is built yet. Settle each item before relaunch.

- [ ] **Rewards reactivation.** Set `ACCOUNTS_CONFIG.rewardsEnabled` to true in accounts-config.js, set the new window in REWARDS_CONFIG (start 2027-01-01, end 2027-02-14, claims near the end), un-comment the Rewards sections in privacy.html, and add signin.html back to sitemap.xml if accounts go live.
- [ ] **Budget.** Decide the total payout budget.
- [ ] **Official rules.** Write and post official rules before claims open.
- [ ] **Winner cap.** Decide the maximum number of winners or payouts.
- [ ] **Daily limits.** Confirm or change the daily earning limits (currently search 2, save 3, share 1, 65 points a day).
- [ ] **Standalone referral program** (separate from points; see below).

### Standalone referral program (proposed, not built)

Each user gets a shareable link with a unique code (like ?ref=MCN-AB12). The code is passed into the Kit signup form as a hidden field, so Houston can see in Kit who referred each new subscriber. No points are involved. Effort is about a day of work plus one Kit setup step: a custom field for the referral code. The reward for referrers is still to be decided. The options discussed are a shoutout, a monthly drawing, or a perk from a featured local vendor.
