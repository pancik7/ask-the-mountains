import * as duckdb from '@duckdb/duckdb-wasm';
import ehWorker from '@duckdb/duckdb-wasm/dist/duckdb-browser-eh.worker.js?url';
import mvpWorker from '@duckdb/duckdb-wasm/dist/duckdb-browser-mvp.worker.js?url';
import ehWasm from '@duckdb/duckdb-wasm/dist/duckdb-eh.wasm?url';
import mvpWasm from '@duckdb/duckdb-wasm/dist/duckdb-mvp.wasm?url';
import type { CompiledQuery, Poi } from '../types';

const POI_URL = `${import.meta.env.BASE_URL}data/sk_fatra_poi.parquet`;

export type RunQuery = (query: CompiledQuery) => Promise<Poi[]>;

/** Spustí DuckDB vo workeri, načíta Parquet a vráti funkciu na dotazy nad `poi`. */
export async function openPoiDatabase(): Promise<RunQuery> {
  const bundle = await duckdb.selectBundle({
    mvp: { mainModule: mvpWasm, mainWorker: mvpWorker },
    eh: { mainModule: ehWasm, mainWorker: ehWorker },
  });
  const [response, db] = await Promise.all([
    fetch(POI_URL),
    (async () => {
      const instance = new duckdb.AsyncDuckDB(new duckdb.VoidLogger(), new Worker(bundle.mainWorker!));
      await instance.instantiate(bundle.mainModule);
      return instance;
    })(),
  ]);
  if (!response.ok) throw new Error(`Dáta sa nepodarilo načítať (HTTP ${response.status}).`);

  await db.registerFileBuffer('poi.parquet', new Uint8Array(await response.arrayBuffer()));
  const connection = await db.connect();
  await connection.query(`CREATE VIEW poi AS SELECT * FROM 'poi.parquet'`);

  return async ({ sql, params }) => {
    const statement = await connection.prepare(sql);
    try {
      const table = await statement.query(...params);
      return table.toArray().map((row) => row.toJSON() as Poi);
    } finally {
      await statement.close();
    }
  };
}
