import type { Category } from '../types';

/** Všetky externé adresy mapy sú len tu. */
export const BASEMAP_STYLE_URL = 'https://tiles.openfreemap.org/styles/positron';
export const DEM_TILES_URL = 'https://tiles.mapterhorn.com/{z}/{x}/{y}.webp';
export const DEM_TILE_SIZE = 512;
export const DEM_MAX_ZOOM = 16;
export const DEM_ATTRIBUTION =
  '<a href="https://mapterhorn.com/attribution">© Mapterhorn</a>, DMR 5.0 © ÚGKK SR';

/** Prevýšenie terénu, rovnako sa násobí aj výška bodov. */
export const TERRAIN_EXAGGERATION = 1.3;
export const PITCH = 60;
export const SELECTED_ZOOM = 14;

/** Juhozápad a severovýchod územia Turiec + Malá Fatra + Veľká Fatra. */
export const AREA_BOUNDS: [[number, number], [number, number]] = [[18.588, 48.77], [19.33, 49.263]];

export const CATEGORY_COLORS: Record<Category, string> = {
  peak: '#e34948',
  saddle: '#4a3aa7',
  hut: '#eda100',
  wilderness_hut: '#008300',
  spring: '#2a78d6',
  parking: '#1baf7a',
};
