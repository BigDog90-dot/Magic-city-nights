# Always-on restaurant finder (draft spec)

**Date: December 5, 2026** | Status: **draft for Houston's review** (docs only; nothing in this file is live)

This is a design for a scheduled background job that looks for newly opened, soon-to-open, renovated, and overlooked food and nightlife spots in the Magic City Nights coverage area, then prepares a shortlist for human review. It must never write to `spots.json` on its own.

How to read this doc:

- **Verified** means the figure or fact was checked against an official page or the current repo on December 5, 2026, with a link or commit SHA.
- **PROPOSED** means a behavior or threshold that Houston still has to approve.
- **UNVERIFIED** means something that should be confirmed at implementation time (for example, whether a given outlet still publishes a stable RSS feed).

This file is the spec only. Do not add a GitHub Actions workflow, a Cloudflare Worker, or any other automation until Houston says to build Phase 1.

---

## 1. Goal

Once a day, the job should:

1. Search the Birmingham sources listed in section 3 for newly opened or soon-to-open restaurants and other food spots, plus renovations, rebrands, and overlooked places with a kitchen.
2. Cross-check each candidate against the current `spots.json` (389 entries as of commit `06a473d`, December 5, 2026) so already-listed places are filtered out. It should also flag existing entries that look closed or replaced.
3. Verify, as far as public data allows, that a candidate is actually open or has a confirmed opening date.
4. Output a markdown shortlist, sorted into new openings, renovated or rebranded spots, and hidden gems, with name, address, cuisine type, source URL, and a confidence level.
5. Stop there. A person (Houston, or someone he asks) has to sign off before any row is added to or removed from `spots.json`.

The live site stays a static PWA on GitHub Pages. This job is research and review, not publishing.

---

## 2. Recommended stack: GitHub Actions cron

**Recommendation: GitHub Actions**, on this repo, with a scheduled workflow and a manual `workflow_dispatch` trigger. Do not use a Cloudflare Worker cron for this job unless Houston later prefers it.

Why Actions fits this repo better than a Worker:

- Houston deploys Cloudflare Workers himself. An Actions workflow lives in the repo and needs no Cloudflare deploy step.
- The default `GITHUB_TOKEN` can open GitHub issues (and, if Houston later wants a file archive, commit to a non-Pages branch). A Worker would need a stored GitHub token to do the same.
- The job has to read `spots.json` from this repository. Actions can check out the repo directly. A Worker would have to fetch it over HTTPS and would still need somewhere to store run state.
- The work is a once-a-day batch, not a user-facing request. Actions' job time and network access are enough. A Worker cron would also bump into subrequest and CPU limits that already matter on the rewards and push Workers.
- Automatic commits to `main` would rebuild GitHub Pages even when the site files did not change. Actions can open an issue instead and leave `main` alone.

A Worker remains a fallback if Houston later wants the job off GitHub's runners (for example, to call an API that is awkward from Actions). That would still be a later decision, and Houston would deploy it himself.

**PROPOSED run frequency**

- Phase 1: manual runs only (`workflow_dispatch`).
- After a few clean manual runs: daily at 12:00 UTC (6:00 AM CST / 7:00 AM CDT in America/Chicago). GitHub cron is UTC only, so the local clock shifts by an hour at DST.
- One run per calendar day is enough. If a run is still going, skip a second start.

**PROPOSED workflow shape** (not created in this commit)

- File, later: `.github/workflows/restaurant-finder.yml`
- Runner: `ubuntu-latest`
- Timeout: about 20 minutes
- Permissions: `contents: read`, `issues: write`. Do not grant `contents: write` unless Houston later approves commits.
- Triggers: `workflow_dispatch` first; add `schedule` only in Phase 4.

---

## 3. Sources

Search the outlets below for new openings, confirmed coming-soon dates, renovations or rebrands, and food or nightlife spots with a kitchen that are not yet in `spots.json`. Prefer official RSS or other documented feeds, then a small number of known section URLs. Confirm each feed or URL at implementation time. Do not invent feed addresses in this spec, and do not treat a blocked or missing feed as a closed restaurant.

### 3.1 Local magazines, news, and TV

| Source | Role | Notes |
|---|---|---|
| AL.com food and dining | High-yield local news | Prefer a documented RSS or section feed if one still exists at build time. |
| Bham Now | High-yield local news and openings | Same feed rule. Prior manual research in December 2026 found useful opening coverage here. |
| B-Metro | Local magazine | Include; yield may be lower or irregular. |
| Birmingham magazine | Local magazine | Include; a December 2026 manual pass found little usable 2025-2026 restaurant coverage. Treat as low-yield until a live feed or new articles appear. |
| The Bham Buzz | Local outlet | Include; same low-yield note as Birmingham magazine from the December 2026 manual pass. |
| Birmingham Business Journal (BBJ) | Business / openings | Paywall is likely. Use only headlines or pages the job can legally read; do not store or republish subscriber-only text. |
| WBRC, WVTM, CBS 42, ABC 33/40 | Local TV news | Use official site search or RSS if available. These often reprint or break opening and closing stories. |
| Weld for Birmingham | Dead source | **Verified:** Weld shut down in March 2024. Keep it off the live source list. A comment in the source config should mark it dead so it is not added back by mistake. |

Be polite with every site: honor `robots.txt`, wait at least a few seconds between requests to the same host (**PROPOSED**), cache responses for the rest of the day, and back off on 429 or 5xx. If a source fails, skip it, record the failure, and continue with the others.

### 3.2 Google Places (paid, official API)

Use the Places API (New) Text Search (and, if useful, Nearby Search) with a location bias around Birmingham and the areas already used in `spots.json` (Downtown, Homewood, Mountain Brook, Hoover, Lakeview, Avondale, Five Points South, and the other `area` values in the file). This is the practical way to catch Google listings that news coverage has not mentioned yet.

Honesty limits:

- The current Places API (New) does not document a first-party "opened this week" or "new listings only" filter. "New" in Google's pricing pages refers to the New API, not a newness filter. Infer newness by absence from `spots.json`, corroborating news, and documented Place fields such as `businessStatus`. Recheck the [Places API (New) docs](https://developers.google.com/maps/documentation/places/web-service/text-search) at implementation time.
- Always send a field mask so the job is billed only for the fields it needs. For discovery, prefer Pro-tier fields (name, address, type, `businessStatus`, location). Request Enterprise fields (website, phone, opening hours) only for candidates that already survived the `spots.json` cross-check.
- Do not run a full Place Details pass over all 389 existing spots every day. See section 7 for a cheaper closure-check rotation.

Pricing below was read from Google's global price list on December 5, 2026: [Google Maps Platform core services pricing list](https://developers.google.com/maps/billing-and-pricing/pricing). Prices change; check that page again before enabling billing.

| SKU (Places API New) | Free cap per month | Then, per 1,000 requests (up to 100,000) |
|---|---|---|
| Text Search Pro | 5,000 | $32.00 |
| Text Search Enterprise | 1,000 | $35.00 |
| Place Details Pro | 5,000 | $17.00 |
| Place Details Enterprise | 1,000 | $20.00 |

A careful daily job (a handful of Text Search queries, Place Details only on unmatched candidates, and a small rotating closure sample) should stay inside those monthly free caps. If it spilled into paid usage, the first paid tier is the per-1,000 range above. Set a Google Cloud budget alert and a hard daily API quota before the key is used.

### 3.3 TikTok and Instagram

TikTok and Instagram have **no practical public search API** for "new or underrated Birmingham restaurants."

- TikTok's Research API is restricted and is not a general venue-search tool. There is no supported, stable endpoint this job can call for local restaurant buzz.
- Meta's Graph API is for accounts you manage. It does not provide an official way to search all public Birmingham restaurant posts or locations.
- Scraping either platform is unreliable (login walls, changing markup, bot checks) and is not consistent with typical platform terms. This job must not scrape TikTok or Instagram.

Realistic options:

1. Use news and Google Places as the automated sources (the ones that actually have official or RSS-style access).
2. When an article already names a TikTok or Instagram post, keep that URL as a citation. Do not fan out into a social scrape from there.
3. **PROPOSED:** add a short "assisted social check" section to the review issue: a few search links and a reminder to glance at a small, hand-maintained list of local food accounts. A person does that pass. The job does not pretend to have done it.

### 3.4 What this job is not

- It is not a reservation integration and does not create Resy or OpenTable links by itself.
- It is not a substitute for verifying hours, prices, or dishes. Those stay human-checked, same as today's spots work.
- It does not invent facts, prices, or times when a source is thin.

---

## 4. Cross-check against `spots.json`

Load the `spots.json` from the same commit the workflow just checked out. As of `06a473d` there are 389 entries. The file is a JSON array. Fields that matter here:

- Always present: `id`, `name`, `category`, `address`, `area`, `note`
- Usually present: `lat`, `lng`, `website`, `cuisine`, `tags`
- Do not treat the `closed` array as "this business has shut down." In this file, `closed` is the weekday list (0-6) for the "Open tonight" filter.
- `soon` marks a coming-soon listing that is already in the database. A job hit that matches a `soon` entry is an update candidate (has it opened?), not a new pin.
- `gem` is an existing hidden-gem flag. It is not a reason to skip or re-add a place.

**PROPOSED match rules** (a candidate is "already listed" if any of these fire):

1. **Normalized name + normalized street address.** Lowercase, strip punctuation, drop a leading "the ", drop trailing legal or generic suffixes (llc, inc, restaurant, bar, cafe, kitchen, grill), expand or collapse St/Street, Ave/Avenue, Blvd/Boulevard, N/North, S/South, E/East, W/West, and AL/Alabama. Ignore suite, unit, and floor tokens when comparing, but keep them on the shortlist for display.
2. **Normalized name + geo proximity.** If both sides have coordinates and the name is a near-match, treat them as the same place when the points are within about 100 meters (**PROPOSED**). Use a simple haversine. Some current entries have no `lat`/`lng`; those can only match on name and address.
3. **Same address, different name.** Do not drop this as a duplicate. Flag it as a likely renovation, rebrand, or replacement (the Little Donkey to Consuelo pattern). Put it in the renovated section.
4. **Same name, different address.** Flag as a possible second location, not an automatic skip and not an automatic add.

Also scan existing entries for likely closures (section 5.2). Those are review flags, not deletions.

---

## 5. Verification and confidence

### 5.1 Open or confirmed opening

For each unmatched candidate, try the following, in order, and record what was actually checked:

1. Official website (hours, opening announcement, or "now open" / "coming [date]" copy), when a URL is known.
2. Google Places `businessStatus`, when the API is enabled: `OPERATIONAL`, `CLOSED_TEMPORARILY`, `CLOSED_PERMANENTLY`, or missing.
3. A recent local news, magazine, or TV story with a date.
4. A dated social post only as supporting color, and only when a URL was already provided by a news source or by a person. The job does not harvest these itself.

If the only information is "coming soon" with no date, keep the candidate at low confidence and do not treat it as open. If a venue's own site still says coming soon (the Mo'Bay pattern from the December 5, 2026 review), skip adding and say why.

### 5.2 Existing spots that may have closed or moved

**PROPOSED:** each run, either (a) Place Details Pro on a rotating slice of existing spots (about 15-20 a day, so the full list is covered roughly every three weeks), or (b) a weekly batch of similar size. Also flag any current `spots.json` name that a news source reports as closed, replaced, or relocated.

Possible flags:

- Google `CLOSED_PERMANENTLY` or `CLOSED_TEMPORARILY`
- News or official copy saying a spot has closed, or that a new concept has taken its space
- Conflicting signals (website still shows hours, local reports say it is closed). Leave these as "uncertain" (the Freddy's Highland Park pattern). Do not guess.

Never delete or rename a row in `spots.json`. List flags in the shortlist under a "Possible closures or changes to existing listings" heading.

### 5.3 Confidence levels (**PROPOSED** rules)

| Level | When to use |
|---|---|
| **High** | `businessStatus` is `OPERATIONAL` (or the official site shows current hours) **and** a second independent source agrees; **or** the venue itself published a confirmed opening date that has already passed, or a future date that is specific (day or week, not just "fall"). |
| **Medium** | One solid local news, magazine, or TV source; or Google `OPERATIONAL` with no second source; or a rebrand/renovation reported by a reliable outlet. |
| **Low** | Social mention only, directory listing only, "coming soon" with no date, a single thin source, or conflicting reports. |

Default to the lower level when sources disagree. Low-confidence rows can stay on the shortlist so Houston can decide; they should not be written as if they were verified.

---

## 6. Output and the no-auto-add rule

### 6.1 Recommendation: open a GitHub issue

**Recommended review channel: a GitHub issue**, and only when the shortlist has at least one new candidate or one flag on an existing listing. Do not open an empty issue on quiet days.

Why an issue, not a daily file on `main`:

- Houston gets a notification without having to watch git commits.
- Comments on the issue are a clear sign-off thread.
- Labels can mark the work (`discovery`, and optionally `new-opening`, `renovation`, `hidden-gem`, `possible-closure`).
- A commit to `main` would trigger a GitHub Pages rebuild even though the live site did not change.
- Nothing in `spots.json`, `index.html`, or `events.json` is touched.

**PROPOSED** issue title: `Discovery shortlist -- YYYY-MM-DD`. If that title already exists for the same day, update the existing issue body instead of opening a second one.

If Houston later wants a file archive, a follow-up phase can write `discoveries/YYYY-MM-DD.md` on a branch that is not the GitHub Pages source. That is optional and is not required for Phase 1.

### 6.2 Shortlist format

Use markdown the issue can display as-is:

```markdown
# Discovery shortlist -- YYYY-MM-DD

Run: <timestamp America/Chicago>. Sources tried: ... Succeeded: ... Failed: ...

## New openings
| Name | Address | Cuisine / type | Source | Confidence | Notes |
|---|---|---|---|---|---|

## Renovated or rebranded
| Name | Address | Cuisine / type | Source | Confidence | Notes |
|---|---|---|---|---|---|

## Hidden gems and overlooked spots
| Name | Address | Cuisine / type | Source | Confidence | Notes |
|---|---|---|---|---|---|

## Possible closures or changes to existing listings
| Current spots.json name | Address | What changed | Source | Confidence | Notes |
|---|---|---|---|---|---|

## Skipped or uncertain
Rows the job considered and did not recommend, with the reason.

---
No rows from this issue are added to spots.json until Houston signs off on each name.
```

"Hidden gems" here means places with local buzz or strong notices that are still missing from `spots.json`, not a promise that the job can measure "hiddenness."

### 6.3 Human sign-off (hard rule)

- The workflow must not edit `spots.json`, `index.html`, `events.json`, or any other site file.
- An issue being opened is not approval. Houston (or someone he names) has to say which rows to add, fix, or skip, the same way the December 5, 2026 spots update was reviewed first and pushed after sign-off.
- After approval, a separate, ordinary spots update is written and pushed by a person or by the usual spots-update process, with the usual live-site checks.

---

## 7. Rate limits, cost, and secrets

**Google Places.** Stay inside the free caps in section 3.2 by using field masks, by running Text Search only for a small set of area queries, and by rotating closure checks instead of querying all 389 spots daily. At 15-20 Place Details Pro requests a day, a monthly sweep is a few hundred requests, under the 5,000 free cap. Confirm current pricing before going live: [Google Maps Platform pricing](https://developers.google.com/maps/billing-and-pricing/pricing).

**News sites.** No official public rate-limit document applies across all of them. Use low concurrency (one host at a time, a pause between requests), cache for the day, and treat 429/403/503 as "source failed," not as data.

**GitHub.** Issue writes with `GITHUB_TOKEN` are well within normal Actions limits at one issue (or one update) per day.

**TikTok / Instagram.** No automated quota, because this job does not call those APIs and does not scrape them.

**Secrets and config**

| Name | Where | Purpose |
|---|---|---|
| `GITHUB_TOKEN` | Automatic in Actions | Open or update the review issue. Do not store a personal token for this. |
| `GOOGLE_PLACES_API_KEY` | Repo or environment secret (Phase 2+) | Places API (New) only. Restrict the key to that API and set a daily quota in Google Cloud. Referrer or IP restrictions are a poor fit for GitHub-hosted runners. |
| Source list / area list | A config file in the repo, later | URLs and query strings are not secrets. Keep them in version control so they can be reviewed. |

Do not put API keys in the repo, in issue bodies, or in workflow logs. Mask the Places key in Actions. No Cloudflare secrets are required for the recommended stack.

---

## 8. Failure handling and dedupe state

**Failures**

- If `spots.json` cannot be read or parsed, abort the run. Publishing a shortlist without a cross-check is worse than publishing nothing.
- If one source errors, time out, or returns a block page, record it under "Failed," continue with the rest, and still open an issue if other sources produced reviewable rows.
- Retry 429 and 5xx a small number of times with backoff, then give up on that source for the day.
- If creating or updating the GitHub issue fails, fail the workflow so the Actions email or the repo's Actions tab shows the problem.
- Never partial-write site files. There should be no site-file writes at all.

**Dedupe state (**PROPOSED**)**

- Primary filter: current `spots.json`.
- Second filter: open discovery issues, plus discovery issues closed in the last 90 days. If a candidate was already reported and nothing material changed (same name, same address, same confidence band, still not in `spots.json`), do not open a new issue for it. A short "still pending review" mention on a new issue is enough if Houston wants a reminder.
- Same-day reruns update the existing issue for that date.
- Do not rely on the Actions cache as the only memory; caches expire and are not a durable record. Parsing issues keeps state in GitHub itself without committing to `main`.

---

## 9. Architecture (text)

```
                    +-----------------------------+
                    | GitHub Actions (daily cron  |
                    | or manual workflow_dispatch)|
                    +--------------+--------------+
                                   |
                                   v
                    +-----------------------------+
                    | Checkout this repo          |
                    | Load spots.json (389+)      |
                    +--------------+--------------+
                                   |
              +--------------------+--------------------+
              |                    |                    |
              v                    v                    v
     +----------------+  +------------------+  +--------------------+
     | Local news /   |  | Places API (New) |  | Assisted social    |
     | magazine / TV  |  | Text Search +    |  | checklist links    |
     | RSS or pages   |  | limited Details  |  | (no scraping)      |
     +--------+-------+  +--------+---------+  +---------+----------+
              |                    |                      |
              +--------------------+----------------------+
                                   |
                                   v
                    +-----------------------------+
                    | Normalize name, address,    |
                    | geo; match spots.json;      |
                    | flag possible closures      |
                    +--------------+--------------+
                                   |
                                   v
                    +-----------------------------+
                    | Verify + confidence         |
                    | (site, businessStatus,      |
                    | dated news)                 |
                    +--------------+--------------+
                                   |
                                   v
                    +-----------------------------+
                    | If any reviewable rows:     |
                    | open or update a GitHub     |
                    | issue with the shortlist    |
                    +--------------+--------------+
                                   |
                                   v
                    +-----------------------------+
                    | Houston reviews and signs   |
                    | off. Only then is a separate|
                    | spots.json update written.  |
                    +-----------------------------+

Hard stop: this job does not edit spots.json, index.html, or events.json.
```

---

## 10. Phased rollout

Nothing below is built in this commit.

**Phase 0 -- this document.** Review and adjust the recommendation, confidence rules, and output channel.

**Phase 1 -- prove the pipeline, no paid APIs.** Add the Actions workflow with `workflow_dispatch` only. Read `spots.json`, query two or three confirmed news feeds or section pages (start with AL.com and Bham Now if their feeds still work), apply the match rules, and open an issue when there is something to review. Include the assisted-social checklist as links only.

**Phase 2 -- Google Places and closure flags.** Add the restricted Places API key, budget alert, and quota. Use Text Search for unmatched candidates and a rotating Place Details sample for existing listings. Keep field masks tight.

**Phase 3 -- remaining outlets.** Add B-Metro, Birmingham magazine, The Bham Buzz, BBJ (public pages only), and the local TV sites, skipping any that have no usable public feed. Leave Weld out.

**Phase 4 -- daily schedule.** Turn on the 12:00 UTC cron after several manual runs have produced accurate shortlists and have not exceeded Places quotas. Watch the first month of cost and false positives, then tighten queries or caps as needed.

Build each phase only when Houston asks for it. This spec does not authorize a workflow, a Worker, a Google Cloud project, or any change to the live site.

---

## 11. Open decisions for Houston

1. Confirm GitHub issues (not a `discoveries/` file on `main`) as the review inbox.
2. Confirm the 100-meter geo match, the daily 12:00 UTC schedule, and the high / medium / low rules in section 5.3.
3. Confirm that Phase 2 may use a billed Google Cloud key with a low quota, even if a careful run should stay in the free caps.
4. Say when Phase 1 should be built. Until then, this remains a document in `docs/` only.
