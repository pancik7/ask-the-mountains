import './style.css';
import { openPoiDatabase } from './db/duckdb';
import type { RunQuery } from './db/duckdb';
import { compileFilterToSql, indexNames, parseQuery } from './db/nlParser';
import type { MapView } from './map/mapView';
import type { ParseResult, Poi, PoiFilter } from './types';
import { ControlsPanel, describePois } from './ui/ControlsPanel';

let runQuery: RunQuery | undefined;
let names = indexNames([]);
let mapView: MapView | undefined;
let latest = 0;
let unknown: string[] = [];
let pending: ParseResult | undefined;
let results: Poi[] = [];
let selectedId: string | undefined;
let shownFilter: PoiFilter | undefined;
/** Najbližšie výsledky má mapa ukázať celé. Platí, aj keď hľadanie medzitým nahradí novšie. */
let frameNext = false;

const panel = new ControlsPanel(document.querySelector<HTMLElement>('#app')!, {
  onText: (text) => {
    frameNext = true;
    void search(parseQuery(text, names));
  },
  // Pri zmene štítkov ostáva pohľad na mieste, presunie ho len iné územie alebo nový názov.
  onFilter: (filter) => {
    if (filter.regions.join('+') !== shownFilter?.regions.join('+')) frameNext = true;
    if (filter.name && filter.name !== shownFilter?.name) frameNext = true;
    void search({ filter, unknown });
  },
  onSelect: select,
  onShowAll: () => {
    selectedId = undefined;
    panel.markSelected(undefined);
    drawResults();
    mapView?.frame(results);
  },
});

function drawResults(): void {
  mapView?.show(results, selectedId);
}

function select(poi: Poi): void {
  selectedId = poi.id;
  panel.showSelected(poi);
  drawResults();
  mapView?.flyTo(poi);
}

function setResults(pois: Poi[]): void {
  results = pois;
  const selected = pois.find((poi) => poi.id === selectedId);
  selectedId = selected?.id;
  if (selected) panel.markSelected(selected);
  drawResults();
  if (frameNext && pois.length) mapView?.frame(pois);
  frameNext = false;
}

async function search(parsed: ParseResult): Promise<void> {
  // Staršia odpoveď nesmie prepísať novšiu.
  const request = ++latest;
  unknown = parsed.unknown;
  shownFilter = parsed.filter;
  const query = compileFilterToSql(parsed.filter);
  panel.showInterpretation(parsed, query.displaySql);
  if (!runQuery) {
    pending = parsed;
    return;
  }
  try {
    const pois = await runQuery(query);
    if (request !== latest) return;
    panel.showResults(pois);
    setResults(pois);
  } catch (error) {
    if (request !== latest) return;
    console.error(error);
    panel.clearResults();
    setResults([]);
    panel.setStatus('Dotaz zlyhal. Skús ho upraviť.', true);
  }
}

async function startDatabase(): Promise<void> {
  try {
    const database = await openPoiDatabase();
    runQuery = database.runQuery;
    names = indexNames(database.names);
    panel.setReady(true);
    panel.setStatus('Pripravené. Napíš vetu alebo vyber scenár.');
    // Štítky sa dajú meniť už počas načítavania, vtedy výsledky doplníme teraz.
    if (pending) void search(pending);
  } catch (error) {
    console.error(error);
    panel.setStatus('Databázu sa nepodarilo načítať. Skontroluj pripojenie a obnov stránku.', true);
  }
}

/** Mapa je samostatná, hľadanie funguje aj bez nej. */
async function startMap(): Promise<void> {
  const fail = () => panel.setMapNotice('Mapu alebo jej časť sa nepodarilo načítať. Hľadanie funguje ďalej.');
  try {
    const { MapView } = await import('./map/mapView');
    mapView = new MapView(panel.mapElement, panel.panelElement, {
      onSelect: select, onError: fail, describe: describePois,
    });
    if (results.length) {
      drawResults();
      mapView.frame(results);
    }
  } catch (error) {
    console.error(error);
    fail();
  }
}

const initial = parseQuery('');
panel.setReady(false);
panel.showInterpretation(initial, compileFilterToSql(initial.filter).displaySql);
panel.setStatus('Načítavam databázu, pri prvom spustení to môže chvíľu trvať…');
void startDatabase();
void startMap();
