import './style.css';
import { openPoiDatabase } from './db/duckdb';
import type { RunQuery } from './db/duckdb';
import { compileFilterToSql, parseQuery } from './db/nlParser';
import type { MapView } from './map/mapView';
import type { ParseResult, Poi, ViewMode } from './types';
import { ControlsPanel, describePoi } from './ui/ControlsPanel';

let runQuery: RunQuery | undefined;
let mapView: MapView | undefined;
let latest = 0;
let unknown: string[] = [];
let pending: ParseResult | undefined;
let results: Poi[] = [];
let mode: ViewMode = 'points';
let selectedId: string | undefined;

const panel = new ControlsPanel(document.querySelector<HTMLElement>('#app')!, {
  onText: (text) => void search(parseQuery(text)),
  onFilter: (filter) => void search({ filter, unknown }),
  onSelect: select,
  onMode: (next) => {
    mode = next;
    drawResults();
  },
});

function drawResults(): void {
  mapView?.show(results, mode, selectedId);
}

function select(poi: Poi): void {
  selectedId = poi.id;
  panel.showSelected(poi);
  drawResults();
  mapView?.flyTo(poi);
}

function setResults(pois: Poi[]): void {
  results = pois;
  selectedId = undefined;
  drawResults();
  mapView?.frame(pois);
}

async function search(parsed: ParseResult): Promise<void> {
  // Staršia odpoveď nesmie prepísať novšiu.
  const request = ++latest;
  unknown = parsed.unknown;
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
    runQuery = await openPoiDatabase();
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
      onSelect: select, onError: fail, describe: describePoi,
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
