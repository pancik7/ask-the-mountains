import './style.css';
import { openPoiDatabase } from './db/duckdb';
import type { RunQuery } from './db/duckdb';
import { compileFilterToSql, parseQuery } from './db/nlParser';
import type { ParseResult } from './types';
import { ControlsPanel } from './ui/ControlsPanel';

let runQuery: RunQuery | undefined;
let latest = 0;
let unknown: string[] = [];
let pending: ParseResult | undefined;

const panel = new ControlsPanel(document.querySelector<HTMLElement>('#app')!, {
  onText: (text) => void search(parseQuery(text)),
  onFilter: (filter) => void search({ filter, unknown }),
});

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
    if (request === latest) panel.showResults(pois);
  } catch (error) {
    if (request !== latest) return;
    console.error(error);
    panel.clearResults();
    panel.setStatus('Dotaz zlyhal. Skús ho upraviť.', true);
  }
}

async function start(): Promise<void> {
  const initial = parseQuery('');
  panel.setReady(false);
  panel.showInterpretation(initial, compileFilterToSql(initial.filter).displaySql);
  panel.setStatus('Načítavam databázu, pri prvom spustení to môže chvíľu trvať…');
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

void start();
