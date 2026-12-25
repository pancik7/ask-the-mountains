import type { Category } from '../types';

/** Všetky externé adresy mapy sú len tu. */
export const BASEMAP_STYLE_URL = 'https://tiles.openfreemap.org/styles/positron';
export const DEM_TILES_URL = 'https://tiles.mapterhorn.com/{z}/{x}/{y}.webp';
export const DEM_TILE_SIZE = 512;
export const DEM_MAX_ZOOM = 16;
export const DEM_ATTRIBUTION =
  '<a href="https://mapterhorn.com/attribution">© Mapterhorn</a>, DMR 5.0 © ÚGKK SR';

/** Stav dát OSM podľa hlavičky PBF (osmosis_replication_timestamp). Pri obnove dát prepísať ručne. */
export const OSM_DATA_DATE = '2026-12-23';

/** Turistické trasy pripravené skriptom etl/build_trails.py. */
export const TRAILS_URL = dataUrl('sk_fatra_trails.geojson');
/** Smerovníky pre podklad, pripravené skriptom etl/build_poi.py. */
export const GUIDEPOSTS_URL = dataUrl('sk_fatra_guideposts.geojson');
/** Hranica územia a plocha mimo neho, pripravené skriptom etl/build_area.py. */
export const AREA_URL = dataUrl('sk_fatra_area.geojson');

function dataUrl(file: string): string {
  return new URL(`${import.meta.env.BASE_URL}data/${file}`, document.baseURI).href;
}

/** Prevýšenie terénu, rovnako sa násobí aj výška bodov. */
export const TERRAIN_EXAGGERATION = 1.3;
export const PITCH = 60;
export const MAX_PITCH = 75;
/** Kde sa začína v 2D: telefóny a tablety. Inde sa začína v 3D. */
export const FLAT_MEDIA = '(max-width: 700px), (pointer: coarse)';
export const SELECTED_ZOOM = 14;

/** Juhozápad a severovýchod územia Turiec + Malá Fatra + Veľká Fatra. */
export const AREA_BOUNDS: [[number, number], [number, number]] = [[18.588, 48.77], [19.33, 49.263]];

export const CATEGORY_COLORS: Record<Category, string> = {
  peak: '#e34948',
  saddle: '#4a3aa7',
  hut: '#f59300',
  wilderness_hut: '#8c4a00',
  spring: '#2a78d6',
  parking: '#12b5b0',
  guidepost: '#44545c',
};
