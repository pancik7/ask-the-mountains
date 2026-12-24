export const CATEGORIES = ['peak', 'saddle', 'hut', 'wilderness_hut', 'spring', 'parking'] as const;
export type Category = (typeof CATEGORIES)[number];

export const REGIONS = ['Mala Fatra', 'Velka Fatra', 'Turiec'] as const;
export type Region = (typeof REGIONS)[number];

export type SortOrder = 'ele_desc' | 'ele_asc' | 'water_asc';

/** Hranica výšky: „nad 1000“ je bez hraničnej hodnoty, „od 1000“ s ňou. */
export interface Bound {
  value: number;
  inclusive: boolean;
}

export interface PoiFilter {
  /** Prázdne pole = všetky kategórie. */
  categories: Category[];
  /** Prázdne pole = celé územie. */
  regions: Region[];
  /** Slová z názvu, stačia ich začiatky a musia platiť všetky. */
  name?: string;
  minEle?: Bound;
  maxEle?: Bound;
  /** Najväčšia vzdialenosť od prameňa v metroch. */
  maxWaterM?: number;
  sort: SortOrder;
  limit?: number;
}

export interface ParseResult {
  filter: PoiFilter;
  /** Časti vety, ktorým parser nerozumel. */
  unknown: string[];
}

/** Voliteľný AI fallback bežiaci v prehliadači. MVP nemá implementáciu. */
export interface NlFallback {
  parse(text: string): Promise<PoiFilter | null>;
}

export interface CompiledQuery {
  sql: string;
  params: (string | number)[];
  /** SQL s dosadenými hodnotami, len na zobrazenie. */
  displaySql: string;
}

export interface Poi {
  id: string;
  name: string | null;
  category: Category;
  region: Region;
  lon: number;
  lat: number;
  ele_m: number;
  has_ele: boolean;
  dist_water_m: number;
}
