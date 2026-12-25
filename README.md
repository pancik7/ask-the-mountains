# ask-the-mountains

## Inštalácia závislostí (Python)

Spúšťaj v koreňovom priečinku repa. Overené s Pythonom 3.13 na Windows.

**Windows (PowerShell)**

```powershell
python -m venv .venv
.\.venv\Scripts\python -m pip install -r requirements.txt
```

**Linux / macOS**

```bash
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
```

Závislosti sa nainštalujú len do priečinka `.venv` v tomto repe.

## Príprava dát (ETL)

1. Stiahni [slovakia-latest.osm.pbf](https://download.geofabrik.de/europe/slovakia-latest.osm.pbf) do koreňového priečinka repa.
2. Spusti (na Linuxe a macOS použi `.venv/bin/python`):

```powershell
.\.venv\Scripts\python etl/build_poi.py slovakia-latest.osm.pbf --bbox 18.58,48.76,19.34,49.27
```

Výstupom je `public/data/sk_fatra_poi.parquet` a smerovníky pre podklad mapy `public/data/sk_fatra_guideposts.geojson`. Dlaždice výšok sa ukladajú do `.cache/`, takže sa pri ďalšom spustení nesťahujú znova.

Turistické trasy pre mapu pripraví druhý skript, výstupom je `public/data/sk_fatra_trails.geojson`:

```powershell
.\.venv\Scripts\python etl/build_trails.py slovakia-latest.osm.pbf --bbox 18.58,48.76,19.34,49.27
```

Hranicu územia pripraví `etl/build_area.py`, výstupom je `public/data/sk_fatra_area.geojson`:

```powershell
.\.venv\Scripts\python etl/build_area.py slovakia-latest.osm.pbf
```

Obce a osady pre hľadanie podľa miesta pripraví `etl/build_places.py`, výstupom je `public/data/sk_fatra_places.json`:

```powershell
.\.venv\Scripts\python etl/build_places.py slovakia-latest.osm.pbf --bbox 18.58,48.76,19.34,49.27
```

Po obnove dát prepíš dátum `OSM_DATA_DATE` v `src/map/config.ts`, appka ho ukazuje pri zdrojoch. Je to stav dát z hlavičky PBF (`osmosis_replication_timestamp`), nie deň stiahnutia.

Kvalitu vstupných OSM dát vypíše `etl/check_osm.py` s rovnakými argumentmi.

## Spustenie appky

Potrebuješ Node.js 20.19 alebo novší v rade 20, prípadne 22.12 a novší.

```bash
npm install
npm run dev
```

- `npm run build` pripraví statickú appku do `dist/`

## Zdroje dát a atribúcie

- Body záujmu, obce, turistické trasy a hranice regiónov: © [prispievatelia OpenStreetMap](https://www.openstreetmap.org/copyright), licencia ODbL, export [Geofabrik](https://download.geofabrik.de/europe/slovakia.html)
- Výšky: [Mapterhorn](https://mapterhorn.com/attribution), zdroj DMR 5.0 © ÚGKK SR, licencia [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)
- Podkladová mapa: [OpenFreeMap](https://openfreemap.org/) © [OpenMapTiles](https://openmaptiles.org/), dáta © [prispievatelia OpenStreetMap](https://www.openstreetmap.org/copyright)
- Ikony: [Material Symbols](https://github.com/google/material-design-icons) od Google, licencia [Apache 2.0](src/icons/LICENSE)
