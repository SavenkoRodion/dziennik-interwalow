"""Print a private, local summary of a Dziennik interwałów JSON backup."""

import argparse
from collections import Counter
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
from statistics import median
import sys


HOUR_MS = 3_600_000
LONG_INTERVAL_MS = 8 * HOUR_MS
ACTIONS = {
    "stop": "stop", "edit": "edycja", "delete": "usunięcie",
    "copy": "kopia", "restore": "przywrócenie", "update": "aktualizacja",
}
ERRORS = {
    "state_write": "zapis", "clipboard": "schowek",
    "sw_register": "rejestracja PWA", "future_schema": "nowszy schemat",
}
MODES = {"standalone": "PWA", "browser": "karta", "other": "inny"}
USAGE_COUNTERS = ["opens", "resumes", *ACTIONS.keys(), *ERRORS.keys(), *MODES.keys()]


def integer(value):
    return type(value) is int


def nonnegative_integer(value):
    return integer(value) and value >= 0


def valid_day(value):
    if not isinstance(value, str) or len(value) != 10:
        return False
    try:
        return datetime.strptime(value, "%Y-%m-%d").strftime("%Y-%m-%d") == value
    except ValueError:
        return False


def event_date(event):
    offset = event.get("offset")
    at = event.get("at")
    if not integer(at) or not integer(offset) or abs(offset) >= 1440:
        return None
    try:
        return datetime.fromtimestamp(at / 1000, timezone(timedelta(minutes=offset)))
    except (ValueError, OverflowError, OSError):
        return None


def ratio(count, total):
    return f"{count}/{total} ({count / total:.1%})" if total else "0/0 (brak próby)"


def labels_text(counts, labels):
    return ", ".join(f"{label} {counts.get(key, 0)}" for key, label in labels.items())


def breakdown(records, labels):
    counts = Counter(event.get("kind") for event in records if isinstance(event.get("kind"), str))
    return labels_text(counts, labels)


def median_text(values, formatted):
    return f"{formatted(median(values))} (n={len(values)})" if values else "brak (n=0)"


def report(data):
    source_events = data.get("events", [])
    seen = set()
    notes = []
    errors = []
    legacy_visible = []
    legacy_actions = []
    usage = {}
    dates = set()
    for event in source_events if isinstance(source_events, list) else []:
        if not isinstance(event, dict):
            continue
        kind = event.get("type")
        ident = event.get("id")
        if not isinstance(ident, str) or ident in seen:
            continue
        if kind == "usage":
            day = event.get("day")
            if not valid_day(day) or not integer(event.get("offset")) or abs(event["offset"]) >= 1440:
                continue
            if not event.get("id", "").startswith("usage:") or not event["id"].endswith(":" + day):
                continue
            if not all(nonnegative_integer(event.get(key)) for key in USAGE_COUNTERS):
                continue
            seen.add(ident)
            counts = {key: event[key] for key in USAGE_COUNTERS}
            previous = usage.get(ident)
            if previous:
                counts = {key: max(previous["counts"][key], counts[key]) for key in USAGE_COUNTERS}
            usage[ident] = {"day": day, "counts": counts}
            dates.add(day)
            continue
        moment = event_date(event)
        if moment is None or kind not in ("visible", "note", "action", "error"):
            continue
        if kind == "note":
            if not nonnegative_integer(event.get("chars")) or event.get("end") not in ("done", "replaced", "hidden", "pending"):
                continue
            notes.append((event, moment))
        elif kind == "visible":
            if event.get("kind") not in ("open", "resume") or event.get("mode") not in MODES:
                continue
            legacy_visible.append((event, moment))
        elif kind == "action":
            if event.get("kind") not in ACTIONS:
                continue
            legacy_actions.append((event, moment))
        else:
            if event.get("kind") not in ERRORS:
                continue
            errors.append((event, moment))
        seen.add(ident)
        dates.add(moment.date().isoformat())

    interval = f"{min(dates)} – {max(dates)}" if dates else "brak"
    print(f"Zakres zdarzeń {interval} | zdarzenia {len(seen)} | dni z obserwacją {len(dates)}")

    complete = [event for event, _ in notes if event.get("end") in ("done", "replaced")]
    lengths = [event["chars"] for event in complete if nonnegative_integer(event.get("chars"))]
    timed = [event for event in complete if integer(event.get("firstMs")) and
             integer(event.get("lastMs")) and 0 <= event["firstMs"] <= event["lastMs"]]
    first = median_text([event["firstMs"] for event in timed], lambda value: f"{value / 1000:.2f} s")
    last = median_text([event["lastMs"] for event in timed], lambda value: f"{value / 1000:.2f} s")
    size = median_text(lengths, lambda value: f"{value:g} znaków")
    print(f"1. Notatki ({len(complete)}/{len(notes)} domkniętych) — mediany do pierwszej zmiany {first}, do ostatniej {last}.")
    nonempty = median_text([length for length in lengths if length], lambda value: f"{value:g} znaków")
    print(f"   Puste {ratio(lengths.count(0), len(lengths))}, długość wszystkich {size}, niepustych {nonempty}.")

    usage_rows = list(usage.values())
    visible_kinds = Counter(event.get("kind") for event, _ in legacy_visible)
    opens = visible_kinds["open"] + sum(row["counts"]["opens"] for row in usage_rows)
    resumes = visible_kinds["resume"] + sum(row["counts"]["resumes"] for row in usage_rows)
    print(f"2. Widoczność — otwarcia {opens}, powroty {resumes} (n={opens + resumes}).")
    if legacy_visible:
        by_hour = Counter(moment.hour for _, moment in legacy_visible)
        hours = ", ".join(f"{hour:02d}={by_hour[hour]}" for hour in sorted(by_hour)) or "brak"
        print(f"   Godziny lokalne (00–23) {hours}.")
    if usage_rows:
        by_day = {}
        for row in usage_rows:
            daily = by_day.setdefault(row["day"], [0, 0])
            daily[0] += row["counts"]["opens"]
            daily[1] += row["counts"]["resumes"]
        days_text = ", ".join(f"{day}=o{by_day[day][0]}/p{by_day[day][1]}" for day in sorted(by_day)[-14:])
        print(f"   Dni (otwarcia/powroty, do 14 ostatnich) {days_text or 'brak'}.")
    # Gaps describe the recorded traces, including note boundary observations.
    traces = sorted(
        [(event["at"], moment) for event, moment in notes] +
        [(event["at"], moment) for event, moment in legacy_visible] +
        [(event["at"], moment) for event, moment in legacy_actions],
        key=lambda item: item[0],
    )
    gaps = [(after - before, start, end)
            for (before, start), (after, end) in zip(traces, traces[1:])]
    gaps = [gap for gap in gaps if gap[0] >= 0]
    long_gaps = [gap for gap in gaps if gap[0] >= HOUR_MS]
    label = "śladami" if legacy_visible or legacy_actions else "notatkami"
    print(f"   Przerwy ≥1 h między {label} {ratio(len(long_gaps), len(gaps))}. Dotknięcia poza zdarzeniami nie są obserwowane.")
    if long_gaps:
        gap, start, end = max(long_gaps, key=lambda item: item[0])
        print(f"   Najdłuższa {gap / HOUR_MS:.1f} h ({start:%d.%m %H:%M} → {end:%d.%m %H:%M}).")

    entries = [entry for entry in data.get("entries", []) if isinstance(entry, dict) and
               integer(entry.get("start")) and integer(entry.get("end")) and 0 <= entry["start"] <= entry["end"]]
    closes = Counter(entry["end"] for entry in entries)
    starts = Counter(entry["start"] for entry in entries)
    current = data.get("current")
    if isinstance(current, dict) and integer(current.get("start")):
        starts[current["start"]] += 1
    inferred = closes + (starts - closes)
    daily = Counter()
    for stamp, count in inferred.items():
        try:
            daily[datetime.fromtimestamp(stamp / 1000).date()] += count
        except (ValueError, OverflowError, OSError):
            continue
    days = sorted(daily)
    days_range = f"{days[0]} – {days[-1]}" if days else "brak"
    daily_text = ", ".join(f"{day:%d.%m}={daily[day]}" for day in days[-14:]) or "brak"
    big = sum(entry["end"] - entry["start"] >= LONG_INTERVAL_MS for entry in entries)
    print(f"3. Granice pomiaru z wpisów — {sum(daily.values())} na {len(days)} dni z granicą ({days_range}, strefa komputera).")
    print(f"   Dziennie, do 14 ostatnich dni z granicą {daily_text}. Obejmuje Stop i wnioskowane starty.")
    ongoing = "brak"
    exported_at = data.get("lastBackupAt")
    if isinstance(current, dict) and integer(current.get("start")):
        ongoing = "trwa"
        if integer(exported_at) and exported_at >= current["start"]:
            hours_running = (exported_at - current["start"]) / HOUR_MS
            ongoing = f"{hours_running:.1f} h w chwili kopii"
    print(f"   Ukończone ≥8 h {ratio(big, len(entries))}. Bieżący pomiar {ongoing}.")

    action_counts = Counter(event.get("kind") for event, _ in legacy_actions)
    for row in usage_rows:
        for key in ACTIONS:
            action_counts[key] += row["counts"][key]
    print(f"4. Rzadkie akcje (n={sum(action_counts.values())}) — {labels_text(action_counts, ACTIONS)}.")
    if errors:
        error_counts = Counter(event.get("kind") for event, _ in errors)
    else:
        error_counts = Counter()
        for row in usage_rows:
            for key in ERRORS:
                error_counts[key] += row["counts"][key]
    print(f"5. Błędy (n={sum(error_counts.values())}) — {labels_text(error_counts, ERRORS)}.")
    mode_counts = Counter(event.get("mode") for event, _ in legacy_visible)
    for row in usage_rows:
        for mode in MODES:
            mode_counts[mode] += row["counts"][mode]
    total_modes = sum(mode_counts.values())
    print("6. Tryb wyświetlania — " + ", ".join(
        f"{label} {ratio(mode_counts[mode], total_modes)}" for mode, label in MODES.items()
    ))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("file", nargs="?", default="-", help="Plik kopii JSON lub - dla stdin.")
    args = parser.parse_args()
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(errors="backslashreplace")
    try:
        raw = (sys.stdin.buffer.read().decode("utf-8-sig") if args.file == "-"
               else Path(args.file).read_text(encoding="utf-8-sig"))
        data = json.loads(raw)
        if not isinstance(data, dict) or not isinstance(data.get("entries"), list):
            raise ValueError
    except (ValueError, OSError):
        parser.exit(2, "Nie można odczytać kopii JSON z listą wpisów.\n")
    report(data)


if __name__ == "__main__":
    main()
