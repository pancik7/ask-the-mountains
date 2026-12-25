/** Výška terénu v metroch aj s prevýšením. */
export type HeightAt = (lon: number, lat: number) => number;

/** Miesto v priestore, výška je v metroch aj s prevýšením. */
export interface Place {
  lon: number;
  lat: number;
  height: number;
}

export interface SightOptions {
  /** O koľko metrov môže terén presahovať spojnicu, aby body na hrane hrebeňa neblikali. */
  clearance: number;
  /** Nad touto výškou už žiadny terén nie je. */
  maxHeight: number;
}

/** Najvyšší bod územia má v dátach 1 709 m, toto je zaokrúhlené nahor. */
export const AREA_MAX_ELEVATION = 1750;

const METERS_PER_DEGREE = 111_320;
/** Prvý krok od bodu v metroch. Ďalej sa kroky predlžujú, vzdialený terén stačí merať redšie. */
const FIRST_STEP = 40;
const STEP_GROWTH = 0.04;

/** Či terén zakrýva spojnicu medzi bodom a kamerou. */
export function isBehindTerrain(
  point: Place, camera: Place, heightAt: HeightAt, { clearance, maxHeight }: SightOptions,
): boolean {
  const east = (camera.lon - point.lon) * METERS_PER_DEGREE * Math.cos((point.lat * Math.PI) / 180);
  const north = (camera.lat - point.lat) * METERS_PER_DEGREE;
  const length = Math.hypot(east, north);
  // Bod môže byť v údajoch nižšie než vykreslený terén, nesmie zakryť sám seba.
  const start = Math.max(point.height, heightAt(point.lon, point.lat)) + clearance;
  for (let distance = FIRST_STEP; distance < length; distance += Math.max(FIRST_STEP, distance * STEP_GROWTH)) {
    const t = distance / length;
    const sight = start + (camera.height - start) * t;
    if (sight > maxHeight) return false;
    const lon = point.lon + (camera.lon - point.lon) * t;
    const lat = point.lat + (camera.lat - point.lat) * t;
    if (heightAt(lon, lat) > sight) return true;
  }
  return false;
}

/** O koľko stupňov mriežka presahuje územie, aby pokryla aj terén medzi krajnými bodmi a kamerou. */
const GRID_MARGIN = 0.1;

/**
 * Zapamätá si výšky v mriežke a medzi nimi dopočítava, zdroj výšok je na tisíce bodov pomalý.
 * @param cellSize rozostup mriežky v metroch, v smere východ–západ je na Slovensku o tretinu hustejšia
 * @param area juhozápad a severovýchod územia, mimo neho sa výšky čítajú vždy nanovo
 */
export function cachedHeights(
  source: HeightAt, cellSize: number, [[west, south], [east, north]]: [[number, number], [number, number]],
): HeightAt {
  const perDegree = METERS_PER_DEGREE / cellSize;
  const left = Math.floor((west - GRID_MARGIN) * perDegree);
  const bottom = Math.floor((south - GRID_MARGIN) * perDegree);
  const columns = Math.ceil((east + GRID_MARGIN) * perDegree) - left + 1;
  const rows = Math.ceil((north + GRID_MARGIN) * perDegree) - bottom + 1;
  // Pole je pri státisícoch čítaní na jeden prepočet výrazne rýchlejšie než Map. NaN = ešte neprečítané.
  const known = new Float32Array(columns * rows).fill(NaN);
  const cell = (x: number, y: number) => {
    const column = x - left;
    const row = y - bottom;
    if (column < 0 || row < 0 || column >= columns || row >= rows) return source(x / perDegree, y / perDegree);
    const index = row * columns + column;
    const height = known[index];
    if (!Number.isNaN(height)) return height;
    return (known[index] = source(x / perDegree, y / perDegree));
  };
  return (lon, lat) => {
    const gridX = lon * perDegree;
    const gridY = lat * perDegree;
    const x = Math.floor(gridX);
    const y = Math.floor(gridY);
    const dx = gridX - x;
    const dy = gridY - y;
    return (cell(x, y) * (1 - dx) + cell(x + 1, y) * dx) * (1 - dy)
      + (cell(x, y + 1) * (1 - dx) + cell(x + 1, y + 1) * dx) * dy;
  };
}
