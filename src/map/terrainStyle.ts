import { LngLat, Map as MapLibreMap, NavigationControl } from 'maplibre-gl';
import type { ExpressionSpecification, RasterDEMSourceSpecification, SymbolLayerSpecification } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import signpost from '../icons/signpost.svg?raw';
import { LayerControl, ModeControl, ThemeControl } from '../ui/MapControls';
import {
  AREA_BOUNDS, AREA_URL, BASEMAP_STYLE_URL, DEM_ATTRIBUTION, DEM_MAX_ZOOM, DEM_TILES_URL, DEM_TILE_SIZE, GUIDEPOSTS_URL,
  MAX_PITCH, PITCH, TERRAIN_EXAGGERATION, TRAILS_URL,
} from './config';
import { LABEL_FONT_SIZE, labelOffset } from './labels';
import { DEFAULT_THEME, LAYER_GROUPS, THEMES } from './themes';
import type { LayerGroup, MapTheme } from './themes';

/** Zdroj vektorových dlaždíc v štýle OpenFreeMap. */
const BASEMAP_SOURCE = 'openmaptiles';

/** Vrstvy každej skupiny. Názvy bez predpony „atm-“ sú z podkladu OpenFreeMap. */
const GROUP_LAYERS: Record<LayerGroup, string[]> = {
  trails: ['atm-trails-casing', 'atm-trails'],
  guideposts: ['atm-guideposts'],
  landcover: ['atm-landcover'],
  relief: ['atm-relief'],
  buildings: ['building', 'landuse_residential'],
  water: ['water', 'waterway', 'waterway_line_label', 'water_name_point_label', 'water_name_line_label'],
  paths: ['atm-tracks', 'highway_path'],
  hillshade: ['atm-hillshade'],
};

function demSource(): RasterDEMSourceSpecification {
  return {
    type: 'raster-dem',
    tiles: [DEM_TILES_URL],
    encoding: 'terrarium',
    tileSize: DEM_TILE_SIZE,
    maxzoom: DEM_MAX_ZOOM,
    attribution: DEM_ATTRIBUTION,
  };
}

/** Hodnota rastúca s priblížením: [zoom, hodnota, zoom, hodnota, …]. */
const byZoom = (...stops: (number | ExpressionSpecification)[]) =>
  ['interpolate', ['linear'], ['zoom'], ...stops] as ExpressionSpecification;

/** Obrázok má dvojnásobné rozlíšenie, na mape je symbol polovičný. */
const GUIDEPOST_PX = 40;
/** Od tohto priblíženia vidno stále smerovníky. */
export const GUIDEPOST_MIN_ZOOM = 13;

const GUIDEPOST_FONT_SIZE = 11;

/** Názov smerovníka je rovnaký v podklade aj pri smerovníku vo výsledkoch. */
const GUIDEPOST_NAME = {
  'text-field': ['step', ['zoom'], '', 14, ['concat', ['get', 'name'], '\n', ['get', 'ele'], ' m']],
  'text-font': ['Noto Sans Regular'],
  'text-size': GUIDEPOST_FONT_SIZE,
  'text-anchor': 'top',
} satisfies SymbolLayerSpecification['layout'];

/** Úpravy podkladu, ktoré platia pre všetky štýly. */
function prepareBasemap(map: MapLibreMap): void {
  // Tieto plochy nahrádza vlastná vrstva krajinnej pokrývky.
  for (const id of ['park', 'landcover_wood']) {
    if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', 'none');
  }
  // Lesné cesty majú vlastnú vrstvu, aby sa dali vypnúť.
  if (map.getLayer('highway_minor')) {
    map.setFilter('highway_minor', ['match', ['get', 'class'], ['minor', 'service'], true, false]);
  }
  if (map.getLayer('waterway')) {
    map.setPaintProperty('waterway', 'line-width', ['interpolate', ['exponential', 1.4], ['zoom'],
      8, ['match', ['get', 'class'], 'river', 1, 0.3],
      14, ['match', ['get', 'class'], 'river', 4, 1.4],
      18, ['match', ['get', 'class'], 'river', 14, 5]]);
  }
  if (map.getLayer('highway_path')) {
    map.setPaintProperty('highway_path', 'line-opacity', byZoom(12, 0, 13, 0.8));
    map.setPaintProperty('highway_path', 'line-width', byZoom(13, 0.7, 17, 2));
    map.setPaintProperty('highway_path', 'line-dasharray', [3, 1.5]);
  }
}

/** Pridá vlastné vrstvy bez farieb, tie nastaví themePainter. */
function addLayers(map: MapLibreMap): void {
  const before = (id: string) => (map.getLayer(id) ? id : undefined);
  const firstLabel = map.getStyle().layers.find((layer) => layer.type === 'symbol')?.id;

  // Tieňovanie má vlastný zdroj, terén si totiž vyberá iné úrovne dlaždíc.
  map.addSource('terrain', demSource());
  map.addSource('hillshade', demSource());

  const belowWater = before('water') ?? firstLabel;
  map.addLayer({
    id: 'atm-landcover',
    type: 'fill',
    source: BASEMAP_SOURCE,
    'source-layer': 'landcover',
    paint: { 'fill-antialias': false },
  }, belowWater);
  map.addLayer({
    id: 'atm-relief', type: 'color-relief', source: 'hillshade', paint: { 'color-relief-opacity': 0.85 },
  }, belowWater);
  map.addLayer({ id: 'atm-hillshade', type: 'hillshade', source: 'hillshade' }, before('waterway') ?? firstLabel);
  map.addLayer({
    id: 'atm-tracks',
    type: 'line',
    source: BASEMAP_SOURCE,
    'source-layer': 'transportation',
    minzoom: 12,
    filter: ['==', ['get', 'class'], 'track'],
    paint: { 'line-opacity': byZoom(12, 0, 13, 0.8), 'line-width': byZoom(12, 0.8, 17, 3) },
  }, before('highway_path') ?? firstLabel);

  map.addSource('trails', { type: 'geojson', data: TRAILS_URL });
  // Súbežné značky idú vedľa seba, o je ich poradie od stredu chodníka.
  const offset = byZoom(
    9, ['*', ['get', 'o'], 1.6], 13, ['*', ['get', 'o'], 3.2], 17, ['*', ['get', 'o'], 6],
  );
  map.addLayer({
    id: 'atm-trails-casing',
    type: 'line',
    source: 'trails',
    layout: { 'line-join': 'round' },
    paint: {
      'line-opacity': byZoom(9, 0.4, 12, 0.9),
      'line-width': byZoom(9, 2, 13, 5, 17, 9),
      'line-offset': offset,
    },
  }, firstLabel);
  map.addLayer({
    id: 'atm-trails',
    type: 'line',
    source: 'trails',
    layout: { 'line-join': 'round' },
    paint: { 'line-width': byZoom(9, 1.2, 13, 2.8, 17, 5.5), 'line-offset': offset },
  }, firstLabel);

  map.addSource('area', { type: 'geojson', data: AREA_URL });
  const fade = (id: string, beforeId?: string) => map.addLayer({
    id,
    type: 'fill',
    source: 'area',
    filter: ['==', ['get', 'kind'], 'outside'],
    paint: { 'fill-antialias': false },
  }, beforeId);
  const line = (id: string, extra: number) => map.addLayer({
    id,
    type: 'line',
    source: 'area',
    filter: ['==', ['get', 'kind'], 'border'],
    layout: { 'line-join': 'round' },
    paint: { 'line-width': byZoom(9, 1.2 + extra, 14, 2.5 + extra) },
  }, firstLabel);
  fade('atm-outside', firstLabel);
  // Názvy miest sa tlmia menej než mapa, aby sa dalo zorientovať aj mimo územia.
  fade('atm-outside-labels');
  line('atm-border-casing', 1.5);
  line('atm-border', 0);

  // Podľa poradového čísla skryje MapView smerovníky, ktoré už ukazujú výsledky.
  map.addSource('guideposts', { type: 'geojson', data: GUIDEPOSTS_URL, generateId: true });
  map.addLayer({
    id: 'atm-guideposts',
    type: 'symbol',
    source: 'guideposts',
    minzoom: GUIDEPOST_MIN_ZOOM,
    layout: {
      // Na svojom bode stojí päta stĺpika. Pri prekrytí sa kreslí len jeden smerovník.
      'icon-anchor': 'bottom',
      ...GUIDEPOST_NAME,
      'text-offset': [0, 0.1],
      'text-optional': true,
    },
    paint: { 'text-halo-width': 1.2 },
  });

  // Smerovníky vo výsledkoch: symbol nahrádza ikona, názov ostáva a je pod ňou. Ktoré to sú, určuje MapView.
  map.addLayer({
    id: 'atm-guidepost-names',
    type: 'symbol',
    source: 'guideposts',
    minzoom: GUIDEPOST_MIN_ZOOM,
    filter: ['in', ['id'], ['literal', []]],
    layout: { ...GUIDEPOST_NAME, 'text-offset': [0, 1.3] },
    paint: { 'text-halo-width': 1.2 },
  });

  // Názvy výsledkov dopĺňa MapView. Posledná vrstva má pri prekrytí prednosť pred podkladom.
  map.addSource('result-labels', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
  // Smerovník, ktorého ikonu odsunuli susedné body, má názov pod ňou a nie na svojom mieste.
  map.addLayer({
    id: 'atm-moved-guidepost-names',
    type: 'symbol',
    source: 'result-labels',
    minzoom: GUIDEPOST_MIN_ZOOM,
    filter: ['has', 'ele'],
    layout: { ...GUIDEPOST_NAME, 'text-offset': labelOffset(GUIDEPOST_FONT_SIZE) },
    paint: { 'text-halo-width': 1.2 },
  });
  map.addLayer({
    id: 'atm-result-labels',
    type: 'symbol',
    source: 'result-labels',
    filter: ['!', ['has', 'ele']],
    layout: {
      'text-field': ['get', 'name'],
      'text-font': ['Noto Sans Bold'],
      'text-size': LABEL_FONT_SIZE,
      'text-anchor': ['case', ['get', 'selected'], 'bottom', 'top'],
      'text-offset': labelOffset(LABEL_FONT_SIZE),
      'symbol-sort-key': ['get', 'order'],
    },
    paint: { 'text-halo-width': 1.5, 'text-opacity': ['case', ['get', 'dimmed'], 0.4, 1] },
  });
}

/** Nakreslí symbol smerovníka vo farbách štýlu. Obrázok sa pripraví raz, potom ho drží mapa. */
async function guidepostImage(map: MapLibreMap, { color, halo }: MapTheme['guidepost']): Promise<string> {
  const id = `atm-guidepost-${color}`;
  if (map.hasImage(id)) return id;
  const [path] = signpost.match(/<path[^>]*>/)!;
  const image = new Image(GUIDEPOST_PX, GUIDEPOST_PX);
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${GUIDEPOST_PX}" height="${GUIDEPOST_PX}" viewBox="0 -960 960 960"`
    + ` fill="${color}" stroke="${halo}" stroke-width="110" stroke-linejoin="round" paint-order="stroke">${path}</svg>`)}`;
  await image.decode();
  // Štýl sa mohol medzitým prepnúť tam a späť.
  if (!map.hasImage(id)) map.addImage(id, image, { pixelRatio: 2 });
  return id;
}

/** Vráti funkciu, ktorá prefarbí mapu podľa štýlu bez nového načítania. */
function themePainter(map: MapLibreMap): (theme: MapTheme) => void {
  const basemap = map.getStyle().layers.filter((layer) => !layer.id.startsWith('atm-'));
  const original = new Map<string, unknown>();
  let current: MapTheme | undefined;
  const paint = (id: string, name: string, value: unknown) => {
    // Podklad je cudzí štýl, vrstva v ňom môže časom zmiznúť.
    if (map.getLayer(id)) map.setPaintProperty(id, name, value);
  };
  /** Bez hodnoty vráti pôvodnú farbu podkladu. */
  const paintOrRestore = (id: string, name: string, value: string | undefined) => {
    const key = `${id} ${name}`;
    if (!original.has(key)) original.set(key, map.getPaintProperty(id, name));
    paint(id, name, value ?? original.get(key));
  };

  return (theme) => {
    for (const layer of basemap) {
      const sourceLayer = 'source-layer' in layer ? layer['source-layer'] : undefined;
      if (layer.type === 'symbol') {
        // Čísla ciest majú svetlý štítok, ich text ostáva tmavý.
        if (GROUP_LAYERS.water.includes(layer.id) || layer.id.includes('shield')) continue;
        paintOrRestore(layer.id, 'text-color', theme.labels?.text);
        paintOrRestore(layer.id, 'text-halo-color', theme.labels?.halo);
      } else if (sourceLayer === 'transportation' || sourceLayer === 'aeroway') {
        if (layer.id === 'highway_path') continue;
        const edge = /casing|dashline|area/.test(layer.id);
        const name = layer.type === 'fill' ? 'fill-color' : 'line-color';
        paintOrRestore(layer.id, name, edge ? theme.roads?.casing : theme.roads?.fill);
      }
    }

    paint('background', 'background-color', theme.background);
    paint('landuse_residential', 'fill-color', theme.settlement);
    paint('building', 'fill-color', theme.building);
    paint('water', 'fill-color', theme.water);
    paint('waterway', 'line-color', theme.waterway);
    for (const id of GROUP_LAYERS.water.filter((name) => name.includes('label'))) {
      paint(id, 'text-color', theme.waterLabel);
      paintOrRestore(id, 'text-halo-color', theme.labels?.halo);
    }
    paint('highway_path', 'line-color', theme.path);
    paint('atm-tracks', 'line-color', theme.path);

    if (theme.landcover) {
      paint('atm-landcover', 'fill-color',
        ['match', ['get', 'class'], ...Object.entries(theme.landcover).flat(), 'rgba(0, 0, 0, 0)']);
    }
    if (theme.relief) {
      paint('atm-relief', 'color-relief-color',
        ['interpolate', ['linear'], ['elevation'], ...theme.relief.flat()]);
    }
    paint('atm-hillshade', 'hillshade-exaggeration', theme.hillshade.exaggeration);
    paint('atm-hillshade', 'hillshade-shadow-color', theme.hillshade.shadow);
    paint('atm-hillshade', 'hillshade-highlight-color', theme.hillshade.highlight);

    const { other, ...marked } = theme.trails;
    paint('atm-trails', 'line-color', ['match', ['get', 'c'], ...Object.entries(marked).flat(), other]);
    paint('atm-trails-casing', 'line-color', theme.trailCasing);

    for (const id of ['atm-guideposts', 'atm-guidepost-names', 'atm-moved-guidepost-names']) {
      paint(id, 'text-color', theme.guidepost.color);
      paint(id, 'text-halo-color', theme.guidepost.halo);
    }
    paint('atm-result-labels', 'text-color', theme.labels?.text ?? '#1d282c');
    paint('atm-result-labels', 'text-halo-color', theme.labels?.halo ?? '#ffffff');
    current = theme;
    guidepostImage(map, theme.guidepost).then((id) => {
      if (current === theme) map.setLayoutProperty('atm-guideposts', 'icon-image', id);
    }, (error: unknown) => console.warn(error));

    const { area } = theme;
    paint('atm-border', 'line-color', area.border);
    paint('atm-border-casing', 'line-color', area.borderCasing);
    paint('atm-outside', 'fill-color', area.outside);
    paint('atm-outside', 'fill-opacity', area.outsideOpacity);
    paint('atm-outside-labels', 'fill-color', area.outside);
    paint('atm-outside-labels', 'fill-opacity', area.outsideLabelFade);
  };
}

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

/** Najmenšie priblíženie závisí od veľkosti okna, preto ho dopĺňa MapView. */
export interface ZoomLimits {
  min: number;
  max: number;
}

/** Vytvorí mapu s terénom, turistickými trasami, prepínaním 2D a 3D, výberom štýlu a vrstiev. */
export function createTerrainMap(
  container: HTMLElement, limits: ZoomLimits, flat: boolean, onFlat: (flat: boolean) => void,
): MapLibreMap {
  let theme = THEMES[DEFAULT_THEME];
  let visible = new Set(theme.layers);
  let applyTheme: ((next: MapTheme) => void) | undefined;
  const [[west, south], [east, north]] = AREA_BOUNDS;
  let created: MapLibreMap | undefined;
  const map = new MapLibreMap({
    container,
    style: BASEMAP_STYLE_URL,
    bounds: AREA_BOUNDS,
    pitch: flat ? 0 : PITCH,
    maxPitch: flat ? 0 : MAX_PITCH,
    // maxBounds by na širokej obrazovke nedovolilo vidieť celé územie, preto sa stráži len stred mapy.
    transformConstrain: (center, zoom) => {
      // Cieľ preletu je už obmedzený, zásah počas neho by pohybom trhol.
      if (created?.isEasing()) return { center, zoom };
      const allowed = clamp(zoom ?? limits.min, limits.min, limits.max);
      // Pri pohľade na celé územie ostáva v strede, o jednu úroveň bližšie sa dá posúvať po celom.
      const freedom = Math.min(2 ** (allowed - limits.min) - 1, 1);
      const within = (value: number, min: number, max: number) => {
        const middle = (min + max) / 2;
        const reach = ((max - min) / 2) * freedom;
        return clamp(value, middle - reach, middle + reach);
      };
      return {
        center: new LngLat(within(center.lng, west, east), within(center.lat, south, north)),
        zoom: allowed,
      };
    },
  });
  created = map;
  const applyVisibility = (group: LayerGroup) => {
    for (const id of GROUP_LAYERS[group]) {
      if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', visible.has(group) ? 'visible' : 'none');
    }
  };
  // Bez terénu sa jeho výškové dlaždice nesťahujú.
  const applyTerrain = () =>
    map.setTerrain(flat ? null : { source: 'terrain', exaggeration: TERRAIN_EXAGGERATION });
  map.addControl(new NavigationControl({ visualizePitch: true }), 'top-right');
  map.addControl(new ModeControl(flat, (next) => {
    // Prelet ráta s výškou terénu, preto skončí ešte pred zmenou.
    map.stop();
    flat = next;
    // Pred načítaním štýlu terén ešte nemá zdroj, doplní sa potom.
    if (applyTheme) applyTerrain();
    onFlat(flat);
  }), 'top-right');
  const layers = new LayerControl(theme.layers, (group, on) => {
    if (on) visible.add(group);
    else visible.delete(group);
    applyVisibility(group);
  });
  map.addControl(layers, 'top-right');
  map.addControl(new ThemeControl(DEFAULT_THEME, (id) => {
    theme = THEMES[id];
    visible = new Set(theme.layers);
    layers.show(theme.layers);
    applyTheme?.(theme);
    LAYER_GROUPS.forEach(applyVisibility);
  }), 'top-right');
  map.on('style.load', () => {
    prepareBasemap(map);
    addLayers(map);
    applyTerrain();
    applyTheme = themePainter(map);
    applyTheme(theme);
    // Prepínače sa dajú použiť skôr, než sa štýl načíta.
    LAYER_GROUPS.forEach(applyVisibility);
  });
  return map;
}
