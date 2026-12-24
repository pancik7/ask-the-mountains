import cottage from '../icons/cottage.svg?raw';
import landscape from '../icons/landscape.svg?raw';
import localParking from '../icons/local_parking.svg?raw';
import nightShelter from '../icons/night_shelter.svg?raw';
import panoramaVertical from '../icons/panorama_vertical.svg?raw';
import signpost from '../icons/signpost.svg?raw';
import waterDrop from '../icons/water_drop.svg?raw';
import { CATEGORIES } from '../types';
import type { Category } from '../types';
import { CATEGORY_COLORS } from './config';

/** Ikony sú Material Symbols od Google, licencia je v src/icons/LICENSE. */
const SYMBOLS: Record<Category, string> = {
  peak: landscape,
  saddle: panoramaVertical,
  hut: cottage,
  wilderness_hut: nightShelter,
  spring: waterDrop,
  parking: localParking,
  guidepost: signpost,
};

const LIGHT = '#ffffff';
const DARK = '#141c20';
/** Na svetlých farbách je biely symbol slabo čitateľný. */
const DARK_SYMBOL: ReadonlySet<Category> = new Set(['hut', 'parking']);

/** Rozmer obrázka v pixeloch, na mape sa zmenšuje. */
export const ICON_SIZE = 96;

function markerUrl(category: Category, selected: boolean): string {
  const symbol = SYMBOLS[category].match(/<path[^>]*>/)![0];
  const fill = DARK_SYMBOL.has(category) ? DARK : LIGHT;
  const edge = selected ? DARK : 'none';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${ICON_SIZE}" height="${ICON_SIZE}" viewBox="0 0 48 48">
<circle cx="24" cy="24" r="23" fill="${LIGHT}" stroke="${edge}" stroke-width="2"/>
<circle cx="24" cy="24" r="${selected ? 19 : 21}" fill="${CATEGORY_COLORS[category]}"/>
<svg x="10" y="10" width="28" height="28" viewBox="0 -960 960 960" fill="${fill}">${symbol}</svg>
</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

const urls = (selected: boolean) => Object.fromEntries(
  CATEGORIES.map((category) => [category, markerUrl(category, selected)]),
) as Record<Category, string>;

export const MARKER_URLS = urls(false);
export const SELECTED_MARKER_URLS = urls(true);
