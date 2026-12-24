import { CATEGORIES } from '../types';
import type { Category, Poi } from '../types';

/** Ikona na mape: jeden bod alebo skupina blízkych bodov rovnakej kategórie. */
export interface Marker {
  category: Category;
  pois: Poi[];
  /** Miesto v teréne, ku ktorému ikona patrí. */
  anchor: Poi;
  /** Posun ikony od tohto miesta v pixeloch, aby kategórie stáli vedľa seba. */
  offset: [number, number];
  selected: boolean;
}

/** Štítok smerovníka má len samostatný bod, pri skupine by nebolo jasné, ku ktorému patrí. */
export const hasGuidepostBadge = ({ pois }: Marker): boolean => pois.length === 1 && pois[0].has_guidepost;

export type ScreenPoint = [x: number, y: number];

export interface ClusterOptions {
  /** Poloha bodu na obrazovke, null pre bod za kamerou. */
  project(poi: Poi): ScreenPoint | null;
  /** Miesto pre jednu ikonu aj s číslom. */
  slot: { width: number; height: number };
  selectedId?: string;
  /** Priemer vybranej ikony. */
  selectedSize: number;
}

interface Site {
  at: ScreenPoint;
  anchor: Poi;
  selected?: Poi;
  groups: Map<Category, Poi[]>;
}

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const MAX_COLUMNS = 3;

/** Bez zlučovania, pre najväčšie priblíženie. */
export function separateMarkers(pois: Poi[], selectedId?: string): Marker[] {
  return pois.map((poi) => ({
    category: poi.category, pois: [poi], anchor: poi, offset: [0, 0], selected: poi.id === selectedId,
  }));
}

/**
 * Zlúči body, ktorých ikony by sa na obrazovke prekryli. Žiadny bod sa nestratí.
 * Skoršie body v zozname určujú, kde bude skupina stáť.
 */
export function clusterMarkers(pois: Poi[], options: ClusterOptions): Marker[] {
  const { project, slot, selectedId } = options;
  const behind = new Map<Category, Poi[]>();
  const sites: Site[] = [];
  // Mriežka s bunkou veľkosti ikony, aby sa bod porovnával len s okolím.
  const cells = new Map<string, Site[]>();

  const selected = pois.find((poi) => poi.id === selectedId);
  const ordered = selected ? [selected, ...pois.filter((poi) => poi !== selected)] : pois;

  for (const poi of ordered) {
    const at = project(poi);
    if (!at) {
      if (poi === selected) sites.push({ at: [0, 0], anchor: poi, selected: poi, groups: new Map() });
      else addTo(behind, poi);
      continue;
    }
    const column = Math.floor(at[0] / slot.width);
    const row = Math.floor(at[1] / slot.height);
    const near = nearest(at, column, row);
    if (near) {
      addTo(near.groups, poi);
      continue;
    }
    const site: Site = { at, anchor: poi, groups: new Map() };
    if (poi === selected) site.selected = poi;
    else addTo(site.groups, poi);
    sites.push(site);
    const key = `${column}:${row}`;
    cells.set(key, [...(cells.get(key) ?? []), site]);
  }

  function nearest(at: ScreenPoint, column: number, row: number): Site | undefined {
    let best: Site | undefined;
    let bestDistance = Infinity;
    for (let c = column - 1; c <= column + 1; c++) {
      for (let r = row - 1; r <= row + 1; r++) {
        for (const site of cells.get(`${c}:${r}`) ?? []) {
          const dx = Math.abs(site.at[0] - at[0]);
          const dy = Math.abs(site.at[1] - at[1]);
          const distance = Math.hypot(dx, dy);
          if (dx < slot.width && dy < slot.height && distance < bestDistance) {
            best = site;
            bestDistance = distance;
          }
        }
      }
    }
    return best;
  }

  const markers = mergeOverlapping(sites, options).flatMap((site) => layOut(site, options));
  for (const [category, group] of behind) {
    markers.push({ category, pois: group, anchor: group[0], offset: [0, 0], selected: false });
  }
  return markers;
}

function addTo(groups: Map<Category, Poi[]>, ...pois: Poi[]): void {
  for (const poi of pois) {
    const group = groups.get(poi.category);
    if (group) group.push(poi);
    else groups.set(poi.category, [poi]);
  }
}

/** Miesto s viacerými kategóriami je širšie, preto sa môže dotknúť susedného. */
function mergeOverlapping(sites: Site[], options: ClusterOptions): Site[] {
  const active = sites.map((site) => ({ site, box: boxOf(site, options) }));
  for (let changed = true; changed;) {
    changed = false;
    for (let i = 0; i < active.length; i++) {
      for (let j = i + 1; j < active.length; j++) {
        if (!overlaps(active[i].box, active[j].box)) continue;
        for (const group of active[j].site.groups.values()) addTo(active[i].site.groups, ...group);
        active[i].box = boxOf(active[i].site, options);
        active.splice(j--, 1);
        changed = true;
      }
    }
  }
  return active.map(({ site }) => site);
}

const overlaps = (a: Box, b: Box) =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

/** Vybraný bod stojí na svojom mieste, skupiny z jeho okolia sú v riadkoch pod ním. */
function firstRow(site: Site, { slot, selectedSize }: ClusterOptions, rows: number): number {
  return site.selected ? (selectedSize + slot.height) / 2 : (-(rows - 1) * slot.height) / 2;
}

function boxOf(site: Site, options: ClusterOptions): Box {
  const { slot, selectedSize } = options;
  const count = site.groups.size;
  const rows = Math.ceil(count / MAX_COLUMNS);
  const halfWidth = Math.max(Math.min(count, MAX_COLUMNS) * slot.width, site.selected ? selectedSize : 0) / 2;
  const top = site.selected ? -selectedSize / 2 : (-rows * slot.height) / 2;
  const bottom = site.selected ? selectedSize / 2 + rows * slot.height : (rows * slot.height) / 2;
  const [x, y] = site.at;
  return { left: x - halfWidth, right: x + halfWidth, top: y + top, bottom: y + bottom };
}

function layOut(site: Site, options: ClusterOptions): Marker[] {
  const { slot } = options;
  const categories = CATEGORIES.filter((category) => site.groups.has(category));
  const rows = Math.ceil(categories.length / MAX_COLUMNS);
  const top = firstRow(site, options, rows);
  const markers = categories.map((category, index): Marker => {
    const row = Math.floor(index / MAX_COLUMNS);
    const inRow = Math.min(categories.length - row * MAX_COLUMNS, MAX_COLUMNS);
    return {
      category,
      pois: site.groups.get(category)!,
      anchor: site.anchor,
      offset: [((index % MAX_COLUMNS) - (inRow - 1) / 2) * slot.width, top + row * slot.height],
      selected: false,
    };
  });
  if (site.selected) {
    markers.push({
      category: site.selected.category, pois: [site.selected], anchor: site.selected, offset: [0, 0], selected: true,
    });
  }
  return markers;
}
