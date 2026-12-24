import type { Category, CompiledQuery, ParseResult, PoiFilter, Region, SortOrder } from '../types';

/** Čo znamená „pri prameni“ bez uvedenej vzdialenosti. */
export const NEAR_WATER_M = 400;

const NUM = String.raw`(\d{1,3}(?:[ .]\d{3})+(?!\d)|\d+(?:[.,]\d+)?)`;
const UNIT = String.raw`(?: ?(km|m|metr\w*)\b\.?)?(?: ?(?:n\. ?m\.|nad morom|nadmorsk\w* vysk\w*))?`;
const DIST = String.raw`${NUM} ?(km|m|metr\w*)\b`;
const WATER = String.raw`(?:najblizs\w+ )?(?:vod(?:a|y|e|u|ou)|pramen\w*|studnick\w*)\b`;
const MAX = String.raw`(?:do|max\.?|maximalne|najviac|menej ako|blizsie ako|nie dalej ako|v okruhu)`;
const HUT = String.raw`chat(?:a|y|e|u|ou|am|ach|ami)?\b`;
const SHELTER = String.raw`utuln\w*`;

const CATEGORY_WORDS: [RegExp, Category][] = [
  [new RegExp(String.raw`\b${SHELTER}`, 'g'), 'wilderness_hut'],
  [new RegExp(String.raw`\b${HUT}`, 'g'), 'hut'],
  [/\b(?:vrchol\w*|vrch(?:y|ov|u|om|och|mi)?|kop(?:ec|c\w+)|stit\w*|hor(?:a|y|u|ach|am)?)\b/g, 'peak'],
  [/\b(?:sed(?:lo|la|le|lu|lom|iel|lach|lam|lami)|priesmyk\w*)\b/g, 'saddle'],
  [/\b(?:pramen\w*|studnick\w*)\b/g, 'spring'],
  [/\b(?:parkovis\w*|parking\w*)\b/g, 'parking'],
];

const FILLER = new Set(
  ('ukaz ukazte zobraz zobrazte najdi najdite hladaj hladam vyhladaj daj chcem vidiet mi nam prosim ' +
    'vsetky vsetkych ktore ktory ktora ktorych co kde su je sa lezia leziace nachadzaju maju ake aky aka ' +
    'a aj i v vo na s so z zo top horske horska horskych turisticke turistickych ' +
    'polozene polozenych vyska vysky vyske vyskou nadmorska nadmorskej nadmorskou okoli').split(' '),
);

/** Malé písmená bez diakritiky, dĺžka textu sa nemení, aby sedeli pozície slov. */
function fold(text: string): string {
  return Array.from(text, (ch) => {
    if (/\s/.test(ch)) return ' ';
    const base = ch.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
    return base.length === ch.length ? base : ch;
  }).join('');
}

const wordsOf = (text: string): string[] => fold(text.normalize('NFC')).match(/[\p{L}\d]+/gu) ?? [];

/** Názvy v dátach, podľa ktorých parser spozná, že slovo je z názvu. */
export interface NameIndex {
  words: string[];
  /** Celé názvy ako slová oddelené medzerou. */
  full: ReadonlySet<string>;
}

export function indexNames(names: string[]): NameIndex {
  const split = names.map(wordsOf);
  return { words: [...new Set(split.flat())], full: new Set(split.map((words) => words.join(' '))) };
}

const NO_NAMES = indexNames([]);
/** Kratšie začiatky slov by sa zhodovali takmer s čímkoľvek. */
const MIN_NAME_LENGTH = 3;
/** Predložky označujú vzťah k miestu, ten nepodporujeme. */
const PREPOSITIONS = new Set('pri pod nad pred medzi okolo blizko vedla nedaleko'.split(' '));

function toNumber(text: string, unit?: string): number {
  // Bodka alebo medzera pred trojicou číslic oddeľuje tisíce: 1 500, 1.500.
  const value = Number(text.replace(/[ .](?=\d{3}(?!\d))/g, '').replace(',', '.'));
  return unit === 'km' ? value * 1000 : value;
}

export function parseQuery(input: string, names: NameIndex = NO_NAMES): ParseResult {
  const original = input.normalize('NFC').replace(/\s+/g, ' ').trim();
  let rest = fold(original);
  const filter: PoiFilter = { categories: [], regions: [], sort: 'ele_desc' };
  const unknown: { at: number; text: string }[] = [];

  /** Spracuje všetky výskyty a nahradí ich medzerami, aby sa nepoužili dvakrát. */
  function take(pattern: string | RegExp, onMatch: (m: RegExpMatchArray) => void): void {
    const regex = typeof pattern === 'string' ? new RegExp(String.raw`\b(?:${pattern})`, 'g') : pattern;
    for (const match of [...rest.matchAll(regex)]) {
      onMatch(match);
      const start = match.index;
      // Znak | oddeľuje spotrebované časti, aby sa cez ne nespájali ďalšie vzory.
      rest = rest.slice(0, start) + '|'.repeat(match[0].length) + rest.slice(start + match[0].length);
    }
  }
  const reject = (m: RegExpMatchArray) => {
    unknown.push({ at: m.index!, text: original.slice(m.index!, m.index! + m[0].length) });
  };
  const addCategory = (category: Category) => {
    if (!filter.categories.includes(category)) filter.categories.push(category);
  };
  const setWater = (meters: number) => {
    filter.maxWaterM = Math.min(filter.maxWaterM ?? Infinity, meters);
  };

  // Vylučovanie nepodporujeme, nesmie sa zmeniť na opak.
  take(String.raw`(?:okrem|bez|nie) (?!dalej ako)[a-z]+`, reject);

  // 1. Vzdialenosť od prameňa. Opačný smer („ďalej ako“) a iné ciele nepodporujeme.
  take(String.raw`(?:dalej ako|viac ako|nad|aspon|minimalne|najmenej) ${DIST} (?:od|k|ku) ${WATER}`, reject);
  take(String.raw`(?:${MAX} )?${DIST} (?:od|k|ku) ${WATER}`, (m) => setWater(toNumber(m[1], m[2])));
  take(String.raw`(?:(?:s|so|od) ${WATER}|vod(?:a|y|u|ou)) ${MAX} ${DIST}`, (m) => setWater(toNumber(m[1], m[2])));
  take(String.raw`(?:${MAX} )?${DIST} (?:od|k|ku) (?!\d)[a-z]+`, reject);
  take(String.raw`pramen\w* (?:pri|blizko|vedla|nedaleko) (?:(${HUT})|${SHELTER})`, (m) => {
    if (m[1]) addCategory('hut');
    addCategory('wilderness_hut');
    setWater(NEAR_WATER_M);
  });
  take(String.raw`najblizs\w+ (?:k|ku|od) ${WATER}`, () => {
    filter.sort = 'water_asc';
  });
  take(String.raw`(?:(?:pri|blizko|vedla|nedaleko)(?: od| k| ku)?|s|so) ${WATER}`, () => setWater(NEAR_WATER_M));

  // 2. Nadmorská výška.
  take(String.raw`(?:od|medzi) ${NUM}${UNIT} (?:do|a|az) ${NUM}${UNIT}`, (m) => {
    const values = [toNumber(m[1], m[2]), toNumber(m[3], m[4])].sort((a, b) => a - b);
    filter.minEle = { value: values[0], inclusive: true };
    filter.maxEle = { value: values[1], inclusive: true };
  });
  take(String.raw`(?:(nad|vyssie ako|viac ako|vyse)|od|aspon|minimalne|najmenej|min\.?) ${NUM}${UNIT}`, (m) => {
    filter.minEle = { value: toNumber(m[2], m[3]), inclusive: !m[1] };
  });
  take(String.raw`(?:(pod|nizsie ako|menej ako)|do|maximalne|max\.?) ${NUM}${UNIT}`, (m) => {
    filter.maxEle = { value: toNumber(m[2], m[3]), inclusive: !m[1] };
  });

  // 3. Radenie a počet.
  let single = false;
  take(String.raw`naj(vyss|nizs)(ie sedlo\b|i\b|ia\b|iu\b|\w*)`, (m) => {
    filter.sort = m[1] === 'vyss' ? 'ele_desc' : 'ele_asc';
    if (m[2] === 'ie sedlo') addCategory('saddle');
    single ||= ['ie sedlo', 'i', 'ia', 'iu'].includes(m[2]);
  });
  take(String.raw`(?:(?:top|prv\w+|najviac) ?)?(\d+)\b(?! ?(?:km|m|metr\w*)\b)(?![.,]\d)`, (m) => {
    const limit = Number(m[1]);
    if (limit > 0 && filter.limit === undefined) filter.limit = limit;
    else reject(m);
  });
  if (single) filter.limit ??= 1;

  // 4. Územie. Turiec znamená celé územie, preto má prednosť pred časťami.
  let wholeArea = false;
  const regions = new Set<Region>();
  take(String.raw`turciansk\w+ kotlin\w*`, () => regions.add('Turiec'));
  take(String.raw`tur(?:iec|ca|ci|cu|com)\b|cel\w+ uzem\w+`, () => {
    wholeArea = true;
  });
  take(String.raw`mal\w+ (?:a|aj|i) velk\w+ fatr\w*|velk\w+ (?:a|aj|i) mal\w+ fatr\w*`, () =>
    regions.add('Mala Fatra').add('Velka Fatra'));
  take(String.raw`mal\w+ fatr\w*`, () => regions.add('Mala Fatra'));
  take(String.raw`velk\w+ fatr\w*`, () => regions.add('Velka Fatra'));
  take(String.raw`(?:ob\w+ )?fat(?:r\w*|ier)`, () => regions.add('Mala Fatra').add('Velka Fatra'));
  if (!wholeArea) filter.regions = [...regions];

  // 5. Kategórie a zvyšné slová.
  for (const [pattern, category] of CATEGORY_WORDS) take(pattern, () => addCategory(category));
  const isName = (word?: string) => word !== undefined && word.length >= MIN_NAME_LENGTH
    && !FILLER.has(word) && !PREPOSITIONS.has(word) && names.words.some((name) => name.startsWith(word));
  const left = [...rest.matchAll(/[\p{L}\d]+/gu)];
  const nameWords: string[] = [];
  left.forEach((match, i) => {
    const [word] = match;
    if (isName(word)) nameWords.push(original.slice(match.index, match.index + word.length));
    // „pod“ býva súčasťou názvu, napríklad Chata pod Chlebom.
    else if (!FILLER.has(word) && !(word === 'pod' && isName(left[i + 1]?.[0]))) reject(match);
  });
  if (nameWords.length) filter.name = nameWords.join(' ');

  // Celý názov má prednosť pred významom jeho slov: Mirova chata je v dátach útulňa.
  // Veta bez zvyšných slov je bežný dotaz, napríklad „Veľká Fatra“ je územie.
  if ((nameWords.length || unknown.length) && names.full.has(wordsOf(original).join(' '))) {
    return { filter: { categories: [], regions: [], sort: 'ele_desc', name: original }, unknown: [] };
  }

  unknown.sort((a, b) => a.at - b.at);
  return { filter, unknown: unknown.map((part) => part.text) };
}

const ORDER_BY: Record<SortOrder, string> = {
  ele_desc: 'ele_m DESC',
  ele_asc: 'ele_m ASC',
  water_asc: 'dist_water_m ASC, ele_m DESC',
};

export function compileFilterToSql(filter: PoiFilter): CompiledQuery {
  const params: (string | number)[] = [];
  const where: string[] = [];
  const bind = (value: string | number) => {
    params.push(value);
    return '?';
  };

  if (filter.categories.length) where.push(`category IN (${filter.categories.map(bind).join(', ')})`);
  if (filter.regions.length) where.push(`region IN (${filter.regions.map(bind).join(', ')})`);
  for (const word of wordsOf(filter.name ?? '')) {
    where.push(`regexp_matches(strip_accents(lower(name)), ${bind(`\\b${word}`)})`);
  }
  if (filter.minEle) where.push(`ele_m ${filter.minEle.inclusive ? '>=' : '>'} ${bind(filter.minEle.value)}`);
  if (filter.maxEle) where.push(`ele_m ${filter.maxEle.inclusive ? '<=' : '<'} ${bind(filter.maxEle.value)}`);
  if (filter.maxWaterM !== undefined) where.push(`dist_water_m <= ${bind(filter.maxWaterM)}`);

  let sql = 'SELECT id, name, category, region, lon, lat, ele_m, has_ele, dist_water_m\nFROM poi';
  if (where.length) sql += `\nWHERE ${where.join('\n  AND ')}`;
  sql += `\nORDER BY ${ORDER_BY[filter.sort]}, id`;
  if (filter.limit !== undefined) sql += `\nLIMIT ${bind(filter.limit)}`;

  let next = 0;
  const displaySql = sql.replace(/\?/g, () => {
    const value = params[next++];
    return typeof value === 'number' ? String(value) : `'${value.replace(/'/g, "''")}'`;
  });
  return { sql, params, displaySql };
}
