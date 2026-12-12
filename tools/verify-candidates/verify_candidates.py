#!/usr/bin/env python3
"""Magic City Nights: verify-and-stage pipeline for new spot candidates.

Takes a candidates JSON file (people or the always-on finder fill it in, with the
sources they actually opened), then:

  1. checks every candidate has at least two independent sources (distinct
     publishers) and an allowed status (open, or soon with a stated date),
  2. geocodes the address (Nominatim, 1 request per ~1.1 s, cached; US Census
     geocoder as a fallback), rounded to 6 decimals,
  3. dedupes against spots.json by normalized name + normalized address +
     ~100 m geo proximity (a separate location of an existing name is allowed
     only at a different address, and is flagged),
  4. builds cards in the exact spots.json schema and key order, validates them,
  5. writes a merged spots.json, the NIGHT_HOURS lines for index.html, and a
     markdown report of what was staged, flagged and skipped.

It never commits, pushes or merges anything. A person reviews the report and the
pull request, and Houston signs off before anything reaches main (GitHub Pages
publishes main). See docs/always-on-restaurant-finder.md.

Standard library only. No API keys, no secrets.
"""
import argparse, difflib, json, math, os, re, sys, time, unicodedata, urllib.parse, urllib.request
from collections import OrderedDict

UA = "MagicCityNights-verify-candidates/1.0 (+https://magiccitynights.com; data review tool)"
BHAM = (33.5186, -86.8104)          # downtown Birmingham, for a sanity radius
MAX_KM_FROM_BHAM = 60               # ~30 mi coverage area plus slack
DUP_METERS = 100
KEY_ORDER = ["id", "name", "category", "cuisine", "tags", "also", "meals", "address", "area", "price",
             "dress", "mood", "setting", "grown", "note", "gem", "website", "reserve", "closed", "soon",
             "lat", "lng", "added"]
REQUIRED = ["id", "name", "category", "address", "area", "dress", "mood", "setting", "note"]
MEALS = {"breakfast", "brunch", "lunch", "dinner"}
HOURS_RE = re.compile(r"^(Mo|Tu|We|Th|Fr|Sa|Su)(-(Mo|Tu|We|Th|Fr|Sa|Su))?(,(Mo|Tu|We|Th|Fr|Sa|Su)(-(Mo|Tu|We|Th|Fr|Sa|Su))?)* "
                      r"\d\d:\d\d-\d\d:\d\d(; (Mo|Tu|We|Th|Fr|Sa|Su)(-(Mo|Tu|We|Th|Fr|Sa|Su))?(,(Mo|Tu|We|Th|Fr|Sa|Su)(-(Mo|Tu|We|Th|Fr|Sa|Su))?)* \d\d:\d\d-\d\d:\d\d)*$")
# Houston's standing rule (Dec 11, 2026, decisions.md): no strip clubs, adult entertainment or sexually
# oriented venues, ever. This is a backstop screen; the person who builds the candidates file still judges.
ADULT_RE = re.compile(r"\b(strip ?clubs?|gentlem[ae]ns?'?s? clubs?|adult entertainment|adult (book|video|novelty|shop|store)s?|"
                      r"adult (book|video)? ?stores?|sexually oriented|exotic danc\w*|topless|nude|nudity|lap danc\w*|"
                      r"showgirls?|swingers?|cabaret)\b", re.I)
STOP = {"the", "restaurant", "and", "co", "company", "llc", "inc", "cafe", "café", "bar", "grill", "kitchen", "eatery", "of"}

# ---------------------------------------------------------------- helpers
def strip_accents(s):
    return "".join(c for c in unicodedata.normalize("NFKD", s) if not unicodedata.combining(c))

def norm_name(s, keep_stop=False):
    s = strip_accents(s.lower()).replace("&", " and ").replace("+", " and ")
    s = re.sub(r"\(.*?\)", " ", s)                  # "(Hoover)" location suffixes
    s = re.sub(r"[’'`]", "", s)
    s = re.sub(r"[^a-z0-9 ]+", " ", s)
    toks = [t for t in s.split() if keep_stop or t not in STOP]
    return " ".join(toks)

def slug(s):
    s = strip_accents(s.lower()).replace("&", " and ").replace("+", " and ")
    s = re.sub(r"[’'`]", "", s)
    s = re.sub(r"[^a-z0-9]+", "-", s).strip("-")
    return "s-" + s

ABBR = {"street": "st", "avenue": "ave", "road": "rd", "drive": "dr", "boulevard": "blvd", "parkway": "pkwy",
        "highway": "hwy", "lane": "ln", "circle": "cir", "terrace": "ter", "place": "pl", "court": "ct",
        "north": "n", "south": "s", "east": "e", "west": "w", "first": "1st", "second": "2nd", "third": "3rd"}

def norm_addr(a):
    """House number + normalized street name, without suite/city. '' if no number."""
    if not a:
        return ""
    a = strip_accents(a.lower()).split(",")[0]
    a = re.sub(r"\b(suite|ste|unit|#)\s*[\w-]+", " ", a)
    a = re.sub(r"[^a-z0-9 ]+", " ", a)
    toks = [ABBR.get(t, t) for t in a.split()]
    if not toks or not toks[0].isdigit():
        return ""
    return " ".join(toks)

def meters(a, b):
    (la1, lo1), (la2, lo2) = a, b
    p = math.pi / 180
    h = math.sin((la2 - la1) * p / 2) ** 2 + math.cos(la1 * p) * math.cos(la2 * p) * math.sin((lo2 - lo1) * p / 2) ** 2
    return 2 * 6371000 * math.asin(math.sqrt(h))

def publisher(src):
    if src.get("publisher"):
        return src["publisher"].strip().lower()
    host = urllib.parse.urlparse(src.get("url", "")).netloc.lower()
    host = re.sub(r"^www\.", "", host)
    parts = host.split(".")
    return ".".join(parts[-2:]) if len(parts) >= 2 else host

# ---------------------------------------------------------------- geocoding
def http_json(url, timeout=30):
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.load(r)

class Geocoder:
    def __init__(self, cache_path, offline=False, delay=1.1):
        self.path, self.offline, self.delay, self.last = cache_path, offline, delay, 0.0
        try:
            self.cache = json.load(open(cache_path))
        except Exception:
            self.cache = {}

    def _wait(self):
        dt = time.time() - self.last
        if dt < self.delay:
            time.sleep(self.delay - dt)
        self.last = time.time()

    def _ok(self, lat, lng):
        return meters((lat, lng), BHAM) <= MAX_KM_FROM_BHAM * 1000

    def lookup(self, address):
        if address in self.cache:
            return self.cache[address]
        if self.offline:
            return None
        res = None
        clean = re.sub(r",?\s*(suite|ste|unit|#)\s*[\w-]+", "", address, flags=re.I)
        # 1) Nominatim free-form (house-level results only)
        for q in (clean, address):
            self._wait()
            try:
                r = http_json("https://nominatim.openstreetmap.org/search?" + urllib.parse.urlencode(
                    {"q": q, "format": "jsonv2", "limit": 3, "addressdetails": 1, "countrycodes": "us"}))
            except Exception as e:
                r = []
            for x in r:
                lat, lng = float(x["lat"]), float(x["lon"])
                house = (x.get("address") or {}).get("house_number")
                if self._ok(lat, lng) and (house or x.get("category") in ("amenity", "shop", "building")):
                    res = {"lat": round(lat, 6), "lng": round(lng, 6), "via": "nominatim",
                           "match": x.get("display_name", "")[:140], "precision": "house" if house else x.get("type")}
                    break
            if res:
                break
        # 2) US Census geocoder (address range interpolation)
        if not res:
            try:
                r = http_json("https://geocoding.geo.census.gov/geocoder/locations/onelineaddress?" + urllib.parse.urlencode(
                    {"address": clean, "benchmark": "Public_AR_Current", "format": "json"}))
                m = r.get("result", {}).get("addressMatches", [])
                if m:
                    lat, lng = m[0]["coordinates"]["y"], m[0]["coordinates"]["x"]
                    if self._ok(lat, lng):
                        res = {"lat": round(lat, 6), "lng": round(lng, 6), "via": "census",
                               "match": m[0].get("matchedAddress", "")[:140], "precision": "interpolated"}
            except Exception:
                pass
        if res:
            self.cache[address] = res
            json.dump(self.cache, open(self.path, "w"), indent=1, ensure_ascii=False)
        return res

# ---------------------------------------------------------------- core
def load_enums(spots, index_html):
    enums = {k: sorted({s[k] for s in spots if s.get(k) is not None}) for k in ("category", "dress", "mood", "setting")}
    cuisines = sorted({s["cuisine"] for s in spots if s.get("cuisine")})
    if index_html:
        m = re.search(r"const CUISINES = \{(.*?)\};", index_html, re.S)
        if m:
            cuisines = re.findall(r"(\w+):\"", m.group(1))
    enums["cuisine"] = cuisines
    enums["area"] = sorted({s["area"] for s in spots if s.get("area")})
    return enums

def check_sources(c):
    srcs = c.get("sources", [])
    pubs = sorted({publisher(s) for s in srcs if s.get("url")})
    kinds = sorted({s.get("kind", "?") for s in srcs})
    return pubs, kinds

def confidence(pubs, kinds):
    if len(pubs) >= 3 or (len(pubs) >= 2 and ({"official", "government"} & set(kinds)) and "news" in kinds):
        return "high"
    if len(pubs) >= 2:
        return "medium"
    return "low"

def build_card(c, geo, added):
    card = dict(c["card"])
    card.setdefault("id", slug(card["name"]))
    card.setdefault("tags", [])
    if geo:
        card["lat"], card["lng"] = round(float(geo["lat"]), 6), round(float(geo["lng"]), 6)
    card["added"] = added
    out = OrderedDict()
    for k in KEY_ORDER:
        if k in card and card[k] is not None and card[k] != "" and not (k in ("also", "closed") and card[k] == []):
            out[k] = card[k]
    extra = set(card) - set(KEY_ORDER)
    if extra:
        raise ValueError(f"{card['name']}: unknown fields {sorted(extra)}")
    return out

def validate(card, enums, hours):
    errs, warns = [], []
    for k in REQUIRED:
        if not card.get(k) and card.get(k) != "":
            errs.append(f"missing {k}")
    if not re.fullmatch(r"s-[a-z0-9-]+", card.get("id", "")):
        errs.append("bad id")
    for k in ("category", "dress", "mood", "setting"):
        if card.get(k) not in enums[k]:
            errs.append(f"{k}={card.get(k)!r} not in {enums[k]}")
    if "cuisine" in card and card["cuisine"] not in enums["cuisine"]:
        errs.append(f"cuisine={card['cuisine']!r} not in {enums['cuisine']}")
    if card.get("area") not in enums["area"]:
        warns.append(f"new area value {card.get('area')!r}")
    if "meals" in card and (not card["meals"] or set(card["meals"]) - MEALS):
        errs.append(f"meals {card['meals']}")
    if "closed" in card and (sorted(set(card["closed"])) != card["closed"] or any(d not in range(7) for d in card["closed"])):
        errs.append(f"closed {card['closed']}")
    if "price" in card and card["price"] not in (1, 2, 3, 4):
        errs.append("price")
    for k in ("grown",):
        if k in card and not isinstance(card[k], bool):
            errs.append(f"{k} not bool")
    if "soon" in card and card["soon"] is not True:
        errs.append("soon must be true or absent")
    for k in ("website", "reserve"):
        if k in card and not card[k].startswith("https://"):
            errs.append(f"{k} not https")
    if not isinstance(card.get("tags"), list):
        errs.append("tags")
    if "hidden gem" in card.get("tags", []) and not card.get("gem"):
        errs.append("hidden gem without gem line")
    n = len(card.get("note", ""))
    if n > 300:
        errs.append(f"note too long ({n})")
    elif n > 260:
        warns.append(f"note long ({n})")
    if "lat" not in card:
        warns.append("no coordinates")
    else:
        for k in ("lat", "lng"):
            if round(card[k], 6) != card[k]:
                errs.append(f"{k} >6 decimals")
    if hours and not HOURS_RE.match(hours):
        errs.append(f"hours format {hours!r}")
    if hours and card.get("soon"):
        errs.append("soon spots must not carry open hours")
    return errs, warns

def find_dupes(card, spots):
    """Return (kind, spot, meters) tuples. kind: duplicate | other-location | nearby."""
    hits = []
    nn = norm_name(card["name"])
    na = norm_addr(card["address"])
    here = (card["lat"], card["lng"]) if "lat" in card else None
    for s in spots:
        sn = norm_name(s["name"])
        short, long_ = sorted((nn, sn), key=len)
        name_match = bool(nn) and bool(sn) and (nn == sn or difflib.SequenceMatcher(None, nn, sn).ratio() >= 0.88
                                   or (len(short.split()) >= 2 and re.search(r"\b" + re.escape(short) + r"\b", long_)))
        same_addr = bool(na) and na == norm_addr(s.get("address", ""))
        dist = meters(here, (s["lat"], s["lng"])) if here and s.get("lat") is not None else None
        close = dist is not None and dist <= DUP_METERS
        if name_match and (same_addr or close):
            hits.append(("duplicate", s, dist))
        elif name_match:
            hits.append(("other-location", s, dist))
        elif same_addr or close:
            hits.append(("nearby", s, dist))
    return hits

def _mk(path):
    d = os.path.dirname(os.path.abspath(path))
    os.makedirs(d, exist_ok=True)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--spots", required=True)
    ap.add_argument("--candidates", required=True)
    ap.add_argument("--index", help="index.html (reads CUISINES; with --index-out, adds NIGHT_HOURS lines)")
    ap.add_argument("--index-out")
    ap.add_argument("--out-spots", required=True)
    ap.add_argument("--report", required=True)
    ap.add_argument("--results", help="machine-readable results JSON")
    ap.add_argument("--geocache", default="geocache.json")
    ap.add_argument("--added", default=time.strftime("%Y-%m-%d"))
    ap.add_argument("--offline", action="store_true", help="geocache only, no network")
    ap.add_argument("--allow-soon", action="store_true", help="stage coming-soon spots as soon:true cards")
    a = ap.parse_args()

    raw = open(a.spots, encoding="utf-8").read()
    spots = json.loads(raw)
    index_html = open(a.index, encoding="utf-8").read() if a.index else ""
    enums = load_enums(spots, index_html)
    cand_doc = json.load(open(a.candidates, encoding="utf-8"))
    cands = cand_doc["candidates"]
    geo = Geocoder(a.geocache, offline=a.offline)
    existing_ids = {s["id"] for s in spots}
    staged, flagged, skipped = [], [], []
    hours_lines = []

    for c in cands:
        name = c["card"]["name"] if "card" in c else c["name"]
        rec = {"name": name, "group": c.get("group", ""), "city": c.get("city", ""), "chain": c.get("chain", False)}
        pubs, kinds = check_sources(c)
        rec.update(publishers=pubs, kinds=kinds, sources=c.get("sources", []), confidence=confidence(pubs, kinds))
        status = c.get("status", "unknown")
        # (4) skip rules that need no network
        if c.get("skip"):
            rec["reason"] = c["skip"]; skipped.append(rec); continue
        adult_text = json.dumps([c.get("card", c).get(k) for k in ("name", "category", "tags", "also", "note")] +
                                [s.get("evidence", "") for s in c.get("sources", [])], ensure_ascii=False)
        if ADULT_RE.search(adult_text):
            rec["reason"] = "adult-venue screen: matched an adult-venue term, needs a human decision (never list adult venues)"
            skipped.append(rec); continue
        if status == "closed":
            rec["reason"] = "closed"; skipped.append(rec); continue
        if status == "soon" and not (a.allow_soon and c["card"].get("soon") is True):
            rec["reason"] = "coming soon - hold"; skipped.append(rec); continue
        if status not in ("open", "soon"):
            rec["reason"] = f"status {status!r} (unverified)"; skipped.append(rec); continue
        if len(pubs) < 2:
            rec["reason"] = f"unverifiable: {len(pubs)} independent source(s)"; skipped.append(rec); continue
        # (2) geocode
        g = None
        if c.get("lat") is not None and c.get("lng") is not None:
            g = {"lat": c["lat"], "lng": c["lng"], "via": c.get("geo_source", "manual"), "match": "", "precision": "manual"}
        else:
            g = geo.lookup(c.get("geocode_address") or c["card"]["address"])
        rec["geo"] = g
        try:
            card = build_card(c, g, a.added)
        except ValueError as e:
            rec["reason"] = f"schema: {e}"; skipped.append(rec); continue
        rec["id"] = card["id"]
        # (3) dedupe against live spots and against this batch
        hits = find_dupes(card, spots + [x["card"] for x in staged])
        dup = [h for h in hits if h[0] == "duplicate"]
        if dup:
            s = dup[0][1]
            rec["reason"] = f"duplicate of {s['id']} ({s['name']}, {s.get('address','')})"; skipped.append(rec); continue
        if card["id"] in existing_ids or any(x["card"]["id"] == card["id"] for x in staged):
            rec["reason"] = f"id collision {card['id']}"; skipped.append(rec); continue
        hours = c.get("hours")
        errs, warns = validate(card, enums, hours)
        if errs:
            rec["reason"] = "schema: " + "; ".join(errs); skipped.append(rec); continue
        rec["warnings"] = warns
        # keep every same-name hit and every same-address hit; for plain proximity keep the 3 nearest
        near = sorted([h for h in hits if h[0] == "nearby" and not (norm_addr(card["address"]) and norm_addr(card["address"]) == norm_addr(h[1].get("address", "")))],
                      key=lambda h: h[2] if h[2] is not None else 1e9)[:3]
        keep = [h for h in hits if h[0] != "nearby" or h not in near and norm_addr(card["address"]) == norm_addr(h[1].get("address", ""))] + near
        rec["related"] = [{"kind": k, "id": s["id"], "name": s["name"], "address": s.get("address", ""),
                           "same_address": bool(norm_addr(card["address"])) and norm_addr(card["address"]) == norm_addr(s.get("address", "")),
                           "meters": round(d) if d is not None else None} for k, s, d in keep]
        rec["card"] = card
        rec["hours"] = hours
        staged.append(rec)
        if rec["related"]:
            flagged.append(rec)
        if hours:
            hours_lines.append(f'  "{card["id"]}": "{hours}"')

    # outputs
    merged = sorted(spots + [r["card"] for r in staged], key=lambda s: s["id"])
    ids = [s["id"] for s in merged]
    assert len(ids) == len(set(ids)), "duplicate ids after merge"
    sorted_in = [s["id"] for s in spots] == sorted(s["id"] for s in spots)
    if not sorted_in:
        merged = spots + [r["card"] for r in staged]
    text = json.dumps(merged, ensure_ascii=False)
    if raw.endswith("\n"):
        text += "\n"
    json.loads(text)
    _mk(a.out_spots); open(a.out_spots, "w", encoding="utf-8").write(text)

    if a.index and a.index_out:
        h = index_html
        m = re.search(r"const NIGHT_HOURS = \{.*?\n\};", h, re.S)
        assert m, "NIGHT_HOURS block not found"
        block = m.group(0)
        if hours_lines:
            body = block[:-3].rstrip()
            note = f"  // {a.added} verified-candidates run (tools/verify-candidates): hours from official sites or dated local coverage."
            new_block = body + ",\n" + note + "\n" + ",\n".join(hours_lines) + "\n};"
            h = h.replace(block, new_block, 1)
        if any(ord(ch) > 127 for ch in "\n".join(hours_lines)):
            raise SystemExit("non-ASCII in NIGHT_HOURS lines")
        _mk(a.index_out); open(a.index_out, "w", encoding="utf-8").write(h)

    if a.results:
        json.dump({"staged": staged, "skipped": skipped, "flagged": [r["name"] for r in flagged],
                   "before": len(spots), "after": len(merged)}, open((_mk(a.results), a.results)[1], "w", encoding="utf-8"), indent=1, ensure_ascii=False)
    write_report(a, cand_doc, spots, merged, staged, flagged, skipped)
    geo_missing = [r["name"] for r in staged if "lat" not in r["card"]]
    print(f"staged {len(staged)}, skipped {len(skipped)}, flagged {len(flagged)}; spots {len(spots)} -> {len(merged)}"
          + (f"; no coordinates: {geo_missing}" if geo_missing else ""))

def md(s):
    return str(s).replace("|", "\\|").replace("\n", " ")

def write_report(a, doc, spots, merged, staged, flagged, skipped):
    L = []
    run = doc.get("run", {})
    L.append(f"# Verified-candidates run: {run.get('label', a.added)}")
    L.append("")
    L.append(f"- Generated by `tools/verify-candidates/verify_candidates.py` on {a.added}. Input: `{a.candidates}`.")
    if run.get("notes"):
        for n in run["notes"]:
            L.append(f"- {n}")
    L.append(f"- **spots.json: {len(spots)} -> {len(merged)}** ({len(staged)} staged, {len(skipped)} skipped, {len(flagged)} staged with a related-listing flag).")
    L.append("- This script never commits or pushes. A person reviews the output and pushes it to main, which publishes to GitHub Pages.")
    L.append("")
    L.append("## Staged additions")
    L.append("")
    L.append("| # | Name | City / area | id | Confidence | Sources (publisher, date) | Geocode |")
    L.append("| --- | --- | --- | --- | --- | --- | --- |")
    for i, r in enumerate(staged, 1):
        srcs = "<br>".join(f"[{md(s.get('publisher') or publisher(s))}]({s['url']}){' ' + md(s['date']) if s.get('date') else ''}" for s in r["sources"])
        g = r.get("geo") or {}
        gtxt = f"{g.get('via','none')} ({g.get('precision','')})" if g else "none"
        tags = []
        if r["card"].get("soon"):
            tags.append("**opening soon**")
        if r.get("chain"):
            tags.append("chain, lower priority")
        name = md(r["name"]) + (" (" + ", ".join(tags) + ")" if tags else "")
        L.append(f"| {i} | {name} | {md(r.get('city') or r['card'].get('area',''))} | `{r['card']['id']}` | {r['confidence']} | {srcs} | {gtxt} |")
    L.append("")
    if flagged:
        L.append("## Staged, with a related existing listing (check before merge)")
        L.append("")
        for r in flagged:
            for x in r["related"]:
                where = f"{x['meters']} m away" if x["meters"] is not None else "no coordinates"
                what = {"other-location": "same name, different address (separate location)",
                        "nearby": ("same street address" if x.get("same_address") else "within 100 m") + " (shared building, plaza or food hall; checked it is not a rebrand)"}[x["kind"]]
                L.append(f"- **{md(r['name'])}** vs `{x['id']}` {md(x['name'])} ({md(x['address'])}): {what}, {where}.")
        L.append("")
    warn = [r for r in staged if r.get("warnings")]
    if warn:
        L.append("## Warnings")
        L.append("")
        for r in warn:
            L.append(f"- {md(r['name'])}: {'; '.join(r['warnings'])}")
        L.append("")
    L.append("## Skipped or held")
    L.append("")
    L.append("| Name | Group | Reason | Sources checked |")
    L.append("| --- | --- | --- | --- |")
    for r in skipped:
        srcs = "<br>".join(f"[{md(s.get('publisher') or publisher(s))}]({s['url']})" for s in r["sources"]) or "-"
        L.append(f"| {md(r['name'])} | {md(r.get('group',''))} | {md(r['reason'])} | {srcs} |")
    L.append("")
    L.append("## Card text, for review")
    L.append("")
    for r in staged:
        c = r["card"]
        L.append(f"- **{md(c['name'])}** (`{c['id']}`), {md(c['address'])}. {md(c['note'])}"
                 + (f" Gem: {md(c['gem'])}" if c.get("gem") else "") + (f" Hours for Open tonight: `{r['hours']}`" if r.get("hours") else ""))
    L.append("")
    _mk(a.report); open(a.report, "w", encoding="utf-8").write("\n".join(L) + "\n")

if __name__ == "__main__":
    main()
