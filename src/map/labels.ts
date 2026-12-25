import type { ExpressionSpecification } from 'maplibre-gl';
import type { Category, Poi } from '../types';
import { hasGuidepostBadge } from './cluster';
import type { Marker } from './cluster';

export const LABEL_FONT_SIZE = 12;
/** Medzera medzi ikonou a názvom v pixeloch. */
const GAP = 2;
/** Horný okraj ikony a štítka smerovníka nad ňou (BADGE_SHIFT + BADGE_SCALE / 2 v deckLayers), násobok veľkosti ikony. */
const ICON_TOP = 0.5;
const BADGE_TOP = 0.72;

interface LabelRule {
  matches(poi: Poi): boolean;
  /** Od akého priblíženia sa názov smie ukázať. */
  minZoom: number;
}

/** Poradie určuje, ktorý názov ostane, keď sa dva nezmestia vedľa seba. */
const RULES: LabelRule[] = [
  { matches: (poi) => poi.category === 'peak' && poi.ele_m >= 1500, minZoom: 0 },
  { matches: (poi) => poi.category === 'hut', minZoom: 0 },
  { matches: (poi) => poi.category === 'peak' && poi.ele_m >= 1200, minZoom: 11 },
  { matches: (poi) => poi.category === 'wilderness_hut', minZoom: 11 },
  { matches: (poi) => poi.category === 'saddle', minZoom: 12.5 },
  { matches: (poi) => poi.category === 'peak', minZoom: 12.5 },
  { matches: () => true, minZoom: 14 },
];
/** V jednom poradí má prednosť vyšší bod, preto je krok väčší než ktorákoľvek výška. */
const RANK_STEP = 10_000;

export interface LabelProperties {
  name: string;
  /** Len smerovník: názov s výškou kreslí vrstva atm-moved-guidepost-names. */
  ele?: number;
  /** Menšie číslo sa umiestni skôr. */
  order: number;
  /** Posun od bodu v pixeloch. */
  dx: number;
  dy: number;
  selected: boolean;
  /** Vybraný bod za terénom. */
  dimmed: boolean;
}

export interface LabelOptions {
  zoom: number;
  size: number;
  selectedSize: number;
  selectedHidden: boolean;
  /** Smerovníky z podkladu podľa id výsledku, majú rovnaký text ako v podklade. */
  guideposts: ReadonlyMap<string, GuidepostProperties>;
}

/** Samostatný smerovník, ktorého ikonu susedné body odsunuli z jeho miesta. */
export const isMovedGuidepost = ({ category, pois, anchor, offset: [x, y], selected }: Marker): boolean =>
  category === 'guidepost' && pois.length === 1 && !selected && (x !== 0 || y !== 0 || anchor !== pois[0]);

/**
 * Názvy samostatných bodov, skupiny ostávajú bez popisu. Smerovník má vo výsledkoch rovnaký názov
 * ako v podklade, ten kreslí vrstva atm-guidepost-names. Vlastný má, len keď je vybraný alebo odsunutý.
 */
export function labelFeatures(
  markers: Marker[], { zoom, size, selectedSize, selectedHidden, guideposts }: LabelOptions,
): GeoJSON.FeatureCollection<GeoJSON.Point, LabelProperties> {
  const features: GeoJSON.Feature<GeoJSON.Point, LabelProperties>[] = [];
  for (const marker of markers) {
    const { pois, anchor, offset: [x, y], selected } = marker;
    const [poi] = pois;
    const guidepost = isMovedGuidepost(marker) ? guideposts.get(poi.id) : undefined;
    const name = guidepost?.name ?? poi.name ?? poi.guidepost_names;
    if (pois.length > 1 || !name || (poi.category === 'guidepost' && !selected && !guidepost)) continue;
    const rank = RULES.findIndex((rule) => rule.matches(poi));
    if (!selected && zoom < RULES[rank].minZoom) continue;
    features.push({
      type: 'Feature',
      // Posun sa meria od miesta, okolo ktorého stoja ikony, nie od samotného bodu.
      geometry: { type: 'Point', coordinates: [anchor.lon, anchor.lat] },
      properties: {
        name,
        ...(guidepost && { ele: guidepost.ele }),
        order: selected ? -RANK_STEP : rank * RANK_STEP - poi.ele_m,
        dx: x,
        // Pod vybranou ikonou stoja skupiny z jej okolia, preto má názov nad sebou.
        dy: selected ? y - selectedSize * (hasGuidepostBadge(marker) ? BADGE_TOP : ICON_TOP) - GAP : y + size / 2 + GAP,
        selected,
        dimmed: selected && selectedHidden,
      },
    });
  }
  return { type: 'FeatureCollection', features };
}

/** Výraz zloží posun z dvoch čísel, pole vo vlastnostiach bodu sa do štýlu neprenesie spoľahlivo. */
const MAX_OFFSET_PX = 500;
export function labelOffset(fontSize: number): ExpressionSpecification {
  const max = MAX_OFFSET_PX / fontSize;
  const alongY = (x: number): ExpressionSpecification => ['interpolate', ['linear'], ['get', 'dy'],
    -MAX_OFFSET_PX, ['literal', [x, -max]], MAX_OFFSET_PX, ['literal', [x, max]]];
  return ['interpolate', ['linear'], ['get', 'dx'], -MAX_OFFSET_PX, alongY(-max), MAX_OFFSET_PX, alongY(max)];
}

export interface GuidepostProperties {
  name: string;
  ele: number;
}
export type Guidepost = GeoJSON.Feature<GeoJSON.Point, GuidepostProperties>;

/** ETL priradí smerovník k bodu do tejto vzdialenosti, rezerva je na zaokrúhlené súradnice. */
const HOST_DISTANCE_M = 155;
const SAME_PLACE_M = 5;
const METERS_PER_DEGREE = 111_320;
const HOSTS: ReadonlySet<Category> = new Set(['peak', 'saddle', 'hut', 'wilderness_hut']);

/** „Sedlo Príslop“ na smerovníku a „Príslop“ na mape je to isté miesto. */
const placeName = (name: string) =>
  name.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/^sedlo /, '');

export interface GuidepostMatch {
  /** Poradové čísla smerovníkov pri inom bode vo výsledkoch, ten ich nahrádza. */
  hosted: number[];
  /** Smerovníky, ktoré sú samy výsledkom: poradové číslo a id výsledku. */
  own: Map<number, string>;
  /** Body, pri ktorých smerovník stojí. */
  hostIds: Set<string>;
}

/** Nájde stále smerovníky, ktoré na mape ukazujú už výsledky. */
export function matchGuideposts(guideposts: Guidepost[], pois: Poi[]): GuidepostMatch {
  const byName = new Map<string, Set<Poi>>();
  for (const poi of pois) {
    const names = [...(poi.guidepost_names?.split(' · ') ?? [])];
    if (poi.name && (poi.category === 'guidepost' || HOSTS.has(poi.category))) names.push(poi.name);
    for (const name of names.map(placeName)) byName.set(name, (byName.get(name) ?? new Set()).add(poi));
  }
  const match: GuidepostMatch = { hosted: [], own: new Map(), hostIds: new Set() };
  guideposts.forEach(({ geometry: { coordinates: [lon, lat] }, properties: { name } }, index) => {
    const within = (poi: Poi, meters: number) => Math.hypot(
      (poi.lon - lon) * METERS_PER_DEGREE * Math.cos((lat * Math.PI) / 180),
      (poi.lat - lat) * METERS_PER_DEGREE,
    ) <= meters;
    const candidates = [...(byName.get(placeName(name)) ?? [])];
    const own = candidates.find((poi) => poi.category === 'guidepost' && within(poi, SAME_PLACE_M));
    if (own) {
      match.own.set(index, own.id);
      return;
    }
    const hosts = candidates.filter((poi) => poi.category !== 'guidepost' && within(poi, HOST_DISTANCE_M));
    if (hosts.length) match.hosted.push(index);
    for (const host of hosts) match.hostIds.add(host.id);
  });
  return match;
}
