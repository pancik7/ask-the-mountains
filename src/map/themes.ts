/** Skupiny vrstiev. Poradie platí aj v ovládaní. */
export const LAYER_GROUPS =
  ['trails', 'guideposts', 'landcover', 'relief', 'buildings', 'water', 'paths', 'hillshade'] as const;
export type LayerGroup = (typeof LAYER_GROUPS)[number];

export const THEME_IDS = ['tourist', 'elevation', 'light', 'dark'] as const;
export type ThemeId = (typeof THEME_IDS)[number];

export type TrailColor = 'red' | 'blue' | 'green' | 'yellow' | 'other';

/** Vzhľad mapy. Ďalší štýl je len ďalší objekt s inými hodnotami. */
export interface MapTheme {
  /** Vrstvy, ktoré k štýlu patria. Ostatné sa nekreslia ani neponúkajú. */
  layers: readonly LayerGroup[];
  background: string;
  settlement: string;
  building: string;
  /** Len pre štýly s vrstvou landcover. */
  landcover?: { wood: string; grass: string; farmland: string; rock: string; sand: string; wetland: string };
  /** Len pre štýly s vrstvou relief: [meter nad morom, farba]. */
  relief?: [number, string][];
  water: string;
  waterway: string;
  waterLabel: string;
  path: string;
  /** Bez hodnoty ostanú farby podkladu OpenFreeMap. */
  roads?: { fill: string; casing: string };
  labels?: { text: string; halo: string };
  hillshade: { exaggeration: number; shadow: string; highlight: string };
  trails: Record<TrailColor, string>;
  trailCasing: string;
  /** Symbol a názov smerovníka s obrysom. */
  guidepost: { color: string; halo: string };
  /** Hranica územia a stlmenie mapy mimo neho. */
  area: { border: string; borderCasing: string; outside: string; outsideOpacity: number; outsideLabelFade: number };
}

/** Spoločné farby Turistického a Výškového štýlu. */
const warm = {
  background: '#f4f1e6',
  settlement: '#e6dfd3',
  building: '#cdc3b4',
  water: '#9ccbe8',
  waterway: '#4d9bd0',
  waterLabel: '#2a6f9f',
  path: '#8a6b4a',
  trails: { red: '#d7261e', blue: '#1f5fd0', green: '#0a8a34', yellow: '#f2c200', other: '#6f6f6f' },
  trailCasing: '#ffffff',
  guidepost: { color: '#44545c', halo: '#ffffff' },
  area: {
    border: '#2b3a42', borderCasing: '#ffffff', outside: '#f4f1e6', outsideOpacity: 0.7, outsideLabelFade: 0.45,
  },
};

const tourist: MapTheme = {
  ...warm,
  layers: ['trails', 'guideposts', 'landcover', 'buildings', 'water', 'paths', 'hillshade'],
  landcover: {
    wood: '#b9d3a3',
    grass: '#e2ecc0',
    farmland: '#f5f0d8',
    rock: '#cfccc6',
    sand: '#efe3b8',
    wetland: '#c3dccb',
  },
  hillshade: { exaggeration: 0.4, shadow: '#4b5340', highlight: '#fffdf2' },
};

const elevation: MapTheme = {
  ...warm,
  layers: ['trails', 'guideposts', 'relief', 'water', 'paths', 'hillshade'],
  relief: [
    [350, '#7fb883'], [600, '#b5d493'], [800, '#e6e3a6'], [1000, '#e2bd80'],
    [1200, '#c99463'], [1400, '#ad7a56'], [1600, '#dccfc4'], [1700, '#ffffff'],
  ],
  hillshade: { exaggeration: 0.45, shadow: '#4a4038', highlight: '#ffffff' },
};

const light: MapTheme = {
  ...warm,
  layers: ['trails', 'guideposts', 'buildings', 'water', 'paths', 'hillshade'],
  background: '#f2f3f0',
  settlement: '#e9e9e5',
  building: '#dcdcd7',
  water: '#c3d6de',
  waterway: '#a3c1ce',
  waterLabel: '#6a8b9a',
  path: '#a9a39a',
  hillshade: { exaggeration: 0.4, shadow: '#3d4a4f', highlight: '#ffffff' },
  area: { ...warm.area, outside: '#f2f3f0' },
};

const dark: MapTheme = {
  layers: ['trails', 'guideposts', 'buildings', 'water', 'paths', 'hillshade'],
  background: '#1c262a',
  settlement: '#273237',
  building: '#3b484d',
  water: '#17394e',
  waterway: '#3f86b5',
  waterLabel: '#7fb6d8',
  path: '#93806a',
  roads: { fill: '#4a585e', casing: '#222c30' },
  labels: { text: '#d5e0e3', halo: '#10181b' },
  hillshade: { exaggeration: 0.55, shadow: '#04080a', highlight: '#5d7078' },
  trails: { red: '#ff5a4f', blue: '#5c9dff', green: '#3ecf6b', yellow: '#ffd633', other: '#a5b1b6' },
  trailCasing: '#0b1114',
  guidepost: { color: '#c9d6da', halo: '#10181b' },
  area: {
    border: '#f2b35e', borderCasing: '#0b1114', outside: '#0b1114', outsideOpacity: 0.65, outsideLabelFade: 0.45,
  },
};

export const THEMES: Record<ThemeId, MapTheme> = { tourist, elevation, light, dark };
export const DEFAULT_THEME: ThemeId = 'tourist';
