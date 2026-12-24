"""Kontrola kvality OSM dát pred ETL. Nič nezapisuje, len vypíše tabuľku.

Použitie:
    python etl/check_osm.py slovakia-latest.osm.pbf --bbox 18.58,48.76,19.34,49.27
"""

import argparse
import sys
from collections import Counter
from pathlib import Path

import osmium
from osmium.filter import IdFilter, TagFilter
from osmium.osm import NODE, RELATION, WAY

TAGS = [
    ("natural", "peak"),
    ("tourism", "alpine_hut"),
    ("tourism", "wilderness_hut"),
    ("natural", "spring"),
    ("natural", "saddle"),
    ("mountain_pass", "yes"),
    ("amenity", "parking"),
    ("amenity", "shelter"),
]


def parse_bbox(text):
    try:
        west, south, east, north = (float(part) for part in text.split(","))
    except ValueError:
        raise argparse.ArgumentTypeError("očakávam W,S,E,N, napr. 18.58,48.76,19.34,49.27")
    if not (-180 <= west < east <= 180 and -90 <= south < north <= 90):
        raise argparse.ArgumentTypeError("neplatný rozsah, poradie je W,S,E,N")
    return west, south, east, north


def describe(obj):
    """Vráti (kategórie, má name, má ele). OSM objekt po iterácii zaniká."""
    tags = obj.tags
    return (
        [tag for tag in TAGS if tags.get(tag[0]) == tag[1]],
        bool(tags.get("name", "").strip()),
        bool(tags.get("ele", "").strip()),
    )


def is_closed(ways):
    """Cesty tvoria uzavreté okruhy, ak sa každý koncový uzol opakuje párne."""
    ends = Counter()
    for refs in ways:
        ends.update((refs[0], refs[-1]))
    return bool(ways) and all(count % 2 == 0 for count in ends.values())


def read(pbf, entity, object_filter):
    return osmium.FileProcessor(pbf, entity).with_filter(object_filter)


def collect(pbf, tags=TAGS, describe=describe):
    """Vráti body [(info, lon, lat)], plochy [(info, uzly, uzavretá)] a súradnice."""
    relations = []
    for rel in read(pbf, RELATION, TagFilter(*tags)):
        # Vnútorné okruhy (diery) obálku nemenia.
        members = [m.ref for m in rel.members if m.type == "w" and m.role != "inner"]
        relations.append((describe(rel), members, rel.tags.get("type") == "multipolygon"))

    shapes = []
    for way in read(pbf, WAY, TagFilter(*tags)):
        refs = [node.ref for node in way.nodes]
        shapes.append((describe(way), refs, len(refs) > 3 and refs[0] == refs[-1]))

    member_ids = {ref for _, members, _ in relations for ref in members}
    member_ways = {}
    if member_ids:
        for way in read(pbf, WAY, IdFilter(member_ids)):
            member_ways[way.id] = [node.ref for node in way.nodes]
    for info, members, multipolygon in relations:
        found = [member_ways[ref] for ref in members if member_ways.get(ref)]
        complete = multipolygon and len(found) == len(members) and is_closed(found)
        shapes.append((info, [ref for refs in found for ref in refs], complete))

    points = [
        (describe(node), node.location.lon, node.location.lat)
        for node in read(pbf, NODE, TagFilter(*tags))
        if node.location.valid()
    ]

    coords = {}
    node_ids = {ref for _, refs, _ in shapes for ref in refs}
    if node_ids:
        for node in read(pbf, NODE, IdFilter(node_ids)):
            if node.location.valid():
                coords[node.id] = (node.location.lon, node.location.lat)
    return points, shapes, coords


def summarize(points, shapes, coords, bbox):
    west, south, east, north = bbox
    stats = {tag: Counter() for tag in TAGS}

    def add(info, kind, lon, lat):
        if not (west <= lon <= east and south <= lat <= north):
            return
        categories, has_name, has_ele = info
        for tag in categories:
            stats[tag][kind] += 1
            if kind != "incomplete":
                stats[tag]["no_name"] += not has_name
                stats[tag]["no_ele"] += not has_ele

    for info, lon, lat in points:
        add(info, "points", lon, lat)

    for info, refs, closed in shapes:
        located = [coords[ref] for ref in refs if ref in coords]
        if not located:
            for tag in info[0]:
                stats[tag]["unlocated"] += 1
            continue
        lons, lats = zip(*located)
        complete = closed and len(located) == len(refs)
        add(
            info,
            "areas" if complete else "incomplete",
            (min(lons) + max(lons)) / 2,
            (min(lats) + max(lats)) / 2,
        )
    return stats


def print_table(stats):
    def share(count, total):
        return f"{count} ({100 * count / total:.1f} %)" if total else "-"

    header = ("kategória", "spolu", "body", "plochy", "bez name", "bez ele", "neúplné", "bez polohy*")
    rows = [header]
    for (key, value), s in stats.items():
        total = s["points"] + s["areas"]
        rows.append((
            f"{key}={value}", str(total), str(s["points"]), str(s["areas"]),
            share(s["no_name"], total), share(s["no_ele"], total),
            str(s["incomplete"]), str(s["unlocated"]),
        ))
    widths = [max(len(row[i]) for row in rows) for i in range(len(header))]
    for index, row in enumerate(rows):
        cells = [row[0].ljust(widths[0])]
        cells += [cell.rjust(width) for cell, width in zip(row[1:], widths[1:])]
        print("  ".join(cells))
        if index == 0:
            print("  ".join("-" * width for width in widths))
    print("\nneúplné: neuzavreté cesty a nezložené relácie v bboxe, nie sú v stĺpci spolu")
    print("* objekty bez súradníc v celom PBF, nedajú sa priradiť k bboxu")


def main():
    # Konzola Windows môže používať kódovanie bez slovenskej diakritiky.
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")

    parser = argparse.ArgumentParser(description="Skontroluje OSM objekty v bounding boxe.")
    parser.add_argument("pbf", type=Path, help="cesta k .osm.pbf")
    parser.add_argument("--bbox", type=parse_bbox, required=True, metavar="W,S,E,N")
    args = parser.parse_args()
    if not args.pbf.is_file():
        parser.error(f"súbor neexistuje: {args.pbf}")

    print_table(summarize(*collect(str(args.pbf)), args.bbox))


if __name__ == "__main__":
    main()
