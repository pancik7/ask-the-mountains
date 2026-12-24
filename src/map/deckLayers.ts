import type { Layer } from '@deck.gl/core';
import { ColumnLayer, ScatterplotLayer } from '@deck.gl/layers';
import type { Category, Poi, ViewMode } from '../types';
import { CATEGORY_COLORS, TERRAIN_EXAGGERATION } from './config';

type Rgb = [number, number, number];

const RING: Rgb = [20, 28, 32];
const SELECTED_RING: Rgb = [255, 255, 255];
/** Najvyšší stĺpec ako podiel rozlohy výsledkov, aby bol viditeľný pri každom zábere. */
const TALLEST_COLUMN_SHARE = 0.1;
const TALLEST_COLUMN_MIN_M = 500;
/** Najnižší výsledok má tiež viditeľný stĺpec. */
const LOWEST_COLUMN_SHARE = 0.1;
const METERS_PER_DEGREE = 111_320;

const rgb = Object.fromEntries(
  Object.entries(CATEGORY_COLORS).map(([category, hex]) => [
    category,
    [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)),
  ]),
) as Record<Category, Rgb>;

const position = (poi: Poi): [number, number, number] => [poi.lon, poi.lat, poi.ele_m * TERRAIN_EXAGGERATION];

/** Výška stĺpca od najnižšieho výsledku po najvyšší. Nie je v mierke terénu. */
function columnHeight(pois: Poi[]): (poi: Poi) => number {
  const range = (values: number[]) => {
    const min = values.reduce((a, b) => Math.min(a, b), Infinity);
    return { min, size: values.reduce((a, b) => Math.max(a, b), -Infinity) - min };
  };
  const lat = range(pois.map((poi) => poi.lat));
  const lon = range(pois.map((poi) => poi.lon));
  const ele = range(pois.map((poi) => poi.ele_m));
  const width = lon.size * Math.cos((lat.min * Math.PI) / 180);
  const extent = Math.max(lat.size, width) * METERS_PER_DEGREE;
  const tallest = Math.max(extent * TALLEST_COLUMN_SHARE, TALLEST_COLUMN_MIN_M);
  return (poi) => {
    const share = ele.size > 0 ? (poi.ele_m - ele.min) / ele.size : 1;
    return tallest * (LOWEST_COLUMN_SHARE + (1 - LOWEST_COLUMN_SHARE) * share);
  };
}

export function createResultLayers(pois: Poi[], mode: ViewMode, selectedId: string | undefined): Layer[] {
  if (mode === 'columns') {
    return [
      new ColumnLayer<Poi>({
        id: 'results-columns',
        data: pois,
        pickable: true,
        diskResolution: 12,
        radiusUnits: 'pixels',
        radius: 5,
        getPosition: position,
        getElevation: columnHeight(pois),
        getFillColor: (poi) => (poi.id === selectedId ? RING : rgb[poi.category]),
        updateTriggers: { getFillColor: selectedId },
      }),
    ];
  }
  // Vybraný bod sa kreslí posledný, aby ho susedia neprekryli.
  const ordered = [...pois].sort((a, b) => Number(a.id === selectedId) - Number(b.id === selectedId));
  return [
    new ScatterplotLayer<Poi>({
      id: 'results-points',
      data: ordered,
      pickable: true,
      billboard: true,
      stroked: true,
      radiusUnits: 'pixels',
      lineWidthUnits: 'pixels',
      getPosition: position,
      getRadius: (poi) => (poi.id === selectedId ? 11 : 6),
      getLineWidth: (poi) => (poi.id === selectedId ? 3 : 1.5),
      getLineColor: (poi) => (poi.id === selectedId ? SELECTED_RING : RING),
      getFillColor: (poi) => rgb[poi.category],
      updateTriggers: { getRadius: selectedId, getLineWidth: selectedId, getLineColor: selectedId },
      // Body vidno aj cez terén, inak by výsledky za hrebeňom zmizli.
      parameters: { depthCompare: 'always' },
    }),
  ];
}
