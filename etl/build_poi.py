"""Pripraví POI z OSM do Parquetu pre DuckDB-Wasm.

Použitie:
    python etl/build_poi.py slovakia-latest.osm.pbf --bbox 18.58,48.76,19.34,49.27
"""

import argparse
import json
import math
import os
import re
import sys
import unicodedata
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import duckdb
import requests
from osmium.filter import IdFilter, TagFilter
from osmium.osm import NODE, RELATION, WAY
from PIL import Image

from check_osm import collect, is_closed, parse_bbox, read

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_OUTPUT = ROOT / "public" / "data" / "sk_fatra_poi.parquet"
DEFAULT_GUIDEPOSTS = ROOT / "public" / "data" / "sk_fatra_guideposts.geojson"

# Pri objekte s viacerými tagmi platí prvá zhoda.
CATEGORIES = {
    ("tourism", "alpine_hut"): "hut",
    ("tourism", "wilderness_hut"): "wilderness_hut",
    ("natural", "peak"): "peak",
    ("natural", "saddle"): "saddle",
    ("mountain_pass", "yes"): "saddle",
    ("natural", "spring"): "spring",
    ("amenity", "parking"): "parking",
    ("information", "guidepost"): "guidepost",
}

# Geomorfologické celky, OSM relácie.
REGIONS = {1934497: "Mala Fatra", 1934534: "Velka Fatra", 1934533: "Turiec"}

HUT_MERGE_M = 50
GUIDEPOST_MERGE_M = 100
# Smerovník pri takomto bode sa na mape ukáže len ako štítok na jeho ikone.
GUIDEPOST_HOST_M = 50
GUIDEPOST_SAME_NAME_M = 150
GUIDEPOST_HOSTS = {"peak", "saddle", "hut", "wilderness_hut"}
# Iné hodnoty sa neprenášajú, v appke znamenajú „neuvedené“.
ACCESS_VALUES = ("yes", "permit", "private", "no")
DRINKING_VALUES = ("yes", "conditional", "no")
PARKING_TRAIL_M = 200
PARKING_EXCLUDED_ACCESS = {"private", "customers", "permit", "residents", "bus"}
PARKING_EXCLUDED_TYPES = {"street_side", "lane", "underground", "carports"}

DEM_URL = "https://tiles.mapterhorn.com/{z}/{x}/{y}.webp"
DEM_CACHE = ROOT / ".cache" / "mapterhorn"
DEM_ZOOM = 12
DEM_TILE_PX = 512
OSM_ELE_MAX_DIFF_M = 30
ELE_RANGE_M = (90, 2700)  # Slovensko s malou rezervou

M_PER_DEG_LAT = 111_200


def to_plane(lon, lat, lat0):
    """Lokálna rovina v metroch, vhodná na vzdialenosti v stovkách metrov."""
    return lon * M_PER_DEG_LAT * math.cos(math.radians(lat0)), lat * M_PER_DEG_LAT


def load_pois(pbf, bbox):
    west, south, east, north = bbox

    def describe(obj):
        kind = {"n": "node", "w": "way", "r": "relation"}[obj.type_str()]
        return f"{kind}/{obj.id}", {tag.k: tag.v for tag in obj.tags}

    points, shapes, coords = collect(pbf, tuple(CATEGORIES), describe)
    located = [(info, lon, lat) for info, lon, lat in points]
    skipped = 0
    for info, refs, closed in shapes:
        nodes = [coords[ref] for ref in refs if ref in coords]
        if not closed or len(nodes) != len(refs):
            skipped += 1
            continue
        lons, lats = zip(*nodes)
        located.append((info, (min(lons) + max(lons)) / 2, (min(lats) + max(lats)) / 2))

    pois = []
    for (osm_id, tags), lon, lat in located:
        if west <= lon <= east and south <= lat <= north:
            category = next(c for (k, v), c in CATEGORIES.items() if tags.get(k) == v)
            pois.append({"id": osm_id, "tags": tags, "category": category, "lon": lon, "lat": lat})
    print(f"Neúplné geometrie v celom PBF, vynechané: {skipped}")
    return sorted(pois, key=lambda poi: poi["id"])


def merge_huts(pois, lat0):
    """Zlúči susedné budovy jednej útulne: do 50 m a s rovnakým website."""
    groups = defaultdict(list)
    for poi in pois:
        if poi["category"] == "wilderness_hut" and poi["tags"].get("website"):
            groups[poi["tags"]["website"]].append(poi)

    dropped = set()
    for group in groups.values():
        # Prednosť má budova s názvom, potom nižšie id.
        group.sort(key=lambda poi: ("name" not in poi["tags"], poi["id"]))
        kept = []
        for poi in group:
            here = to_plane(poi["lon"], poi["lat"], lat0)
            if any(math.dist(here, to_plane(k["lon"], k["lat"], lat0)) <= HUT_MERGE_M for k in kept):
                dropped.add(poi["id"])
            else:
                kept.append(poi)
    return [poi for poi in pois if poi["id"] not in dropped]


def keep_guideposts(pois, lat0):
    """Nechá pešie smerovníky s názvom, rovnomenné do 100 m od seba len raz."""
    kept = []
    seen = defaultdict(list)
    for poi in pois:
        if poi["category"] == "guidepost":
            tags = poi["tags"]
            name = tags.get("name", "").strip()
            if not name or not (tags.get("hiking") == "yes" or "KST" in tags.get("operator", "")):
                continue
            here = to_plane(poi["lon"], poi["lat"], lat0)
            if any(math.dist(here, other) <= GUIDEPOST_MERGE_M for other in seen[name]):
                continue
            seen[name].append(here)
        kept.append(poi)
    return kept


def fold_name(name):
    """Názov bez diakritiky a veľkých písmen, na porovnanie."""
    decomposed = unicodedata.normalize("NFD", name.strip().lower())
    return "".join(char for char in decomposed if not unicodedata.combining(char))


def attach_guideposts(pois, lat0):
    """Každému smerovníku nájde najbližší vrchol, sedlo, chatu alebo útulňu do GUIDEPOST_HOST_M, inak rovnomennú do GUIDEPOST_SAME_NAME_M."""
    hosts = [(poi, to_plane(poi["lon"], poi["lat"], lat0)) for poi in pois if poi["category"] in GUIDEPOST_HOSTS]
    marked = set()
    for poi in pois:
        poi["host_id"] = None
        if poi["category"] != "guidepost":
            continue
        here = to_plane(poi["lon"], poi["lat"], lat0)
        name = fold_name(poi["tags"]["name"])
        near = []
        for host, there in hosts:
            distance = math.dist(here, there)
            same_name = fold_name(host["tags"].get("name", "")) == name
            if distance <= (GUIDEPOST_SAME_NAME_M if same_name else GUIDEPOST_HOST_M):
                near.append((distance > GUIDEPOST_HOST_M, distance, host["id"]))
        if near:
            poi["host_id"] = min(near)[2]
            marked.add(poi["host_id"])
    for poi in pois:
        poi["has_guidepost"] = poi["id"] in marked
    print(f"Smerovníky pri inom bode: {sum(p['host_id'] is not None for p in pois)}, označené body: {len(marked)}")


def known_value(poi, key, categories, values):
    """Hodnota tagu len pre dané kategórie a len zo známych hodnôt."""
    value = poi["tags"].get(key)
    return value if poi["category"] in categories and value in values else None


def load_lines(pbf):
    """Vráti úseky hraníc regiónov a turistických trás ako dvojice (lon, lat)."""
    borders = {
        rel.id: [m.ref for m in rel.members if m.type == "w"]
        for rel in read(pbf, RELATION, IdFilter(REGIONS))
    }
    trails = set()
    for rel in read(pbf, RELATION, TagFilter(("route", "hiking"), ("route", "foot"))):
        trails.update(m.ref for m in rel.members if m.type == "w")

    wanted = trails.union(*borders.values())
    ways = {way.id: [n.ref for n in way.nodes] for way in read(pbf, WAY, IdFilter(wanted))}
    node_ids = {ref for refs in ways.values() for ref in refs}
    coords = {
        node.id: (node.location.lon, node.location.lat)
        for node in read(pbf, NODE, IdFilter(node_ids))
        if node.location.valid()
    }

    for rel_id, name in REGIONS.items():
        refs = [ways[ref] for ref in borders.get(rel_id, []) if ref in ways]
        complete = len(refs) == len(borders.get(rel_id, [])) and is_closed(refs)
        if not complete or any(ref not in coords for way in refs for ref in way):
            sys.exit(f"Chyba: hranica regiónu {name} (relation {rel_id}) nie je v PBF úplná.")

    def segments(way_ids):
        for way_id in way_ids:
            line = [coords[ref] for ref in ways.get(way_id, []) if ref in coords]
            yield from zip(line, line[1:])

    return {REGIONS[k]: list(segments(v)) for k, v in borders.items()}, list(segments(trails))


def region_finder(borders):
    """Bod v polygóne párnosťou priesečníkov, úseky sú indexované podľa šírky."""
    def row(lat):
        return math.floor(lat * 200)

    index = {name: defaultdict(list) for name in borders}
    for name, segments in borders.items():
        for a, b in segments:
            for key in range(row(min(a[1], b[1])), row(max(a[1], b[1])) + 1):
                index[name][key].append((a, b))

    def find(lon, lat):
        for name, rows in index.items():
            crossings = sum(
                (a[1] > lat) != (b[1] > lat)
                and lon < (b[0] - a[0]) * (lat - a[1]) / (b[1] - a[1]) + a[0]
                for a, b in rows.get(row(lat), ())
            )
            if crossings % 2:
                return name
        return None

    return find


def trail_checker(trails, lat0):
    """Vráti funkciu, ktorá zistí, či je bod do PARKING_TRAIL_M od trasy."""
    cell = PARKING_TRAIL_M
    grid = defaultdict(list)
    for a, b in trails:
        ax, ay = to_plane(*a, lat0)
        bx, by = to_plane(*b, lat0)
        for i in range(math.floor(min(ax, bx) / cell), math.floor(max(ax, bx) / cell) + 1):
            for j in range(math.floor(min(ay, by) / cell), math.floor(max(ay, by) / cell) + 1):
                grid[i, j].append((ax, ay, bx - ax, by - ay))

    def is_near(lon, lat):
        x, y = to_plane(lon, lat, lat0)
        i, j = math.floor(x / cell), math.floor(y / cell)
        for di in (-1, 0, 1):
            for dj in (-1, 0, 1):
                for ax, ay, dx, dy in grid.get((i + di, j + dj), ()):
                    length2 = dx * dx + dy * dy
                    t = ((x - ax) * dx + (y - ay) * dy) / length2 if length2 else 0
                    t = max(0, min(1, t))
                    if math.hypot(x - ax - t * dx, y - ay - t * dy) <= PARKING_TRAIL_M:
                        return True
        return False

    return is_near


def keep_parking(poi, near_trail):
    tags = poi["tags"]
    return (
        tags.get("access") not in PARKING_EXCLUDED_ACCESS
        and tags.get("parking") not in PARKING_EXCLUDED_TYPES
        and near_trail(poi["lon"], poi["lat"])
    )


def parse_ele(text):
    match = re.fullmatch(r"\s*(\d+(?:[.,]\d+)?)\s*m?\s*", text or "")
    return float(match[1].replace(",", ".")) if match else None


def dem_pixel(lon, lat):
    """Vráti ((x, y) dlaždice, (stĺpec, riadok) pixela) vo Web Mercatore."""
    size = 2**DEM_ZOOM * DEM_TILE_PX
    px = int((lon + 180) / 360 * size)
    py = int((1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * size)
    return (px // DEM_TILE_PX, py // DEM_TILE_PX), (px % DEM_TILE_PX, py % DEM_TILE_PX)


def fetch_tile(tile):
    x, y = tile
    path = DEM_CACHE / str(DEM_ZOOM) / str(x) / f"{y}.webp"
    if not path.exists():
        response = requests.get(DEM_URL.format(z=DEM_ZOOM, x=x, y=y), timeout=30)
        response.raise_for_status()
        path.parent.mkdir(parents=True, exist_ok=True)
        part = path.with_suffix(".part")
        part.write_bytes(response.content)
        os.replace(part, path)
    return path


def sample_dem(positions):
    """Vráti výšky z Mapterhornu (kódovanie Terrarium) v poradí vstupu."""
    pixels = [dem_pixel(lon, lat) for lon, lat in positions]
    tiles = sorted({tile for tile, _ in pixels})
    with ThreadPoolExecutor(4) as pool:
        paths = dict(zip(tiles, pool.map(fetch_tile, tiles)))
    images = {}
    for tile, path in paths.items():
        with Image.open(path) as image:
            images[tile] = image.convert("RGB")
    print(f"Dlaždice výšok: {len(tiles)}")

    result = []
    for tile, pixel in pixels:
        r, g, b = images[tile].getpixel(pixel)
        result.append(r * 256 + g + b / 256 - 32768)
    return result


def add_elevation(pois):
    """Výška z OSM, inak z terénu. Terén nahradí aj výšku OSM s veľkou odchýlkou."""
    replaced = 0
    for poi, dem in zip(pois, sample_dem([(p["lon"], p["lat"]) for p in pois])):
        osm = parse_ele(poi["tags"].get("ele"))
        poi["has_ele"] = osm is not None and abs(osm - dem) <= OSM_ELE_MAX_DIFF_M
        poi["ele_m"] = osm if poi["has_ele"] else round(dem, 1)
        replaced += osm is not None and not poi["has_ele"]
    print(f"Výška z OSM nahradená terénom (rozdiel nad {OSM_ELE_MAX_DIFF_M} m): {replaced}")


def build_table(con, pois, springs):
    rows = {
        "id": ("VARCHAR", [p["id"] for p in pois]),
        "name": ("VARCHAR", [p["tags"].get("name", "").strip() or None for p in pois]),
        "category": ("VARCHAR", [p["category"] for p in pois]),
        "region": ("VARCHAR", [p["region"] for p in pois]),
        "lon": ("DOUBLE", [p["lon"] for p in pois]),
        "lat": ("DOUBLE", [p["lat"] for p in pois]),
        "ele_m": ("DOUBLE", [p["ele_m"] for p in pois]),
        "has_ele": ("BOOLEAN", [p["has_ele"] for p in pois]),
        "access": ("VARCHAR", [
            known_value(p, "access", ("hut", "wilderness_hut"), ACCESS_VALUES) for p in pois]),
        "drinking_water": ("VARCHAR", [
            known_value(p, "drinking_water", ("spring",), DRINKING_VALUES) for p in pois]),
        "host_id": ("VARCHAR", [p["host_id"] for p in pois]),
        "has_guidepost": ("BOOLEAN", [p["has_guidepost"] for p in pois]),
    }
    columns = ", ".join(f"unnest(?::{kind}[]) AS {name}" for name, (kind, _) in rows.items())
    con.execute(f"CREATE TABLE raw AS SELECT {columns}", [values for _, values in rows.values()])
    con.execute(
        "CREATE TABLE springs AS SELECT unnest(?::DOUBLE[]) AS lon, unnest(?::DOUBLE[]) AS lat,"
        " unnest(?::BOOLEAN[]) AS drinking",
        [[s["lon"] for s in springs], [s["lat"] for s in springs],
         [s["tags"].get("drinking_water") == "yes" for s in springs]],
    )
    con.execute("""
        CREATE TABLE poi AS
        WITH pairs AS (
            SELECT raw.id, s.drinking, 2 * 6371008.8 * asin(sqrt(
                pow(sin(radians(s.lat - raw.lat) / 2), 2)
                + cos(radians(raw.lat)) * cos(radians(s.lat))
                * pow(sin(radians(s.lon - raw.lon) / 2), 2)
            )) AS dist_m
            FROM raw CROSS JOIN springs s
        ), water AS (
            SELECT id, min(dist_m) AS dist_m, min(dist_m) FILTER (WHERE drinking) AS drinking_m
            FROM pairs
            GROUP BY id
        )
        SELECT raw.*, round(water.dist_m, 1) AS dist_water_m, round(water.drinking_m, 1) AS dist_drinking_m
        FROM raw LEFT JOIN water USING (id)
        ORDER BY region, category, id
    """)


def validate(con, bbox):
    categories = sorted(set(CATEGORIES.values()))
    regions = sorted(REGIONS.values())
    checks = {
        "tabuľka je prázdna": ("SELECT count(*) = 0 FROM poi", []),
        "duplicitné id": ("SELECT count(*) <> count(DISTINCT id) FROM poi", []),
        "chýbajúca hodnota": (
            "SELECT count(*) > 0 FROM poi WHERE id IS NULL OR lon IS NULL OR lat IS NULL"
            " OR ele_m IS NULL OR has_ele IS NULL OR dist_water_m IS NULL OR dist_drinking_m IS NULL", []),
        "neplatná kategória": (
            "SELECT count(*) > 0 FROM poi WHERE NOT coalesce(list_contains(?, category), false)",
            [categories]),
        "neplatný región": (
            "SELECT count(*) > 0 FROM poi WHERE NOT coalesce(list_contains(?, region), false)",
            [regions]),
        "súradnice mimo bboxu": (
            "SELECT count(*) > 0 FROM poi"
            " WHERE NOT (lon BETWEEN ? AND ? AND lat BETWEEN ? AND ?)",
            [bbox[0], bbox[2], bbox[1], bbox[3]]),
        "smerovník pri neznámom bode": (
            "SELECT count(*) > 0 FROM poi WHERE host_id IS NOT NULL"
            " AND host_id NOT IN (SELECT id FROM poi WHERE has_guidepost)", []),
        "výška mimo rozsahu": (
            "SELECT count(*) > 0 FROM poi WHERE NOT ele_m BETWEEN ? AND ?", list(ELE_RANGE_M)),
    }
    failed = [name for name, (sql, args) in checks.items() if con.execute(sql, args).fetchone()[0]]
    if failed:
        sys.exit("Chyba: kontroly neprešli, Parquet nebol zapísaný: " + ", ".join(failed))
    print(f"Kontroly: {len(checks)} z {len(checks)} v poriadku")


def export(con, output):
    output.parent.mkdir(parents=True, exist_ok=True)
    part = output.with_suffix(".part")
    target = str(part).replace("'", "''")
    con.execute(f"COPY poi TO '{target}' (FORMAT parquet, COMPRESSION zstd)")
    os.replace(part, output)


def export_guideposts(pois, output):
    """Smerovníky pre podkladovú vrstvu mapy."""
    features = [{
        "type": "Feature",
        "properties": {"name": poi["tags"]["name"].strip(), "ele": round(poi["ele_m"])},
        "geometry": {"type": "Point", "coordinates": [round(poi["lon"], 5), round(poi["lat"], 5)]},
    } for poi in pois if poi["category"] == "guidepost"]
    output.parent.mkdir(parents=True, exist_ok=True)
    part = output.with_suffix(".part")
    collection = {"type": "FeatureCollection", "features": features}
    part.write_text(json.dumps(collection, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    os.replace(part, output)
    print(f"Zapísané: {output} ({len(features)} smerovníkov, {output.stat().st_size / 1024:.0f} kB)")


def print_counts(title, pois):
    counts = Counter(poi["category"] for poi in pois)
    print(f"{title}: {len(pois)} ({', '.join(f'{k} {v}' for k, v in sorted(counts.items()))})")


def main():
    # Konzola Windows môže používať kódovanie bez slovenskej diakritiky.
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")

    parser = argparse.ArgumentParser(description="Pripraví POI z OSM do Parquetu.")
    parser.add_argument("pbf", type=Path, help="cesta k .osm.pbf")
    parser.add_argument("--bbox", type=parse_bbox, required=True, metavar="W,S,E,N")
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    parser.add_argument("--guideposts-output", type=Path, default=DEFAULT_GUIDEPOSTS)
    args = parser.parse_args()
    if not args.pbf.is_file():
        parser.error(f"súbor neexistuje: {args.pbf}")

    pbf = str(args.pbf)
    lat0 = (args.bbox[1] + args.bbox[3]) / 2

    pois = load_pois(pbf, args.bbox)
    print_counts("V bboxe", pois)
    pois = merge_huts(pois, lat0)
    print_counts("Po zlúčení útulní", pois)
    pois = keep_guideposts(pois, lat0)
    print_counts("Po výbere smerovníkov", pois)
    springs = [poi for poi in pois if poi["category"] == "spring"]

    borders, trails = load_lines(pbf)
    find_region = region_finder(borders)
    for poi in pois:
        poi["region"] = find_region(poi["lon"], poi["lat"])
    pois = [poi for poi in pois if poi["region"]]
    print_counts("V regiónoch", pois)

    near_trail = trail_checker(trails, lat0)
    pois = [p for p in pois if p["category"] != "parking" or keep_parking(p, near_trail)]
    print_counts("Po filtri parkovísk", pois)

    attach_guideposts(pois, lat0)
    add_elevation(pois)
    con = duckdb.connect()
    build_table(con, pois, springs)
    validate(con, args.bbox)
    export(con, args.output)
    export_guideposts(pois, args.guideposts_output)
    print(f"Zapísané: {args.output} ({args.output.stat().st_size / 1024:.0f} kB)")


if __name__ == "__main__":
    main()
