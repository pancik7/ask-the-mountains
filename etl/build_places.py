"""Pripraví obce a osady z OSM do JSON pre hľadanie podľa miesta.

Použitie:
    python etl/build_places.py slovakia-latest.osm.pbf --bbox 18.58,48.76,19.34,49.27
"""

import argparse
import json
import os
import sys
from collections import Counter
from pathlib import Path

from osmium.filter import TagFilter
from osmium.osm import NODE

from build_poi import ROOT
from check_osm import parse_bbox, read

DEFAULT_OUTPUT = ROOT / "public" / "data" / "sk_fatra_places.json"
KINDS = ("city", "town", "village", "hamlet")
COORD_DECIMALS = 5  # približne 1 m


def load_places(pbf, bbox):
    west, south, east, north = bbox
    places = []
    unnamed = 0
    for node in read(pbf, NODE, TagFilter(*(("place", kind) for kind in KINDS))):
        lon, lat = node.location.lon, node.location.lat
        if not (west <= lon <= east and south <= lat <= north):
            continue
        name = node.tags.get("name", "").strip()
        if not name:
            unnamed += 1
            continue
        places.append({"name": name, "kind": node.tags["place"],
                       "lon": round(lon, COORD_DECIMALS), "lat": round(lat, COORD_DECIMALS)})
    print(f"Bez názvu, vynechané: {unnamed}")
    return sorted(places, key=lambda place: (place["name"], place["lon"], place["lat"]))


def main():
    # Konzola Windows môže používať kódovanie bez slovenskej diakritiky.
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")

    parser = argparse.ArgumentParser(description="Pripraví obce a osady z OSM do JSON.")
    parser.add_argument("pbf", type=Path, help="cesta k .osm.pbf")
    parser.add_argument("--bbox", type=parse_bbox, required=True, metavar="W,S,E,N")
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    args = parser.parse_args()
    if not args.pbf.is_file():
        parser.error(f"súbor neexistuje: {args.pbf}")

    places = load_places(str(args.pbf), args.bbox)
    if not places:
        sys.exit("Chyba: v bboxe nie sú žiadne obce, JSON nebol zapísaný.")
    counts = Counter(place["kind"] for place in places)
    print(f"Obce a osady: {len(places)} ({', '.join(f'{kind} {counts[kind]}' for kind in KINDS)})")
    repeated = sorted(name for name, n in Counter(place["name"] for place in places).items() if n > 1)
    print(f"Rovnaké názvy: {', '.join(repeated) or 'žiadne'}")

    args.output.parent.mkdir(parents=True, exist_ok=True)
    part = args.output.with_suffix(".part")
    part.write_text(json.dumps(places, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    os.replace(part, args.output)
    print(f"Zapísané: {args.output} ({args.output.stat().st_size / 1024:.0f} kB)")


if __name__ == "__main__":
    main()
