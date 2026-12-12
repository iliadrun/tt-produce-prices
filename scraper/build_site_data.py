"""Compile data/ into the compact JSON files the website loads.

Produces:
  site/data/summary.json — the latest day's market board. Small; fetched on
      every page load.
  site/data/history.json — per-commodity price series (monthly averages
      2006+, daily prices June 2026+). Larger; the site fetches it lazily
      the first time a visitor opens a chart.

Rules learned from verifying the source data:
  - price_change is only emitted when BOTH days' prices exist; NAMIS
    computes a change cell even when a commodity stopped trading, which
    would otherwise show phantom moves like -350.
  - Earlier quotes are shown separately and never qualify as current deals.
  - History series are keyed by the daily report's commodity_id, bridged
    across the two sources' spellings via data/commodity_aliases.json.
  - Retail survey prices (data/retail/, monthly) are attached per commodity
    as the compact "in shops and markets" figures, bridged by base name via
    data/retail_aliases.json. See retail_summary() for the comparison rules
    that keep wholesale-vs-retail honest.
"""

import json
import re
from datetime import datetime, timezone
from pathlib import Path

PROJECT_DIR = Path(__file__).resolve().parents[1]
DATA_DIR = PROJECT_DIR / "data"
SITE_DATA_DIR = PROJECT_DIR / "site" / "data"


def load(path):
    return json.loads(path.read_text(encoding="utf-8"))


def percentile(sorted_vals, q):
    """Linear-interpolated percentile of an ascending list, q in [0, 1]."""
    pos = q * (len(sorted_vals) - 1)
    lo = int(pos)
    hi = min(lo + 1, len(sorted_vals) - 1)
    return sorted_vals[lo] + (sorted_vals[hi] - sorted_vals[lo]) * (pos - lo)


def price_band(price, monthly, report_date):
    """Compare a posted price with the same 12 completed months as the 1Y chart."""
    if price is None:
        return None, None, None
    report_month = month_index(report_date)
    recent = {}
    for key, value in monthly.items():
        age = report_month - month_index(key)
        if 1 <= age <= 12 and value is not None:
            recent[age] = value
    # At least six observations, including one in the most recent six months.
    if len(recent) < 6 or min(recent) > 6:
        return None, None, None
    vals = sorted(recent.values())
    # Repeated prices can put the median at either quartile. An exact
    # match for the median is still a typical price.
    middle = percentile(vals, 0.5)
    if price < middle and price <= percentile(vals, 0.25):
        level = "low"
    elif price > middle and price >= percentile(vals, 0.75):
        level = "high"
    else:
        level = "typical"
    return level, round(vals[0], 2), round(vals[-1], 2)


def change_is_trustworthy(price_previous, prev_recorded, ylow, yhigh):
    """Whether a day-to-day price change is sound enough to show.

    A change is only as trustworthy as the previous price it's measured
    from, and NAMDEVCO's reports are hand-keyed: the "previous price" column
    is occasionally mistyped — e.g. carrot was logged at $45.00/Kg on
    16 Jun 2026 when the previous day's report (and every other report that
    week) had it at $15.43, fabricating a $29.57 "drop" off a price that
    never happened. We withhold the change — rather than silently correct
    it — in these cases:
      - Nonpositive: zero or negative values cannot be percentage baselines.
      - Contradiction: the stated previous price disagrees with the price
        we ourselves recorded for that same market day.
      - Implausible: with no prior report to check against, the implied
        previous price sits far outside the item's yearly range (½×–2×).
    The current price is always passed through untouched; only the derived
    change is withheld, so the board never shows a move that fights its own
    history. Returns True (trust the change) when there's nothing to judge
    against — we pass NAMDEVCO's data through unless we can prove it wrong."""
    if price_previous <= 0:
        return False
    if prev_recorded is not None:
        return abs(price_previous - prev_recorded) <= 0.01
    if ylow is not None and yhigh is not None:
        return ylow / 2 <= price_previous <= yhigh * 2
    return True


def month_index(date_key):
    """Months since year 0 for a 'YYYY-MM' or 'YYYY-MM-DD' key."""
    return int(date_key[:4]) * 12 + int(date_key[5:7])


def harvest_status(volume_monthly, month):
    """How harvested/abundant an item is in a given calendar month (1-12),
    from its historical wholesale VOLUMES — deliberately NOT price, so a crop
    can be in peak season yet command a premium (sorrel at Christmas: highest
    volume of the year AND a high price). Returns:
      "peak" — among the item's highest-volume months
      "in"   — reliably traded this month, ordinary volume
      "off"  — rarely harvested this month
      None   — no volume history to judge by
    """
    if not volume_monthly:
        return None
    by_m = {m: [] for m in range(1, 13)}
    for key, vol in volume_monthly.items():
        by_m[int(key[5:7])].append(vol)
    years_total = len({key[:4] for key in volume_monthly})
    # "In season" = sold in at least half the tracked years (>=3 to ignore
    # one-off blips), matching how the market actually carries the crop.
    threshold = max(3, years_total * 0.5)
    reliable = [m for m in range(1, 13) if len(by_m[m]) >= threshold]
    if month not in reliable:
        return "off"
    meds = {m: median(by_m[m]) for m in reliable}
    # Peak = top third of the item's own in-season months by typical volume.
    peak_cut = percentile(sorted(meds.values()), 0.67)
    return "peak" if meds[month] >= peak_cut else "in"


# Harvest status x value band -> tier key. Harvest "peak"/"in" both count as
# in-season; an item not trading today is handled separately ("not-at-market").
TIER_BY = {
    ("in", "low"): "peak-steal",
    ("in", "typical"): "in-season",
    ("in", "high"): "in-demand",
    ("off", "low"): "oos-bargain",
    ("off", "typical"): "oos-scarce",
    ("off", "high"): "oos-scarce",
}


def assign_tier(harvest, value, priced):
    """Only items with a price on the report date can be ranked."""
    if not priced:
        return "not-at-market"
    # No volume history -> it's available now, so treat it as in season.
    in_season = harvest in ("in", "peak") or harvest is None
    return TIER_BY[("in" if in_season else "off", value or "typical")]


LB_PER_KG = 2.20462
RETAIL_OUTLETS = ["farmers_markets", "municipal_markets", "vege_marts",
                  "supermarkets"]


def slugify(text):
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")


def median(vals):
    s = sorted(vals)
    mid = len(s) // 2
    return s[mid] if len(s) % 2 else (s[mid - 1] + s[mid]) / 2


def load_retail():
    """The newest retail survey, grouped by wholesale base name."""
    files = sorted((DATA_DIR / "retail").glob("*.json"))
    if not files:
        return None, {}
    retail = load(files[-1])
    aliases = load(DATA_DIR / "retail_aliases.json")["retail_to_wholesale_base"]
    groups = {}
    for item in retail["items"]:
        base = aliases.get(item["base_id"], item["base_id"])
        groups.setdefault(base, []).append(item)
    return retail["survey_month"], groups


def retail_summary(entry, rows):
    """The compact "in shops and markets" figures for one wholesale item.

    Rules from empirically comparing the March 2026 survey against June
    2026 wholesale prices (22 comparable items):
      - Best grade only: pooling grades A/B/C dragged 4 of 22 items below
        the wholesale price, which reads as a bug; grade-A medians fixed
        all 4 (typical markup ~1.4x).
      - Converted to per-Kg ONLY when wholesale sells per Kg and retail
        per lb. Other unit pairs (100's vs Each, Bndl. vs a Bundle of
        unknown size) are not comparable — those keep the retail price in
        its own published unit and imply no comparison.
      - When outlet medians disagree more than 3x (sweet pepper spans
        market stalls to supermarket imports), one "about" number is a
        lie — "wide" makes the site show the range instead of the point.
    """
    # Wholesale (Local)/(Imported) variants compare against the matching
    # retail rows only: imported cauliflower retails well above local, and
    # mixing them skews the figure. The survey writes compound varieties
    # ("Imported Green", "Local Dry", "Green Fig Local"), so the match is
    # by word, never by the whole string. Local produce is usually named
    # by its cultivar with no "Local" marker, so for a (Local) item
    # anything not marked imported counts. An (Imported) item with no
    # imported rows gets NO retail figure — showing it local prices would
    # be worse than showing nothing.
    qual = re.search(r"\(([^()]*)\)", entry["name"])
    if qual and qual.group(1).strip().lower() in ("local", "imported"):
        wanted = qual.group(1).strip().lower()

        def variety_words(r):
            return re.split(r"[^a-z]+", (r["variety"] or "").lower())

        if wanted == "imported":
            rows = [r for r in rows if "imported" in variety_words(r)]
        else:
            explicit = [r for r in rows if "local" in variety_words(r)]
            rows = explicit or [r for r in rows
                                if "imported" not in variety_words(r)]
        if not rows:
            return None

    lb_rows = [r for r in rows if r["unit"].lower() == "lb"]
    if entry["unit"] == "Kg" and lb_rows:
        chosen, kind, unit, factor = lb_rows, "kg", None, LB_PER_KG
    else:
        counts = {}
        for r in rows:
            counts[r["unit"]] = counts.get(r["unit"], 0) + 1
        unit = max(counts, key=lambda u: counts[u])
        chosen = [r for r in rows if r["unit"] == unit]
        kind, factor = "native", 1.0

    graded = [r for r in chosen if (r["grade"] or "").strip().upper() == "A"]
    chosen = graded or chosen

    def values(key):
        return [r["prices"][key] for r in chosen
                if isinstance(r["prices"][key], (int, float))
                and r["prices"][key] > 0]

    vals = values("all_retail")
    if not vals:
        return None
    result = {"kind": kind, "price": round(median(vals) * factor, 2)}
    if kind == "native":
        result["unit"] = unit

    outlet_medians = {}
    for key in RETAIL_OUTLETS:
        ov = values(key)
        if ov:
            outlet_medians[key] = median(ov) * factor
    if len(outlet_medians) >= 2:
        cheap = min(outlet_medians, key=lambda k: outlet_medians[k])
        dear = max(outlet_medians, key=lambda k: outlet_medians[k])
        if outlet_medians[dear] > outlet_medians[cheap]:
            result["cheap"] = {"at": cheap, "price": round(outlet_medians[cheap], 2)}
            result["dear"] = {"at": dear, "price": round(outlet_medians[dear], 2)}
            if outlet_medians[dear] / outlet_medians[cheap] > 3:
                result["wide"] = True
    return result


def main():
    daily_files = sorted((DATA_DIR / "daily").glob("*.json"))
    if not daily_files:
        raise SystemExit("No daily data found — run fetch_daily.py first")
    dailies = [load(p) for p in daily_files]
    latest = dailies[-1]

    # Most recent traded price per commodity, and the full daily series.
    daily_series = {}   # id -> {date: price}
    last_traded = {}    # id -> {"date": ..., "price": ...}
    for report in dailies:
        for c in report["commodities"]:
            if c["price"] is not None:
                cid = c["commodity_id"]
                daily_series.setdefault(cid, {})[report["report_date"]] = c["price"]
                last_traded[cid] = {"date": report["report_date"], "price": c["price"]}

    # Monthly averages re-keyed to the daily report's ids, loaded before the
    # board is built so each commodity can carry its own past-year context.
    aliases = load(DATA_DIR / "commodity_aliases.json")["history_to_daily"]
    latest_ids = {c["commodity_id"] for c in latest["commodities"]}
    monthly_by_id = {}
    for s in load(DATA_DIR / "history" / "monthly_wholesale_avg.json")["series"]:
        cid = aliases.get(s["commodity_id"], s["commodity_id"])
        if cid in latest_ids:
            monthly_by_id[cid] = dict(sorted(s["monthly_avg_price"].items()))

    # Monthly VOLUMES, same bridging — these drive harvest status (when a crop
    # is actually abundant), kept separate from price so the two can disagree.
    volume_by_id = {}
    vol_path = DATA_DIR / "history" / "monthly_wholesale_volume.json"
    if vol_path.exists():
        for s in load(vol_path)["series"]:
            cid = aliases.get(s["commodity_id"], s["commodity_id"])
            if cid in latest_ids:
                volume_by_id[cid] = s["monthly_avg_volume"]
    report_month = int(latest["report_date"][5:7])

    retail_month, retail_groups = load_retail()

    commodities = []
    for c in latest["commodities"]:
        cid = c["commodity_id"]
        entry = {
            "id": cid,
            "name": c["commodity"],
            "category": c["category"],
            "unit": c["unit"],
            "price": c["price"],
            "volume": c["volume"],
            "traded": c["traded"],
        }
        if c["price"] is None and cid in last_traded:
            entry["last_traded"] = last_traded[cid]
        level, ylow, yhigh = price_band(
            c["price"], monthly_by_id.get(cid, {}), latest["report_date"]
        )
        if level is not None:
            entry["year_low"] = ylow
            entry["year_high"] = yhigh
            entry["price_level"] = level
        # Day-to-day change, but only the moves we trust. The change is no
        # more reliable than the previous price it's measured from, and that
        # source column is sometimes mistyped (see change_is_trustworthy). A
        # withheld change is flagged so the front-end can stay neutral rather
        # than imply "no previous price"; today's price is left untouched.
        if c["price"] is not None and c["price_previous"] is not None:
            prev_recorded = daily_series.get(cid, {}).get(latest["previous_date"])
            if change_is_trustworthy(c["price_previous"], prev_recorded, ylow, yhigh):
                entry["price_change"] = round(c["price"] - c["price_previous"], 2)
            else:
                entry["price_change_hidden"] = True
        rows = retail_groups.get(slugify(c["commodity"].split("(")[0]))
        if rows:
            shops = retail_summary(entry, rows)
            if shops:
                entry["retail"] = shops
        # Decoupled signals for the "Best buys" tiers: harvest status from
        # volume (is it abundant now?) and a value band from price (cheap or
        # dear vs its own recent norm). Kept apart on purpose so a peak-harvest
        # crop can still read as premium (sorrel at Christmas).
        harvest = harvest_status(volume_by_id.get(cid, {}), report_month)
        if harvest is not None:
            entry["harvest"] = harvest
        if c["price"] is not None:
            entry["value"] = level or "typical"
        entry["tier"] = assign_tier(harvest, level, c["price"] is not None)
        commodities.append(entry)

    summary = {
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "market": latest["market"],
        "report_date": latest["report_date"],
        "previous_date": latest["previous_date"],
        "currency": latest["currency"],
        # Report order, not alphabetical: the market lists staples (root
        # crops, vegetables) before citrus, which suits shoppers better.
        "categories": list(dict.fromkeys(c["category"] for c in latest["commodities"])),
        "commodities": commodities,
    }
    if retail_month:
        summary["retail_month"] = retail_month

    # History: the monthly series loaded above, plus the daily series.
    history = {cid: {"monthly": monthly} for cid, monthly in monthly_by_id.items()}
    for cid, series in daily_series.items():
        history.setdefault(cid, {})["daily"] = dict(sorted(series.items()))

    SITE_DATA_DIR.mkdir(parents=True, exist_ok=True)
    summary_path = SITE_DATA_DIR / "summary.json"
    history_path = SITE_DATA_DIR / "history.json"
    summary_path.write_text(json.dumps(summary, separators=(",", ":")),
                            encoding="utf-8")
    history_path.write_text(json.dumps(history, separators=(",", ":")),
                            encoding="utf-8")

    n_monthly = sum(len(h.get("monthly", {})) for h in history.values())
    n_daily = sum(len(h.get("daily", {})) for h in history.values())
    print(f"summary.json: {latest['report_date']}, "
          f"{len(commodities)} commodities "
          f"({summary_path.stat().st_size // 1024} KB)")
    n_retail = sum(1 for c in commodities if "retail" in c)
    if retail_month:
        print(f"retail: {retail_month} survey attached to "
              f"{n_retail} of {len(commodities)} commodities")
    print(f"history.json: {len(history)} series, {n_monthly} monthly + "
          f"{n_daily} daily points ({history_path.stat().st_size // 1024} KB)")


if __name__ == "__main__":
    main()
