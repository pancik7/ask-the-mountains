import './style.css';
import { DatabaseCrash, openPoiDatabase } from './db/duckdb';
import type { RunQuery } from './db/duckdb';
import {
  compileFilterToSql, findPlace, hasConditions, indexNames, indexPlaces, parseQuery, releasesCondition,
} from './db/nlParser';
import type { MapView } from './map/mapView';
import type { ParseResult, Poi, PoiFilter } from './types';
import { ControlsPanel, describePois } from './ui/ControlsPanel';

let runQuery: RunQuery | undefined;
let names = indexNames([]);
let places = indexPlaces([]);
let mapView: MapView | undefined;
let latest = 0;
let unknown: string[] = [];
let pending: ParseResult | undefined;
let results: Poi[] = [];
let selectedId: string | undefined;
const initial = parseQuery('');
let shownFilter = initial.filter;
/** Po štarte, po vypnutí všetkých kategórií a po nepochopenej vete je mapa prázdna. */
let nothingShown = true;
/** Najbližšie výsledky má mapa ukázať celé. Platí, aj keď hľadanie medzitým nahradí novšie. */
let frameNext = false;

/** Či sa filtre líšia najviac radením a počtom. */
function sameConditions(a: PoiFilter, b: PoiFilter): boolean {
  const conditions = (filter: PoiFilter) =>
    compileFilterToSql({ ...filter, sort: 'ele_desc', limit: undefined }).displaySql;
  return conditions(a) === conditions(b);
}

const panel = new ControlsPanel(document.querySelector<HTMLElement>('#app')!, {
  onText: (text) => {
    const parsed = parseQuery(text, names, places);
    if (parsed.unknown.length && !hasConditions(parsed.filter)) {
      showNothing(parsed, 'Otázke som nerozumel, preto nič nehľadám. Skús napríklad „chaty nad 1000 m“.');
      return;
    }
    frameNext = true;
    void search(parsed);
  },
  // Pri zmene štítkov ostáva pohľad na mieste, presunie ho len pridané územie, nový názov alebo iné miesto.
  onFilter: (filter) => {
    // Prázdna mapa sa nesmie zaplniť len zmenou radenia alebo počtu, ani zrušením podmienky.
    if (nothingShown && !filter.categories.length
      && (!hasConditions(filter) || sameConditions(filter, shownFilter) || releasesCondition(shownFilter, filter))) {
      showNothing({ filter, unknown });
      return;
    }
    if (filter.regions.some((region) => !shownFilter.regions.includes(region))) frameNext = true;
    if (filter.name && filter.name !== shownFilter.name) frameNext = true;
    if (filter.near && filter.near.name !== shownFilter.near?.name) frameNext = true;
    void search({ filter, unknown });
  },
  onNoCategory: (filter) => showNothing({ filter, unknown }),
  findPlace: (text) => findPlace(text, places),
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

/** Vyčistí mapu aj zoznam bez hľadania, pohľad ostane na mieste. */
function showNothing(parsed: ParseResult, error = ''): void {
  latest++;
  pending = undefined;
  nothingShown = true;
  unknown = parsed.unknown;
  shownFilter = parsed.filter;
  panel.showInterpretation(parsed);
  panel.clearResults();
  setResults([]);
  // Počas načítavania ostane viditeľný jeho stav.
  if (runQuery) panel.setStatus(error, error !== '');
}

async function search(parsed: ParseResult): Promise<void> {
  // Staršia odpoveď nesmie prepísať novšiu.
  const request = ++latest;
  nothingShown = false;
  unknown = parsed.unknown;
  shownFilter = parsed.filter;
  const query = compileFilterToSql(parsed.filter);
  panel.showInterpretation(parsed);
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
    panel.setStatus(error instanceof DatabaseCrash
      ? 'Databáza prestala fungovať. Obnov stránku.' : 'Dotaz zlyhal. Skús ho upraviť.', true);
  }
}

async function startDatabase(): Promise<void> {
  try {
    const database = await openPoiDatabase();
    runQuery = database.runQuery;
    names = indexNames(database.names);
    places = indexPlaces(database.places);
    panel.setReady(true);
    panel.setStatus('');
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
      onSelect: select, onError: fail, onRecovered: () => panel.clearMapNotice(), describe: describePois,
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

panel.setReady(false);
panel.showInterpretation(initial);
panel.setStatus('Načítavam databázu, pri prvom spustení to môže chvíľu trvať…');
void startDatabase();
void startMap();
