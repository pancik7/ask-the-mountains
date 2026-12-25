import type { Category, Poi } from '../types';

/** Ikona na mape: jeden bod alebo skupina blízkych bodov rovnakej kategórie. */
export interface Marker {
  category: Category;
  pois: Poi[];
  /** Miesto v teréne, ku ktorému ikona patrí. */
  anchor: Poi;
  /** Posun ikony od tohto miesta v pixeloch. Nenulový je, len keď by ju zakryla ikona inej kategórie. */
  offset: [number, number];
  selected: boolean;
}

/** Štítok smerovníka má len samostatný bod, pri skupine by nebolo jasné, ku ktorému patrí. */
export const hasGuidepostBadge = ({ pois }: Marker): boolean => pois.length === 1 && pois[0].has_guidepost;

export type ScreenPoint = [x: number, y: number];

export interface ClusterOptions {
  /** Poloha bodu na obrazovke, null pre bod za kamerou. */
  project(poi: Poi): ScreenPoint | null;
  /** Miesto pre jednu ikonu aj s číslom, bližšie body rovnakej kategórie sa zlúčia. */
  slot: { width: number; height: number };
  /** Priemer ikony. */
  size: number;
  selectedId?: string;
  /** Priemer vybranej ikony. */
  selectedSize: number;
}

/** Medzera medzi odsunutou ikonou a ikonou, ktorá by ju zakryla. */
const GAP = 6;
/** Koľko miest okolo ikony sa vyskúša, kým odsunutá ikona nájde voľné. */
const MAX_RINGS = 3;

/** Mriežka na obrazovke, aby sa porovnávalo len s okolím. Bunka nesmie byť menšia než hľadaná vzdialenosť. */
class ScreenGrid<T> {
  private readonly cells = new Map<string, T[]>();

  constructor(private readonly width: number, private readonly height: number) {}

  add([x, y]: ScreenPoint, item: T): void {
    const key = `${Math.floor(x / this.width)}:${Math.floor(y / this.height)}`;
    const cell = this.cells.get(key);
    if (cell) cell.push(item);
    else this.cells.set(key, [item]);
  }

  near([x, y]: ScreenPoint): T[] {
    const column = Math.floor(x / this.width);
    const row = Math.floor(y / this.height);
    const found: T[] = [];
    for (let c = column - 1; c <= column + 1; c++) {
      for (let r = row - 1; r <= row + 1; r++) found.push(...(this.cells.get(`${c}:${r}`) ?? []));
    }
    return found;
  }
}

/** Bez zlučovania, pre najväčšie priblíženie. */
export function separateMarkers(pois: Poi[], selectedId?: string): Marker[] {
  return pois.map((poi) => ({
    category: poi.category, pois: [poi], anchor: poi, offset: [0, 0], selected: poi.id === selectedId,
  }));
}

/**
 * Zlúči blízke body rovnakej kategórie. Ikony rôznych kategórií ostanú na svojom mieste, aj keď sa trochu
 * prekrývajú. Žiadny bod sa nestratí. Skoršie body v zozname určujú, kde bude skupina stáť, a sú navrchu.
 */
export function clusterMarkers(pois: Poi[], options: ClusterOptions): Marker[] {
  const { project, selectedId } = options;
  const selected = pois.find((poi) => poi.id === selectedId);
  const { groups: markers, behind } = groupByCategory(selected ? pois.filter((poi) => poi !== selected) : pois, options);
  const at = selected && project(selected);
  if (selected && at) markers.unshift({ at, marker: single(selected, true) });
  placeApart(markers, options);
  // Neskoršie sa kreslia navrch, preto sú dôležitejšie na konci.
  const result = [...behind, ...markers.map(({ marker }) => marker).reverse()];
  if (selected && !at) result.push(single(selected, true));
  return result;
}

const single = (poi: Poi, selected = false): Marker =>
  ({ category: poi.category, pois: [poi], anchor: poi, offset: [0, 0], selected });

interface Placed {
  at: ScreenPoint;
  marker: Marker;
}

function groupByCategory(pois: Poi[], { project, slot }: ClusterOptions): { groups: Placed[]; behind: Marker[] } {
  const groups: Placed[] = [];
  const behind = new Map<Category, Marker>();
  const grids = new Map<Category, ScreenGrid<Placed>>();
  for (const poi of pois) {
    const at = project(poi);
    if (!at) {
      const marker = behind.get(poi.category);
      if (marker) marker.pois.push(poi);
      else behind.set(poi.category, single(poi));
      continue;
    }
    let grid = grids.get(poi.category);
    if (!grid) grids.set(poi.category, grid = new ScreenGrid(slot.width, slot.height));
    let best: Placed | undefined;
    let bestDistance = Infinity;
    for (const group of grid.near(at)) {
      const dx = Math.abs(group.at[0] - at[0]);
      const dy = Math.abs(group.at[1] - at[1]);
      const distance = Math.hypot(dx, dy);
      if (dx < slot.width && dy < slot.height && distance < bestDistance) {
        best = group;
        bestDistance = distance;
      }
    }
    if (best) {
      best.marker.pois.push(poi);
      continue;
    }
    const group = { at, marker: single(poi) };
    groups.push(group);
    grid.add(at, group);
  }
  return { groups, behind: [...behind.values()] };
}

/** Ikonu, z ktorej by druhá zakryla väčšinu, postaví vedľa nej. Skoršia ostane na mieste. */
function placeApart(markers: Placed[], { size, selectedSize }: ClusterOptions): void {
  const placed = new ScreenGrid<Placed>(selectedSize, selectedSize);
  const diameter = ({ selected }: Marker) => (selected ? selectedSize : size);
  const covering = (at: ScreenPoint) => placed.near(at).find((other) =>
    Math.hypot(other.at[0] - at[0], other.at[1] - at[1]) < diameter(other.marker) / 2);

  for (const item of markers) {
    const main = covering(item.at);
    if (main) {
      const step = (diameter(main.marker) + size) / 2 + GAP;
      const free = placesAround(main.marker.selected).map(([x, y]): ScreenPoint => [x * step, y * step])
        .find(([x, y]) => !covering([main.at[0] + x, main.at[1] + y]));
      if (free) {
        const { anchor, offset } = main.marker;
        // Drží sa miesta hlavnej ikony, aby sa pri pohybe mapy od nej nevzdialila.
        item.marker.anchor = anchor;
        item.marker.offset = [offset[0] + free[0], offset[1] + free[1]];
        item.at = [main.at[0] + free[0], main.at[1] + free[1]];
      }
    }
    placed.add(item.at, item);
  }
}

/** Miesta okolo ikony od najbližších. Zvislo najprv na strane, kde ikona nemá názov. */
function placesAround(selected: boolean): ScreenPoint[] {
  const away = selected ? 1 : -1;
  return Array.from({ length: MAX_RINGS }, (_, i) => i + 1).flatMap((ring): ScreenPoint[] => [
    [ring, 0], [-ring, 0], [0, away * ring], [ring, away * ring], [-ring, away * ring],
    [0, -away * ring], [ring, -away * ring], [-ring, -away * ring],
  ]);
}
