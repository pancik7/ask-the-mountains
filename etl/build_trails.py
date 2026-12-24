"""Pripraví značené turistické trasy z OSM do GeoJSON pre mapu.

Použitie:
    python etl/build_trails.py slovakia-latest.osm.pbf --bbox 18.58,48.76,19.34,49.27
"""

import argparse
import json
import math
import os
import sys
from collections import Counter, defaultdict
from pathlib import Path

from osmium.filter import IdFilter, TagFilter
from osmium.osm import NODE, RELATION, WAY

from build_poi import ROOT, to_plane
from check_osm import parse_bbox, read

DEFAULT_OUTPUT = ROOT / "public" / "data" / "sk_fatra_trails.geojson"

# Farby slovenského značenia. Poradie určuje, ako idú súbežné trasy vedľa seba.
COLORS = ("red", "blue", "green", "yellow")
OTHER = "other"
SIMPLIFY_M = 3
COORD_DECIMALS = 5  # približne 1 m


def trail_color(tags):
    """Farba značky z osmc:symbol, inak z colour."""
    symbol = tags.get("osmc:symbol", "").split(":")[0].strip()
    color = symbol or tags.get("colour", "").strip()
    return color if color in COLORS else OTHER


def load_trails(pbf, bbox):
    """Vráti farby ciest, uzly ciest, súradnice uzlov a farby trás zasahujúcich do bboxu."""
    west, south, east, north = bbox
    trails = []
    for rel in read(pbf, RELATION, TagFilter(("route", "hiking"), ("route", "foot"))):
        ways = [m.ref for m in rel.members if m.type == "w"]
        trails.append((trail_color({tag.k: tag.v for tag in rel.tags}), ways))

    wanted = {ref for _, ways in trails for ref in ways}
    ways = {way.id: [n.ref for n in way.nodes] for way in read(pbf, WAY, IdFilter(wanted))}
    node_ids = {ref for refs in ways.values() for ref in refs}
    coords = {
        node.id: (node.location.lon, node.location.lat)
        for node in read(pbf, NODE, IdFilter(node_ids))
        if node.location.valid()
        and west <= node.location.lon <= east and south <= node.location.lat <= north
    }
    inside = {way_id for way_id, refs in ways.items() if any(ref in coords for ref in refs)}

    way_colors = defaultdict(set)
    counts = Counter()
    for color, refs in trails:
        used = inside.intersection(refs)
        counts[color] += bool(used)
        for ref in used:
            way_colors[ref].add(color)
    for colors in way_colors.values():
        # Trasa bez štandardnej farby po značenom chodníku by značku len zdvojila.
        if len(colors) > 1:
            colors.discard(OTHER)
    return way_colors, ways, coords, counts


def clip(refs, coords):
    """Rozdelí cestu na súvislé časti vnútri bboxu."""
    part = []
    for ref in refs:
        if ref in coords:
            part.append(ref)
        else:
            if len(part) > 1:
                yield part
            part = []
    if len(part) > 1:
        yield part


def join(parts):
    """Spojí nadväzujúce cesty s rovnakými značkami, križovatky ostanú rozdelené."""
    ends = defaultdict(list)
    for index, part in enumerate(parts):
        ends[part[0]].append(index)
        ends[part[-1]].append(index)
    unused = set(range(len(parts)))

    def extend(line):
        while len(ends[line[-1]]) == 2:
            following = next((i for i in ends[line[-1]] if i in unused), None)
            if following is None:
                return line
            unused.discard(following)
            part = parts[following]
            line = line + (part[1:] if part[0] == line[-1] else part[-2::-1])
        return line

    for index in range(len(parts)):
        if index in unused:
            unused.discard(index)
            yield extend(extend(list(parts[index]))[::-1])


def simplify(points, lat0):
    """Douglas-Peucker s toleranciou SIMPLIFY_M."""
    plane = [to_plane(*point, lat0) for point in points]
    keep = {0, len(points) - 1}
    stack = [(0, len(points) - 1)]
    while stack:
        first, last = stack.pop()
        (ax, ay), (bx, by) = plane[first], plane[last]
        dx, dy = bx - ax, by - ay
        length2 = dx * dx + dy * dy
        worst, index = SIMPLIFY_M, None
        for i in range(first + 1, last):
            x, y = plane[i]
            t = max(0, min(1, ((x - ax) * dx + (y - ay) * dy) / length2)) if length2 else 0
            distance = math.hypot(x - ax - t * dx, y - ay - t * dy)
            if distance > worst:
                worst, index = distance, i
        if index is not None:
            keep.add(index)
            stack += [(first, index), (index, last)]
    return [points[i] for i in sorted(keep)]


def build_features(way_colors, ways, coords, lat0):
    """Jedna čiara na farbu. o = poradie súbežnej trasy, 0 je stred chodníka."""
    groups = defaultdict(list)
    for way_id in sorted(way_colors):
        groups[tuple(sorted(way_colors[way_id], key=(*COLORS, OTHER).index))].extend(
            clip(ways[way_id], coords))

    features = []
    for colors, parts in sorted(groups.items()):
        for refs in join(parts):
            line = [coords[ref] for ref in refs]
            # Rovnaký smer čiar drží poradie súbežných farieb aj na susedných úsekoch.
            if line[0] > line[-1]:
                line.reverse()
            line = [[round(lon, COORD_DECIMALS), round(lat, COORD_DECIMALS)]
                    for lon, lat in simplify(line, lat0)]
            for index, color in enumerate(colors):
                features.append({
                    "type": "Feature",
                    "properties": {"c": color, "o": index - (len(colors) - 1) / 2},
                    "geometry": {"type": "LineString", "coordinates": line},
                })
    return features


def validate(features, bbox):
    west, south, east, north = bbox
    margin = 10**-COORD_DECIMALS
    points = [p for f in features for p in f["geometry"]["coordinates"]]
    checks = {
        "žiadne trasy": not features,
        "chýba štandardná farba": not set(COLORS) <= {f["properties"]["c"] for f in features},
        "čiara s menej ako 2 bodmi": any(len(f["geometry"]["coordinates"]) < 2 for f in features),
        "súradnice mimo bboxu": any(
            not (west - margin <= lon <= east + margin and south - margin <= lat <= north + margin)
            for lon, lat in points),
    }
    failed = [name for name, bad in checks.items() if bad]
    if failed:
        sys.exit("Chyba: kontroly neprešli, GeoJSON nebol zapísaný: " + ", ".join(failed))
    print(f"Kontroly: {len(checks)} z {len(checks)} v poriadku")


def main():
    # Konzola Windows môže používať kódovanie bez slovenskej diakritiky.
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")

    parser = argparse.ArgumentParser(description="Pripraví turistické trasy z OSM do GeoJSON.")
    parser.add_argument("pbf", type=Path, help="cesta k .osm.pbf")
    parser.add_argument("--bbox", type=parse_bbox, required=True, metavar="W,S,E,N")
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    args = parser.parse_args()
    if not args.pbf.is_file():
        parser.error(f"súbor neexistuje: {args.pbf}")

    way_colors, ways, coords, counts = load_trails(str(args.pbf), args.bbox)
    print(f"Trasy v bboxe: {sum(counts.values())} "
          f"({', '.join(f'{color} {counts[color]}' for color in (*COLORS, OTHER))})")

    lat0 = (args.bbox[1] + args.bbox[3]) / 2
    features = build_features(way_colors, ways, coords, lat0)
    validate(features, args.bbox)
    before = sum(len(refs) for way_id in way_colors for refs in clip(ways[way_id], coords))
    points = sum(len(f["geometry"]["coordinates"]) for f in features)
    print(f"Chodníky: {len(way_colors)} ciest, {before} bodov")
    print(f"Čiary: {len(features)}, {points} bodov")

    args.output.parent.mkdir(parents=True, exist_ok=True)
    part = args.output.with_suffix(".part")
    collection = {"type": "FeatureCollection", "features": features}
    part.write_text(json.dumps(collection, separators=(",", ":")), encoding="utf-8")
    os.replace(part, args.output)
    print(f"Zapísané: {args.output} ({args.output.stat().st_size / 1024:.0f} kB)")


if __name__ == "__main__":
    main()
