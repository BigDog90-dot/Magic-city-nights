# verify-candidates

A command-line tool for vetting new spots before they go into `spots.json`. Use it by hand: it reads a candidates file and writes **new** files (merged spots, patched index, report). It never edits the repo copies, commits, or pushes. A person reviews the output and pushes it. That matches the "never write to spots.json on its own" rule in `docs/always-on-restaurant-finder.md`.

Uses only the Python 3 standard library. Needs no API keys or secrets.

## Never list

Houston's standing rule (Dec 11, 2026, `decisions.md`): no strip clubs, gentlemen's clubs, adult entertainment, adult bookstores or shops, or other sexually oriented venues, ever, on the site or the Facebook page. Do not build a candidate for one. The tool skips any candidate whose name, tags, note or source evidence matches an adult-venue term and lists it in the report with the reason `adult-venue screen`. The screen is a backstop for the person building the candidates file, not a replacement for their judgment. A legit lounge with a "grown and sexy" tag is not excluded by this rule; flag it for review instead.

## What it checks

1. **Sources.** Each candidate lists its sources (`official`, `social`, `news`, `gov`, `listing`). These are counted by distinct publisher. A spot needs at least 2 independent publishers or it is skipped. Confidence is `high` with 3+ publishers, or with official/government plus news. It is `medium` with 2.
   - House rule since Dec 5, 2026 (Houston): directory or map listings alone never qualify. A spot must be open now, shown by first-party evidence with recent dated activity, or by dated local news plus another independent source. The person who builds the candidates file applies this rule by setting `skip` on weak entries. The tool only enforces the publisher count.
2. **Status.**
   - `closed` is skipped.
   - `soon` is held unless `--allow-soon` is passed and the card has `soon: true`. Even then, Houston's rule applies: only a confirmed opening date within 60 days. The note must start with `Opening <date>` and carry no hours.
   - A `skip` string forces a skip and is copied into the report as the reason.
3. **Duplicates.** Names are normalized (case, accents, `&`/`and`, "the", punctuation), and so are addresses (street suffixes, suite numbers). Each candidate is compared against `spots.json`:
   - `duplicate`: same or similar name **and** (same address or within 100 m). The candidate is skipped.
   - `other-location`: same name, different address. Flagged as a separate branch.
   - `nearby`: different name at the same street address or within 100 m. Flagged so a person can rule out a rebrand. The report shows every same-address hit plus the 3 nearest.
4. **Geocoding.**
   - Uses Nominatim (OpenStreetMap) at 1 request per 1.1 s with a descriptive User-Agent, falling back to the US Census geocoder.
   - Results more than 60 km from downtown Birmingham are rejected.
   - Coordinates are written with 6 decimals.
   - `geocode_address` overrides the query when the street address doesn't resolve (for example, a museum POI).
   - Results are cached in `--geocache`. A spot that can't be geocoded is added without lat/lng and flagged.
5. **Card schema.** The tool checks:
   - category, cuisine, dress, mood and setting enums
   - that `closed` holds weekday ints (0 = Sun)
   - https URLs
   - note length
   - that the `hidden gem` tag has a `gem` line
   - the `NIGHT_HOURS` string format (`Mo-Fr 11:00-14:30; Sa 10:00-22:00`)
   - that soon cards carry no hours

## Output

- `--out-spots`: the merged list, sorted by id. It is written exactly like the repo file: one line, `json.dumps(..., ensure_ascii=False)`, no trailing newline.
- `--index-out`: `index.html` with the candidates' hours appended to the `NIGHT_HOURS` map under a dated comment. Only hours that came from an official site or dated coverage are included.
- `--report`, `--results`: a markdown report and a JSON report listing every staged, skipped and flagged spot with its sources.

## Usage

```
python3 tools/verify-candidates/verify_candidates.py \
  --spots spots.json --index index.html \
  --candidates tools/verify-candidates/runs/2026-12-05-metro/candidates.json \
  --geocache tools/verify-candidates/runs/2026-12-05-metro/geocache.json \
  --out-spots /tmp/out/spots.json --index-out /tmp/out/index.html \
  --report /tmp/out/report.md --results /tmp/out/results.json \
  --added 2026-12-05
```

`--offline` skips geocoding except for cached results.

## Candidates file

```
{"run": "...", "notes": [...], "candidates": [
  {"group": "opening|gem|soon|uncertain", "status": "open|soon|closed|unknown", "city": "Hoover",
   "card": {<spots.json card without lat/lng/added>},
   "hours": "Mo-Su 11:00-21:00",            // optional, NIGHT_HOURS format
   "geocode_address": "...",                 // optional
   "chain": true,                            // optional, for the report
   "skip": "reason",                         // optional, forces a skip
   "sources": [{"url": "https://...", "kind": "official|social|news|gov|listing",
                "publisher": "Bham Now", "date": "2026-11-16", "evidence": "..."}]}]}
```

The card key order follows the repo: id, name, category, cuisine, tags, also, meals, address, area, price, dress, mood, setting, grown, note, gem, website, reserve, closed, soon. Add `reserve` only when the Resy/OpenTable page itself was opened and checked.

## Pushing (by hand)

- Validate first: the JSON parses, no duplicate ids, and old entries are unchanged.
- Then test the site locally at 390x844 and 1440x900: zero console errors, no horizontal overflow.
- Then push `spots.json` and `index.html` together to main, at most 4 files per push.
- Afterwards, byte-compare the live files against the output.
