"""Pripraví vonkajšiu hranicu územia z OSM do GeoJSON pre mapu.

Použitie:
    python etl/build_area.py slovakia-latest.osm.pbf
"""

import argparse
import json
import os
import sys
from collections import Counter, defaultdict
from pathlib import Path

from build_poi import ROOT, load_lines
from build_trails import COORD_DECIMALS, simplify

DEFAULT_OUTPUT = ROOT / "public" / "data" / "sk_fatra_area.geojson"
WORLD = [[-180, -85], [180, -85], [180, 85], [-180, 85], [-180, -85]]


def outline(borders):
    """Úseky spoločné dvom regiónom vypadnú, zvyšok je vonkajšia hranica."""
    counts = Counter(tuple(sorted(segment)) for segments in borders.values() for segment in segments)
    neighbours = defaultdict(list)
    for (a, b), count in counts.items():
        if count == 1:
            neighbours[a].append(b)
            neighbours[b].append(a)
    if any(len(points) != 2 for points in neighbours.values()):
        sys.exit("Chyba: hranice regiónov na seba nenadväzujú.")

    rings = []
    unused = set(neighbours)
    while unused:
        start = min(unused)
        ring, previous, point = [start], None, start
        while True:
            unused.discard(point)
            a, b = neighbours[point]
            previous, point = point, (b if a == previous else a)
            ring.append(point)
            if point == start:
                break
        rings.append(ring)
    return rings


def main():
    # Konzola Windows môže používať kódovanie bez slovenskej diakritiky.
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")

    parser = argparse.ArgumentParser(description="Pripraví hranicu územia z OSM do GeoJSON.")
    parser.add_argument("pbf", type=Path, help="cesta k .osm.pbf")
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    args = parser.parse_args()
    if not args.pbf.is_file():
        parser.error(f"súbor neexistuje: {args.pbf}")

    borders, _ = load_lines(str(args.pbf))
    rings = outline(borders)
    print(f"Uzavreté okruhy: {len(rings)}, bodov: {', '.join(str(len(ring)) for ring in rings)}")
    if len(rings) != 1:
        sys.exit("Chyba: územie nie je jeden súvislý celok, GeoJSON nebol zapísaný.")

    ring = rings[0]
    lat0 = sum(lat for _, lat in ring) / len(ring)
    # Okruh má rovnaký začiatok a koniec, preto sa zjednodušuje po poloviciach.
    half = len(ring) // 2
    line = simplify(ring[: half + 1], lat0) + simplify(ring[half:], lat0)[1:]
    line = [[round(lon, COORD_DECIMALS), round(lat, COORD_DECIMALS)] for lon, lat in line]
    lons, lats = zip(*line)
    print(f"Po zjednodušení: {len(line)} bodov, "
          f"rozsah {min(lons)},{min(lats)},{max(lons)},{max(lats)}")

    def feature(kind, geometry, coordinates):
        return {"type": "Feature", "properties": {"kind": kind},
                "geometry": {"type": geometry, "coordinates": coordinates}}

    collection = {"type": "FeatureCollection", "features": [
        feature("outside", "Polygon", [WORLD, line]),
        feature("border", "LineString", line),
    ]}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    part = args.output.with_suffix(".part")
    part.write_text(json.dumps(collection, separators=(",", ":")), encoding="utf-8")
    os.replace(part, args.output)
    print(f"Zapísané: {args.output} ({args.output.stat().st_size / 1024:.0f} kB)")


if __name__ == "__main__":
    main()
