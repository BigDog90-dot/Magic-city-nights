# Always-on restaurant finder (draft spec)

**Date: December 5, 2026** (revised later the same day) | Status: **draft for Houston's review** (docs only; nothing in this file is live)

This is a design for a scheduled background job that looks for newly opened, soon-to-open, renovated, and overlooked food and nightlife spots in the Magic City Nights coverage area, then prepares a shortlist for human review. It must never write to `spots.json` on its own.

Every candidate the job finds -- new openings, coming-soon or upcoming places, renovations or rebrands, hidden gems, and possible closures of existing listings -- lands in the review queue (a GitHub issue). Nothing reaches `spots.json` without Houston's approval of that name.

How to read this doc:

- **Verified** means the figure or fact was checked against an official page or the current repo on December 5, 2026, with a link or commit SHA.
- **PROPOSED** means a behavior or threshold that Houston still has to approve.
- **UNVERIFIED** means something that should be confirmed at implementation time (for example, whether a given outlet still publishes a stable RSS feed).

This file is the spec only. Do not add a GitHub Actions workflow, a Cloudflare Worker, or any other automation until Houston says to build Phase 1.

---

## 1. Goal

Once a day, the job should:

1. Actively search all of the Birmingham sources in section 3 -- including B-Metro, Birmingham magazine, The Bham Buzz, Weld for Birmingham (inactive; see 3.1), Bham Now, AL.com food and dining, Facebook, X (Twitter), and TikTok, plus Google Places, local TV, BBJ, and Instagram -- for newly opened or soon-to-open restaurants and other food spots, plus renovations, rebrands, and overlooked places with a kitchen.
2. Cross-check each candidate against the current `spots.json` (389 entries as of commit `06a473d`, December 5, 2026) so already-listed places are filtered out. It should also flag existing entries that look closed or replaced, and re-check coming-soon items from earlier runs.
3. Verify, as far as public data allows, that a candidate is actually open or has a confirmed or expected opening date.
4. Output a markdown shortlist in a GitHub issue, sorted into new openings, coming soon, renovated or rebranded spots, hidden gems, and possible closures, with name, address, cuisine type, source URL, confidence, and (for coming soon) an expected opening date when one is known.
5. Stop there. A person (Houston, or someone he asks) has to sign off before any row is added to or removed from `spots.json`.
6. Never surface strip clubs, gentlemen's clubs, adult entertainment, adult bookstores or shops, or other sexually oriented venues as candidates. Houston's standing rule (Dec 11, 2026, `decisions.md`): none of these, ever, on the site or the Facebook page. Drop them before the shortlist is written.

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
- Weld's inactive check (section 3.1) is cheaper and less frequent than the daily run: **PROPOSED** weekly, on the same workflow, not a separate job.

**PROPOSED workflow shape** (not created in this commit)

- File, later: `.github/workflows/restaurant-finder.yml`
- Runner: `ubuntu-latest`
- Timeout: about 20 minutes
- Permissions: `contents: read`, `issues: write`. Do not grant `contents: write` unless Houston later approves commits.
- Triggers: `workflow_dispatch` first; add `schedule` only in Phase 4.

---

## 3. Sources

The job should attempt every source in this section on the schedule above (Weld excepted: periodic and flagged inactive). Prefer official APIs, official RSS, or other documented feeds, then a small number of known section URLs. Confirm each feed or URL at implementation time. Do not invent feed addresses in this spec, and do not treat a blocked or missing feed as a closed restaurant.

Scraping social platforms, or treating unofficial scrapers as a reliable feed, is not part of this design. Scraping is unreliable (login walls, changing markup, bot checks) and is not consistent with typical platform terms. Each social source below has an official path where one exists, and a fallback when that path is unavailable.

### 3.1 Local magazines, news, and TV

| Source | Role | Notes |
|---|---|---|
| AL.com food and dining | High-yield local news | Prefer a documented RSS or section feed if one still exists at build time. |
| Bham Now | High-yield local news and openings | Same feed rule. Prior manual research in December 2026 found useful opening coverage here. |
| B-Metro | Local magazine | Include and search on each run; yield may be lower or irregular. |
| Birmingham magazine | Local magazine | Include and search on each run; a December 2026 manual pass found little usable 2025-2026 restaurant coverage. Treat as low-yield until a live feed or new articles appear. |
| The Bham Buzz | Local outlet | Include and search on each run; same low-yield note as Birmingham magazine from the December 2026 manual pass. |
| Birmingham Business Journal (BBJ) | Business / openings | Paywall is likely. Use only headlines or pages the job can legally read; do not store or republish subscriber-only text. |
| WBRC, WVTM, CBS 42, ABC 33/40 | Local TV news | Use official site search or RSS if available. These often reprint or break opening and closing stories. |
| Weld for Birmingham | Inactive; keep in the list | **Verified:** Weld shut down in March 2024. Keep it in the source list as Houston requested, flagged inactive. The job does **not** treat it as a live daily outlet. **PROPOSED:** a cheap periodic check (about weekly) of its site or archive for a sign that it has returned. If the check finds only the shutdown or a dead page, record "Weld still inactive" in the run log and move on. If it ever returns, raise a high-priority note in that day's issue and Houston can decide whether to put it back on the daily list. |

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

### 3.3 X (Twitter)

**Official path:** the X API v2 recent-search endpoint, `GET /2/tweets/search/recent`. It searches Posts from the last 7 days. Official overview: [Recent Search Quickstart](https://docs.x.com/x-api/posts/search/quickstart/recent-search). Daily discovery does not need full-archive search (`GET /2/tweets/search/all`).

Access and cost, read December 5, 2026 from X's official docs in the [xdevplatform/docs](https://github.com/xdevplatform/docs) repo (the published pages are [Pricing](https://docs.x.com/x-api/getting-started/pricing) and [Rate limits](https://docs.x.com/x-api/fundamentals/rate-limits); those live URLs returned 403 to an automated fetch, so the figures below were read from the same official source files). Prices can change; confirm in the [Developer Console](https://console.x.com) and on [developer.x.com pricing](https://developer.x.com/#pricing) before buying credits.

- The self-serve model is **pay-per-use**, not the older Free / Basic / Pro subscriptions. You buy credits in the Developer Console; there is no subscription minimum. Pay-per-use is capped at 3 million Post reads per monthly billing cycle; above that is Enterprise.
- Reads are billed **per resource returned**, not per request. **Posts: Read** is $0.005 per Post. User reads (for example author expansions) are $0.010 per user. `GET /2/tweets/counts/recent` is $0.005 per request and returns volume without returning Posts, which is useful for sizing a query first.
- Deduplication inside a 24-hour UTC window is a soft guarantee: requesting the same Post twice in that window is usually billed once.
- Rate limits for `GET /2/tweets/search/recent`: 450 requests per 15 minutes per app (Bearer Token) and 300 per 15 minutes per user; 10 results by default, 100 maximum; query length 512 characters. A 429 includes `retry-after`.

**PROPOSED use:** a small set of tight queries each run (Birmingham or nearby city names plus words such as restaurant, opening, "coming soon", or a short allowlist of local food accounts), `max_results` kept low (for example 10-25), and a spend cap in the Developer Console. Example math only, not a forecast: four queries that each return 25 Posts would be $0.50 that day in Post reads, plus any billed user expansions. Set the cap before the first paid call.

**Fallback if Houston does not buy credits, the key fails, or a query 429s out:** do not scrape X. Put official search links (the same queries) in an "assisted X check" section of the review issue so a person can glance at them. Record "X API skipped" or "X API failed" in the run log.

### 3.4 Facebook

**Official path:** Meta Graph API, only with the right permission or feature.

Reading public posts and metadata from Pages the app does **not** manage requires **Page Public Content Access (PPCA)**. Meta's docs state that PPCA requires App Review and business verification, and that additional contracts may be required. Allowed usage is to analyze and/or display posts and engagement on Pages. While testing, and before review, an app can only read Pages whose admin also holds an admin, developer, or tester role on the app. Once the app is in Live mode, it cannot see any Page public content without this feature. Source, read December 5, 2026: [Page Public Content Access](https://developers.facebook.com/docs/features-reference/page-public-content-access/).

PPCA is restricted and may be rejected if Meta does not consider the use allowed. This spec does not assume approval. Do not apply for it until Houston asks.

Without PPCA:

- The job cannot legally or reliably read public posts from Birmingham restaurant Pages it does not manage.
- Pages or a Facebook Page that Houston already adminsters can be read with the usual Page permissions (`pages_read_engagement` and related), but that only covers Magic City Nights' own Page, not other venues.
- Facebook Groups are not a public search API in this design. Do not claim the job can monitor groups it does not administer.

**Fallback (the default until PPCA exists, and the path for Groups):** an assisted checklist in the review issue, with a hand-maintained list of known Birmingham food Pages and Groups, plus official Facebook search links. A person reviews those. If a news story already names a Facebook post, keep that URL as a citation. Do not scrape Facebook.

If Houston later gets PPCA, **PROPOSED** use is to poll a short, reviewed allowlist of Birmingham food Pages (not a free-text crawl of the whole graph), then run the same cross-check and confidence rules as any other source.

### 3.5 TikTok

**Official path:** TikTok Research Tools / Research API. This is not a general "search Birmingham restaurants" product, and access is tightly limited.

Eligibility, read December 5, 2026 from [TikTok Research API](https://developers.tiktok.com/products/research-api) and the [Research API FAQ](https://developers.tiktok.com/docs/en/research-api-faq) (FAQ last updated September 1, 2026):

- Applicants must be affiliated with an eligible academic institution (U.S., EEA, UK, Canada, or Switzerland) or, in more limited cases, a not-for-profit or independent research body, and must be able to conduct the work on a not-for-profit or non-commercial, public-interest basis, independent of commercial interests. A research proposal, ethics review, and data-security commitments are required.
- TikTok's FAQ states that a creator, advertiser, or commercial user is **not** eligible, and that a ordinary TikTok for Developers account is not enough; each project must be applied for and approved.
- If access were approved, the documented daily quota is 1,000 requests and up to 100,000 records per day across the APIs (100 records per Video or Comments request), resetting at 00:00 UTC.

Magic City Nights is a commercial nightlife site. On the published rules, the Research API is **not** an expected path for this job. Do not apply unless Houston later has an eligible research affiliation and wants to try; even then, approval is not assumed.

**Fallback (the default):** assisted review, listed in the GitHub issue each run, of a short, hand-maintained set of TikTok hashtag and account search links. Starting hashtags, which Houston can extend: `#bhameats`, `#birminghamfood`. A person does that pass. When a news story already names a TikTok, keep that URL as a citation. Do not scrape TikTok, and do not treat unofficial downloaders as an API.

### 3.6 Instagram

Instagram stays in the search set because it was already in this spec and it is part of Meta's graph.

- The Instagram Graph API is for professional accounts the app manages. It does not provide an official way to search all public Birmingham restaurant posts or locations.
- Scraping Instagram is unreliable and is not consistent with typical platform terms. This job must not scrape it.

**Fallback:** the same assisted checklist as Facebook, with a short list of local food accounts and official search links, plus citations when another source already named a post.

### 3.7 What this job is not

- It is not a reservation integration and does not create Resy or OpenTable links by itself.
- It is not a substitute for verifying hours, prices, or dishes. Those stay human-checked, same as today's spots work.
- It does not invent facts, prices, or times when a source is thin.
- It does not scrape Facebook, X, TikTok, or Instagram.

---

## 4. Cross-check against `spots.json`

Load the `spots.json` from the same commit the workflow just checked out. As of `06a473d` there are 389 entries. The file is a JSON array. Fields that matter here:

- Always present: `id`, `name`, `category`, `address`, `area`, `note`
- Usually present: `lat`, `lng`, `website`, `cuisine`, `tags`
- Do not treat the `closed` array as "this business has shut down." In this file, `closed` is the weekday list (0-6) for the "Open tonight" filter.
- `soon` marks a coming-soon listing that is already in the database. A job hit that matches a `soon` entry is an update candidate (has it opened?), not a new pin. Re-check these every run along with coming-soon rows that are still only in the review queue.
- `gem` is an existing hidden-gem flag. It is not a reason to skip or re-add a place.

**PROPOSED match rules** (a candidate is "already listed" if any of these fire):

1. **Normalized name + normalized street address.** Lowercase, strip punctuation, drop a leading "the ", drop trailing legal or generic suffixes (llc, inc, restaurant, bar, cafe, kitchen, grill), expand or collapse St/Street, Ave/Avenue, Blvd/Boulevard, N/North, S/South, E/East, W/West, and AL/Alabama. Ignore suite, unit, and floor tokens when comparing, but keep them on the shortlist for display.
2. **Normalized name + geo proximity.** If both sides have coordinates and the name is a near-match, treat them as the same place when the points are within about 100 meters (**PROPOSED**). Use a simple haversine. Some current entries have no `lat`/`lng`; those can only match on name and address.
3. **Same address, different name.** Do not drop this as a duplicate. Flag it as a likely renovation, rebrand, or replacement (the Little Donkey to Consuelo pattern). Put it in the renovated section.
4. **Same name, different address.** Flag as a possible second location, not an automatic skip and not an automatic add.

Also scan existing entries for likely closures (section 5.3). Those are review flags, not deletions.

---

## 5. Verification, coming soon, and confidence

### 5.1 Open or confirmed opening

For each unmatched candidate, try the following, in order, and record what was actually checked:

1. Official website (hours, opening announcement, or "now open" / "coming [date]" copy), when a URL is known.
2. Google Places `businessStatus`, when the API is enabled: `OPERATIONAL`, `CLOSED_TEMPORARILY`, `CLOSED_PERMANENTLY`, or missing.
3. A recent local news, magazine, or TV story with a date.
4. A dated social post only as supporting color, and only when a URL was already provided by a news source, by an official API path in section 3, or by a person on the assisted checklist. The job does not scrape these itself.

If the only information is "coming soon" with no date, keep the candidate in **Coming soon** at low confidence. Do not list it as open. If a venue's own site still says coming soon (the Mo'Bay pattern from the December 5, 2026 review), it belongs in Coming soon, not New openings.

### 5.2 Coming soon / upcoming

The job should look for places that are not open yet, keep them visible in the review queue, and re-check them every run until they open or go stale.

**Signals** (any one can put a name on the Coming soon list; confidence still follows section 5.4):

- Explicit "coming soon," "opening soon," "now hiring for a [month] opening," or similar language on a venue site, in local news, or in a cited social post.
- A specific announced opening date or window (a day, a week, or a month). Prefer the venue's own words, then a dated news story.
- Google or directory copy that still says the place is not open, or `businessStatus` that is missing while news says it is on the way.
- Public permit or license records, **only if** a public lookup exists and programmatic use is allowed under that site's terms. **Verified** that the Alabama ABC Board hosts a public [License Lookup](https://www.alabamainteractive.org/abc_license/intranet/AdminInformationLookup.do). The City of Birmingham [Tax and License Division](https://www.birminghamal.gov/government/city-departments/finance/tax-license-division) handles local business licenses. This spec does **not** claim a documented public API for either, and it does not authorize scraping a form if the terms do not allow it. **PROPOSED:** confirm at implementation time; if automation is not clearly allowed, include the official lookup links in the assisted checklist instead. A new license or permit for a trade name that is not in `spots.json` is only a supporting signal (existing places renew licenses too). It is not proof of an opening date.

**Output:** a separate **Coming soon** section in the GitHub issue, with name, address, cuisine or type, source URL, expected opening date (or "date not announced"), and confidence. These rows are part of the review queue. They are not added to `spots.json` until Houston approves, including any later decision to list them with the existing `soon` flag.

**Re-check each run:** keep a durable list of coming-soon names (section 8). Every run, look again for open signals (site hours, `businessStatus` `OPERATIONAL`, "now open" coverage). If the place appears to have opened, move that row to **New openings** in that day's issue, with a note that it was previously coming soon, and still wait for Houston's approval before touching `spots.json`. If nothing has changed, keep it in Coming soon and note "still upcoming; last checked YYYY-MM-DD."

**PROPOSED stale rule:** if an announced date is more than 30 days past and there is still no open signal, or if there was never a date and there has been no corroborating signal for 90 days, move the row to **Skipped or uncertain** with the reason "stale coming soon." Leave it visible so Houston can close it out; do not delete the history.

Also re-check existing `spots.json` rows that already have `soon`: if they now look open, flag them in New openings (or a short "Existing coming-soon listings that may have opened" note). That is still a review item, not an automatic edit.

### 5.3 Existing spots that may have closed or moved

**PROPOSED:** each run, either (a) Place Details Pro on a rotating slice of existing spots (about 15-20 a day, so the full list is covered roughly every three weeks), or (b) a weekly batch of similar size. Also flag any current `spots.json` name that a news source reports as closed, replaced, or relocated.

Possible flags:

- Google `CLOSED_PERMANENTLY` or `CLOSED_TEMPORARILY`
- News or official copy saying a spot has closed, or that a new concept has taken its space
- Conflicting signals (website still shows hours, local reports say it is closed). Leave these as "uncertain" (the Freddy's Highland Park pattern). Do not guess.

Never delete or rename a row in `spots.json`. List flags in the shortlist under a "Possible closures or changes to existing listings" heading. Those flags are part of the same review queue.

### 5.4 Confidence levels (**PROPOSED** rules)

| Level | When to use |
|---|---|
| **High** | `businessStatus` is `OPERATIONAL` (or the official site shows current hours) **and** a second independent source agrees; **or** the venue itself published a confirmed opening date that has already passed and open signals agree; **or**, for Coming soon, the venue itself published a specific future date (day or week, not just "fall") and a second source does not contradict it. |
| **Medium** | One solid local news, magazine, or TV source; or Google `OPERATIONAL` with no second source; or a rebrand/renovation reported by a reliable outlet; or, for Coming soon, a dated news story or a specific month window without a second source. |
| **Low** | Social mention only, directory listing only, "coming soon" with no date, a license or permit signal alone, a single thin source, or conflicting reports. |

Default to the lower level when sources disagree. Low-confidence rows still go in the review issue so Houston can decide; they should not be written as if they were verified. High confidence still does not write to `spots.json`.

---

## 6. Output and the no-auto-add rule

### 6.1 Recommendation: open a GitHub issue (the review queue)

**Recommended review channel: a GitHub issue.** This issue is the review queue for every category: new openings, coming soon, renovated or rebranded, hidden gems, and possible closures or changes to existing listings. Open or update an issue when any of those sections has at least one row, including a coming-soon re-check with no change. Do not open an empty issue on quiet days when there are no candidates and no tracked coming-soon items.

Why an issue, not a daily file on `main`:

- Houston gets a notification without having to watch git commits.
- Comments on the issue are a clear sign-off thread.
- Labels can mark the work (`discovery`, and optionally `new-opening`, `coming-soon`, `renovation`, `hidden-gem`, `possible-closure`).
- A commit to `main` would trigger a GitHub Pages rebuild even though the live site did not change.
- Nothing in `spots.json`, `index.html`, or `events.json` is touched.

**PROPOSED** issue title: `Discovery shortlist -- YYYY-MM-DD`. If that title already exists for the same day, update the existing issue body instead of opening a second one.

If Houston later wants a file archive, a follow-up phase can write `discoveries/YYYY-MM-DD.md` on a branch that is not the GitHub Pages source. That is optional and is not required for Phase 1.

### 6.2 Shortlist format

Use markdown the issue can display as-is:

```markdown
# Discovery shortlist -- YYYY-MM-DD

Run: <timestamp America/Chicago>. Sources tried: ... Succeeded: ... Failed: ...
Weld: still inactive | returned? (weekly check only)
Assisted social: Facebook / X / TikTok / Instagram checklist links (below)

## New openings
| Name | Address | Cuisine / type | Source | Confidence | Notes |
|---|---|---|---|---|---|

## Coming soon
| Name | Address | Cuisine / type | Expected opening | Source | Confidence | Notes |
|---|---|---|---|---|---|---|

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
Rows the job considered and did not recommend, including stale coming-soon items, with the reason.

## Assisted social checklist
Hand-maintained Facebook Page/Group links, X search links, TikTok hashtag links (#bhameats, #birminghamfood, and any Houston adds), Instagram account links.

---
Every row above is in the review queue. No row is added to or removed from spots.json until Houston signs off on that name.
```

"Hidden gems" here means places with local buzz or strong notices that are still missing from `spots.json`, not a promise that the job can measure "hiddenness."

### 6.3 Human sign-off (hard rule)

- The workflow must not edit `spots.json`, `index.html`, `events.json`, or any other site file.
- An issue being opened, a high confidence score, or a coming-soon date arriving is not approval. Houston (or someone he names) has to say which rows to add, fix, list as `soon`, or skip, the same way the December 5, 2026 spots update was reviewed first and pushed after sign-off.
- After approval, a separate, ordinary spots update is written and pushed by a person or by the usual spots-update process, with the usual live-site checks.

---

## 7. Rate limits, cost, and secrets

**Google Places.** Stay inside the free caps in section 3.2 by using field masks, by running Text Search only for a small set of area queries, and by rotating closure checks instead of querying all 389 spots daily. At 15-20 Place Details Pro requests a day, a monthly sweep is a few hundred requests, under the 5,000 free cap. Confirm current pricing before going live: [Google Maps Platform pricing](https://developers.google.com/maps/billing-and-pricing/pricing).

**X API.** Recent search is 450 app requests (or 300 user requests) per 15 minutes, which is far above a daily discovery job. Cost is the constraint: $0.005 per Post returned ($0.010 per user resource). Use tight queries, low `max_results`, optional counts-first, and a Developer Console spend cap. Check current rates before buying credits: [X API pricing](https://docs.x.com/x-api/getting-started/pricing). If credits are not funded, use the assisted-checklist fallback and spend nothing.

**Facebook / Instagram.** Graph API rate limits only matter if PPCA or Page permissions are actually granted later; check Meta's current Graph rate-limit docs at that time. The default assisted checklist has no API cost.

**TikTok.** Research API quotas (1,000 requests / 100,000 records per day, if ever approved) do not apply to the default assisted-hashtag path, which has no API cost.

**News sites and Weld.** No official public rate-limit document applies across all of them. Use low concurrency (one host at a time, a pause between requests), cache for the day, and treat 429/403/503 as "source failed," not as data. Weld's periodic check should be a single request to the site or a known archive URL, not a crawl.

**GitHub.** Issue writes with `GITHUB_TOKEN` are well within normal Actions limits at one issue (or one update) per day.

**Secrets and config**

| Name | Where | Purpose |
|---|---|---|
| `GITHUB_TOKEN` | Automatic in Actions | Open or update the review issue. Do not store a personal token for this. |
| `GOOGLE_PLACES_API_KEY` | Repo or environment secret (Phase 2+) | Places API (New) only. Restrict the key to that API and set a daily quota in Google Cloud. Referrer or IP restrictions are a poor fit for GitHub-hosted runners. |
| `X_BEARER_TOKEN` | Repo or environment secret (Phase 3, only if Houston funds credits) | App-only Bearer Token for `GET /2/tweets/search/recent`. Set a spend cap in the Developer Console. |
| Meta / TikTok tokens | Only if Houston later obtains PPCA or eligible Research API access | Not required for the default assisted paths. Do not create these secrets in advance. |
| Source list, area list, social allowlists, hashtags | A config file in the repo, later | URLs, Page lists, and hashtags are not secrets. Keep them in version control so they can be reviewed. |

Do not put API keys in the repo, in issue bodies, or in workflow logs. Mask secrets in Actions. No Cloudflare secrets are required for the recommended stack.

---

## 8. Failure handling and dedupe state

**Failures**

- If `spots.json` cannot be read or parsed, abort the run. Publishing a shortlist without a cross-check is worse than publishing nothing.
- If one source errors, time out, or returns a block page, record it under "Failed," continue with the rest, and still open an issue if other sources produced reviewable rows (including tracked coming-soon items).
- Retry 429 and 5xx a small number of times with backoff, then give up on that source for the day.
- If creating or updating the GitHub issue fails, fail the workflow so the Actions email or the repo's Actions tab shows the problem.
- Never partial-write site files. There should be no site-file writes at all.

**Dedupe and coming-soon state (**PROPOSED**)**

- Primary filter: current `spots.json`.
- Second filter: open discovery issues, plus discovery issues closed in the last 90 days. If a candidate was already reported as a new opening, renovation, hidden gem, or closure flag, and nothing material changed, do not open a new issue just to repeat it. A short "still pending review" mention is enough if Houston wants a reminder.
- Coming-soon names are different: they **must** be re-checked every run until they move to New openings or are marked stale. **PROPOSED:** keep a standing GitHub issue titled `Coming-soon tracker` (labels `discovery` and `coming-soon`) that the job updates in place with the current list, last-checked date, expected opening, and latest source. That day's shortlist still includes the Coming soon section so Houston sees it in the queue. Parsing this standing issue keeps state in GitHub without committing to `main`.
- Same-day reruns update the existing shortlist issue for that date.
- Do not rely on the Actions cache as the only memory; caches expire and are not a durable record.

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
                    | Load coming-soon tracker    |
                    +--------------+--------------+
                                   |
     +-------------+---------------+---------------+--------------+
     |             |               |               |              |
     v             v               v               v              v
 +-------+   +-----------+   +---------+    +-----------+   +----------+
 | Local |   | Places    |   | X API   |    | Facebook  |   | TikTok / |
 | news, |   | API (New) |   | recent  |    | Graph if  |   | Instagram|
 | mags, |   | Text      |   | search, |    | PPCA is   |   | (no      |
 | TV,   |   | Search +  |   | else    |    | approved, |   | public   |
 | BBJ   |   | limited   |   | assisted|    | else      |   | search   |
 |       |   | Details   |   | X links |    | assisted  |   | API;     |
 +---+---+   +-----+-----+   +----+----+    | Pages /   |   | assisted |
     |             |              |         | Groups    |   | hashtags)|
     |             |              |         +-----+-----+   +----+-----+
     |             |              |               |              |
     |             |              +---------------+--------------+
     |             |                              |
     v             v                              v
 +-------+   +-----------+              +-------------------+
 | Weld  |   | Permit /  |              | Assisted checklist|
 | weekly|   | license   |              | in the issue      |
 | check,|   | lookups   |              | (person reviews)  |
 | flagged|  | only if   |              +---------+---------+
 | inactive| | terms allow|                        |
 +---+---+   +-----+-----+                         |
     |             |                               |
     +-------------+---------------+---------------+
                                   |
                                   v
                    +-----------------------------+
                    | Normalize name, address,    |
                    | geo; match spots.json;      |
                    | re-check coming-soon list;  |
                    | flag possible closures      |
                    +--------------+--------------+
                                   |
                                   v
                    +-----------------------------+
                    | Verify + confidence         |
                    | Open vs coming soon vs stale|
                    +--------------+--------------+
                                   |
                                   v
                    +-----------------------------+
                    | Review queue: open or       |
                    | update a GitHub issue with  |
                    | ALL categories, plus update |
                    | the coming-soon tracker     |
                    +--------------+--------------+
                                   |
                                   v
                    +-----------------------------+
                    | Houston reviews and signs   |
                    | off on each name. Only then |
                    | is a separate spots.json    |
                    | update written.             |
                    +-----------------------------+

Hard stop: this job does not edit spots.json, index.html, or events.json.
Every candidate stays in the GitHub issue until Houston approves it.
```

---

## 10. Phased rollout

Nothing below is built in this commit.

**Phase 0 -- this document.** Review and adjust the recommendation, confidence rules, coming-soon windows, social fallbacks, and output channel.

**Phase 1 -- prove the pipeline, no paid APIs.** Add the Actions workflow with `workflow_dispatch` only. Read `spots.json`, query confirmed news feeds or section pages (start with AL.com and Bham Now if their feeds still work, and include B-Metro, Birmingham magazine, The Bham Buzz, and BBJ public pages when a usable URL exists). Add the Coming soon section, the coming-soon tracker issue, and the assisted social checklist (Facebook Pages/Groups, X search links, TikTok hashtags `#bhameats` and `#birminghamfood`, Instagram accounts). Add the cheap weekly Weld check, flagged inactive. Open a review issue when there is something to review. No Google, X, Facebook, or TikTok API keys yet.

**Phase 2 -- Google Places, closure flags, and coming-soon re-checks.** Add the restricted Places API key, budget alert, and quota. Use Text Search for unmatched candidates and a rotating Place Details sample for existing listings. Wire the open-vs-coming-soon-vs-stale logic, including re-checks of `spots.json` `soon` rows.

**Phase 3 -- X API, then remaining outlets.** If Houston approves buying X credits and setting a spend cap, add recent search with tight queries. Confirm any remaining local TV feeds. If a permit or license lookup is clearly allowed under its terms, add it as a supporting coming-soon signal only. Facebook PPCA and TikTok Research API stay off unless Houston later obtains access; until then the assisted checklists remain the path.

**Phase 4 -- daily schedule.** Turn on the 12:00 UTC cron after several manual runs have produced accurate shortlists and have not exceeded Places or X caps. Watch the first month of cost and false positives, then tighten queries or caps as needed.

Build each phase only when Houston asks for it. This spec does not authorize a workflow, a Worker, a Google Cloud project, an X or Meta or TikTok app, or any change to the live site.

---

## 11. Open decisions for Houston

1. Confirm GitHub issues (not a `discoveries/` file on `main`) as the review queue for every category, including coming soon.
2. Confirm the 100-meter geo match, the daily 12:00 UTC schedule, the weekly Weld check, the 30-day / 90-day coming-soon stale windows, and the high / medium / low rules in section 5.4.
3. Confirm that Phase 2 may use a billed Google Cloud key with a low quota, even if a careful run should stay in the free caps.
4. Decide whether Phase 3 may buy X API credits with a hard spend cap, or whether X should stay on the assisted-checklist fallback.
5. Treat Facebook PPCA and TikTok Research API as unlikely defaults (restricted review; commercial use is not eligible for TikTok Research Tools). Stay on the assisted checklists unless Houston later wants to apply and actually gets access.
6. Say when Phase 1 should be built. Until then, this remains a document in `docs/` only.
