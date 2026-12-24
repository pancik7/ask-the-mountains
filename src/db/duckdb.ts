import * as duckdb from '@duckdb/duckdb-wasm';
import workerUrl from '@duckdb/duckdb-wasm/dist/duckdb-browser-eh.worker.js?url';
import wasmUrl from '@duckdb/duckdb-wasm/dist/duckdb-eh.wasm?url';
import type { CompiledQuery, Poi } from '../types';

const publicUrl = (path: string) => new URL(import.meta.env.BASE_URL + path, document.baseURI).href;

export type RunQuery = (query: CompiledQuery) => Promise<Poi[]>;

export interface PoiDatabase {
  runQuery: RunQuery;
  /** Všetky názvy v dátach. */
  names: string[];
}

/** Spustí DuckDB vo workeri, načíta Parquet a vráti funkciu na dotazy nad `poi`. */
export async function openPoiDatabase(): Promise<PoiDatabase> {
  const [response, db] = await Promise.all([
    fetch(publicUrl('data/sk_fatra_poi.parquet')),
    (async () => {
      const instance = new duckdb.AsyncDuckDB(new duckdb.VoidLogger(), new Worker(workerUrl));
      await instance.instantiate(wasmUrl);
      return instance;
    })(),
  ]);
  if (!response.ok) throw new Error(`Dáta sa nepodarilo načítať (HTTP ${response.status}).`);

  await db.registerFileBuffer('poi.parquet', new Uint8Array(await response.arrayBuffer()));
  const connection = await db.connect();
  // Rozšírenie je v public/duckdb/<verzia DuckDB>/wasm_eh/, pri zmene verzie ho treba vymeniť.
  await connection.query(`SET custom_extension_repository = '${publicUrl('duckdb').replace(/'/g, "''")}'`);
  await connection.query('LOAD parquet');
  await connection.query(`CREATE VIEW poi AS SELECT * FROM 'poi.parquet'`);

  const named = await connection.query('SELECT DISTINCT name FROM poi WHERE name IS NOT NULL');
  const names = named.toArray().map((row) => row.toJSON().name as string);

  const runQuery: RunQuery = async ({ sql, params }) => {
    const statement = await connection.prepare(sql);
    try {
      const table = await statement.query(...params);
      return table.toArray().map((row) => row.toJSON() as Poi);
    } finally {
      await statement.close();
    }
  };
  return { runQuery, names };
}
