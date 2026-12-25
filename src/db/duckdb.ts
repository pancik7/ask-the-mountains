import * as duckdb from '@duckdb/duckdb-wasm';
import workerUrl from '@duckdb/duckdb-wasm/dist/duckdb-browser-eh.worker.js?url';
import wasmUrl from '@duckdb/duckdb-wasm/dist/duckdb-eh.wasm?url';
import type { CompiledQuery, Place, Poi } from '../types';

const publicUrl = (path: string) => new URL(import.meta.env.BASE_URL + path, document.baseURI).href;

export type RunQuery = (query: CompiledQuery) => Promise<Poi[]>;

export interface PoiDatabase {
  runQuery: RunQuery;
  /** Všetky názvy v dátach. */
  names: string[];
  /** Obce a pomenované body, v ktorých okolí sa dá hľadať. */
  places: Place[];
}

/** Worker s databázou spadol, pomôže len obnovenie stránky. */
export class DatabaseCrash extends Error {}

/** Spustí DuckDB vo workeri, načíta Parquet a vráti funkciu na dotazy nad `poi`. */
export async function openPoiDatabase(): Promise<PoiDatabase> {
  const worker = new Worker(workerUrl);
  // DuckDB pád workera len vypíše a jeho sľuby ostanú navždy nevybavené.
  const crashed = new Promise<never>((_, reject) => {
    worker.addEventListener('error', (event) => reject(new DatabaseCrash(`DuckDB zlyhala: ${event.message}`)));
  });
  // Pád medzi dotazmi ohlási až ďalší dotaz.
  crashed.catch(() => {});
  const database = await Promise.race([startDatabase(worker), crashed]);
  return { ...database, runQuery: (query) => Promise.race([database.runQuery(query), crashed]) };
}

async function startDatabase(worker: Worker): Promise<PoiDatabase> {
  const [response, settlements, db] = await Promise.all([
    fetch(publicUrl('data/sk_fatra_poi.parquet')),
    fetch(publicUrl('data/sk_fatra_places.json')),
    (async () => {
      const instance = new duckdb.AsyncDuckDB(new duckdb.VoidLogger(), worker);
      await instance.instantiate(wasmUrl);
      return instance;
    })(),
  ]);
  for (const { ok, status } of [response, settlements]) {
    if (!ok) throw new Error(`Dáta sa nepodarilo načítať (HTTP ${status}).`);
  }

  await db.registerFileBuffer('poi.parquet', new Uint8Array(await response.arrayBuffer()));
  const connection = await db.connect();
  // Rozšírenie je v public/duckdb/<verzia DuckDB>/wasm_eh/, pri zmene verzie ho treba vymeniť.
  await connection.query(`SET custom_extension_repository = '${publicUrl('duckdb').replace(/'/g, "''")}'`);
  await connection.query('LOAD parquet');
  await connection.query(`CREATE VIEW poi AS SELECT * FROM 'poi.parquet'`);

  const named = await connection.query('SELECT name, category, lon, lat FROM poi WHERE name IS NOT NULL');
  const points = named.toArray().map((row) => row.toJSON() as Pick<Poi, 'category' | 'lon' | 'lat'> & { name: string });
  const names = [...new Set(points.map((point) => point.name))];
  const places: Place[] = [
    ...(await settlements.json() as Omit<Place, 'settlement'>[]).map((place) => ({ ...place, settlement: true })),
    ...points.map(({ name, category, lon, lat }) =>
      ({ name, lon, lat, settlement: false, guidepost: category === 'guidepost' })),
  ];

  const runQuery: RunQuery = async ({ sql, params }) => {
    const statement = await connection.prepare(sql);
    try {
      const table = await statement.query(...params);
      return table.toArray().map((row) => row.toJSON() as Poi);
    } finally {
      await statement.close();
    }
  };
  return { runQuery, names, places };
}
