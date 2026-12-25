import { REGIONS } from '../types';
import type {
  Category, CompiledQuery, Near, ParseResult, Place, PoiFilter, Region, SortOrder,
} from '../types';

/** Čo znamená „pri prameni“ bez uvedenej vzdialenosti. */
export const NEAR_WATER_M = 400;
/** Čo znamená „pri mieste“ bez uvedenej vzdialenosti: pri obci a pri inom bode. */
export const NEAR_SETTLEMENT_M = 10_000;
export const NEAR_POINT_M = 2000;

const NUM = String.raw`(\d{1,3}(?:[ .]\d{3})+(?!\d)|\d+(?:[.,]\d+)?)`;
const UNIT = String.raw`(?: ?(km|kilomet\w*|m|metr\w*)\b\.?)?(?: ?(?:n\. ?m\.|nad morom|nadmorsk\w* vysk\w*))?`;
const DIST = String.raw`${NUM} ?(km|kilomet\w*|m|metr\w*)\b`;
const WATER = String.raw`(?:pitn\w+ )?(?:najblizs\w+ )?(?:pitn\w+ )?(?:vod(?:a|y|e|u|ou)|pramen\w*|studnick\w*)\b`;
const MAX = String.raw`(?:do|max\.?|maximalne|najviac|menej (?:ako|nez)|blizsie (?:ako|nez)|nie dalej (?:ako|nez)|v okruhu)`;
const FARTHER = String.raw`(?:(?<!nie )dalej (?:ako|nez)|viac (?:ako|nez)|nad|aspon|minimalne|najmenej)`;
const DRINKING = String.raw`pitn\w+`;
const HUT = String.raw`chat(?:a|y|e|u|ou|am|ach|ami)?\b`;
const SHELTER = String.raw`utuln\w*`;

const CATEGORY_WORDS: [RegExp, Category][] = [
  [new RegExp(String.raw`\b${SHELTER}`, 'g'), 'wilderness_hut'],
  [new RegExp(String.raw`\b${HUT}`, 'g'), 'hut'],
  [/\b(?:vrchol\w*|vrch(?:y|ov|u|om|och|mi)?|kop(?:ec|c\w+)|stit\w*|hor(?:a|y|u|ach|am)?)\b/g, 'peak'],
  [/\b(?:sed(?:lo|la|le|lu|lom|iel|lach|lam|lami)|priesmyk\w*)\b/g, 'saddle'],
  [/\b(?:pramen\w*|studnick\w*)\b/g, 'spring'],
  [/\b(?:parkovis\w*|parking\w*)\b/g, 'parking'],
  [/\b(?:smerovnik\w*|rozcestnik\w*|razcest\w*)\b/g, 'guidepost'],
];

const ANY_CATEGORY = CATEGORY_WORDS.map(([pattern]) => pattern.source).join('|');

const REGION_NAMES: [string, Region[]][] = [
  [String.raw`turciansk\w+ kotlin\w*`, ['Turiec']],
  [String.raw`mal\w+ (?:a|aj|i) velk\w+ fatr\w*|velk\w+ (?:a|aj|i) mal\w+ fatr\w*`, ['Mala Fatra', 'Velka Fatra']],
  [String.raw`mal\w+ fatr\w*`, ['Mala Fatra']],
  [String.raw`velk\w+ fatr\w*`, ['Velka Fatra']],
  [String.raw`(?:ob\w+ )?fat(?:r\w*|ier)`, ['Mala Fatra', 'Velka Fatra']],
];
const NOT = String.raw`(?:okrem|mimo|bez|nie)(?: (?:su|je))?(?: (?:v|vo|z|zo|na|pri|nad|pod))?`;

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
/** Druh miesta pred jeho názvom: „pri rázcestí Podsuchá“, „pri vrchole Chleb“. */
const PLACE_KIND = /^(?:razcest|smerovnik|rozcestnik|vrchol)\w* /;
/** Predložky označujú vzťah k miestu, ten nepodporujeme. */
const PREPOSITIONS = new Set('pri pod nad pred medzi okolo blizko vedla nedaleko'.split(' '));

/** Prípony, ktorými sa názov líši od svojho skloňovaného tvaru. Diakritika je už odstránená. */
const ENDINGS = 'a|e|i|o|u|y|ie|ia|iu|om|em|im|ym|ou|ej|ov|ach|iach|och|ich|ych|ami|iami|mi|ymi|imi|am|iam|eho|emu';

/** Vzor na všetky tvary slova: Martin – Martine, Ružomberok – Ružomberku, Vrútky – Vrútok. */
function inflected(word: string): RegExp {
  const stem = word.length > 3 ? word.replace(/(?:ie|ia|[aeiouy])$/, '') : word;
  const stems = [
    stem,
    stem.replace(/([^aeiouy])[eo]([ckln])$/, '$1$2'),
    ...['o', 'e', 'ie'].map((vowel) => stem.replace(/([^aeiouy])([ckln])$/, `$1${vowel}$2`)),
  ].filter((item) => item.length >= 3);
  return new RegExp(stems.length ? `^(?:${word}|(?:${[...new Set(stems)].join('|')})(?:${ENDINGS})?)$` : `^${word}$`);
}

/** Názvy ako „Prameň“ alebo „Sedlo“ by zmenili význam bežných viet. */
function isGeneric(words: string[]): boolean {
  const patterns = [WATER, ANY_CATEGORY, ...REGION_NAMES.map(([pattern]) => pattern)];
  return patterns.reduce((text, pattern) =>
    text.replace(new RegExp(String.raw`\b(?:${pattern})`, 'g'), ''), words.join(' ')).trim() === '';
}

export interface IndexedPlace extends Place {
  words: string[];
  patterns: RegExp[];
}

export function indexPlaces(places: Place[]): IndexedPlace[] {
  return places
    .map((place) => ({ ...place, words: wordsOf(place.name) }))
    .filter(({ words }) => !isGeneric(words))
    .map((place) => ({ ...place, patterns: place.words.map(inflected) }));
}

/** Nájde miesto podľa celého názvu. Presný tvar má prednosť pred skloňovaným, obec pred bodom, bod pred smerovníkom. */
export function findPlace(text: string, places: IndexedPlace[]): Near | undefined {
  const words = wordsOf(text);
  let found = places.filter(({ patterns }) =>
    patterns.length === words.length && patterns.every((pattern, i) => pattern.test(words[i])));
  const prefer = (test: (place: IndexedPlace) => boolean) => {
    if (found.some(test)) found = found.filter(test);
  };
  prefer((place) => place.words.join(' ') === words.join(' '));
  prefer((place) => place.settlement);
  prefer((place) => !place.guidepost);
  if (!found.length) return undefined;
  return {
    name: [...new Set(found.map((place) => place.name))].join(' / '),
    points: found.map(({ lon, lat }) => [lon, lat]),
    maxM: found[0].settlement ? NEAR_SETTLEMENT_M : NEAR_POINT_M,
  };
}

function toNumber(text: string, unit?: string): number {
  // Bodka alebo medzera pred trojicou číslic oddeľuje tisíce: 1 500, 1.500.
  const value = Number(text.replace(/[ .](?=\d{3}(?!\d))/g, '').replace(',', '.'));
  return unit?.startsWith('k') ? value * 1000 : value;
}

export function parseQuery(
  input: string, names: NameIndex = NO_NAMES, places: IndexedPlace[] = [],
): ParseResult {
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

  // Vylúčiť sa dá len územie. Ostatné vylúčenia nepodporujeme, nesmú sa zmeniť na opak.
  take(String.raw`(?:okrem|bez|nie) (?:sukromn\w+|nepristupn\w+)|verejn\w+|pristupn\w+`, () => {
    filter.publicOnly = true;
  });
  take(`${NOT} ${DRINKING} (?:vod\\w*|pramen\\w*|studnick\\w*)`, reject);
  const excluded = new Set<Region>();
  const exclusions: RegExpMatchArray[] = [];
  for (const [pattern, found] of REGION_NAMES) {
    take(`${NOT} (?:${pattern})`, (m) => {
      exclusions.push(m);
      found.forEach((region) => excluded.add(region));
    });
  }
  take(String.raw`${NOT} (?!dalej (?:ako|nez))(?:${NUM}(?: ?(?:km|kilomet\w*|m|metr\w*)\b)?|[a-z]+)`, reject);

  if (new RegExp(String.raw`\b${DRINKING}`).test(rest)) filter.drinkingOnly = true;
  // „Pramene s pitnou vodou“ sú pramene, nie okolie prameňa.
  take(String.raw`(?:pramen\w*|studnick\w*) (?:s|so) ${DRINKING} vod\w+`, () => addCategory('spring'));

  // Okolie miesta: „pri Martine“, „do 5 km od Martina“. Názov môže mať viac slov, skúša sa od najdlhšieho.
  const nearPlace = new RegExp(String.raw`\b(?:(${FARTHER}) |${MAX} )?(?:${DIST} (?:od|k|ku)`
    + String.raw`|(?:pri|blizko|vedla|nedaleko|okolo|(?:v )?okoli)(?: od| k| ku)?) `, 'g');
  for (const match of [...rest.matchAll(nearPlace)]) {
    let from = match.index + match[0].length;
    from += PLACE_KIND.exec(rest.slice(from))?.[0].length ?? 0;
    const words = [...(/^[\p{L}\d]+(?:[ .'’-]+[\p{L}\d]+){0,5}/u.exec(rest.slice(from))?.[0] ?? '').matchAll(/[\p{L}\d]+/gu)];
    for (let count = words.length; count > 0; count--) {
      const last = words[count - 1];
      let end = from + last.index + last[0].length;
      const near = findPlace(rest.slice(from, end), places);
      if (!near) continue;
      if (match[2]) near.maxM = toNumber(match[2], match[3]);
      else {
        // „pri Martine do 5 km“. V metroch by to mohla byť nadmorská výška.
        const after = new RegExp(String.raw`^ ${MAX} ${NUM} ?(km|kilomet\w*)\b`).exec(rest.slice(end));
        if (after) {
          near.maxM = toNumber(after[1], after[2]);
          end += after[0].length;
        }
      }
      // Opačný smer a druhé miesto nepodporujeme.
      if (match[1] || filter.near) unknown.push({ at: match.index, text: original.slice(match.index, end) });
      else filter.near = near;
      rest = rest.slice(0, match.index) + '|'.repeat(end - match.index) + rest.slice(end);
      break;
    }
  }

  // 1. Vzdialenosť od prameňa. Opačný smer („ďalej ako“) a iné ciele nepodporujeme.
  take(String.raw`${FARTHER} ${DIST} (?:od|k|ku) ${WATER}`, reject);
  take(String.raw`(?:${MAX} )?${DIST} (?:od|k|ku) ${WATER}`, (m) => setWater(toNumber(m[1], m[2])));
  take(String.raw`(?:(?:s|so|od) ${WATER}|vod(?:a|y|u|ou)) ${MAX} ${DIST}`, (m) => setWater(toNumber(m[1], m[2])));
  take(String.raw`(?:${MAX} )?${DIST} (?:od|k|ku) (?!\d)[a-z]+`, reject);
  take(String.raw`(?:pramen\w*|${DRINKING} vod\w+) (?:pri|blizko|vedla|nedaleko) (?:(${HUT})|${SHELTER})`, (m) => {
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
  take(String.raw`(?:(nad|vyssie (?:ako|nez)|viac (?:ako|nez)|vyse)|od|aspon|minimalne|najmenej|min\.?) ${NUM}${UNIT}`, (m) => {
    filter.minEle = { value: toNumber(m[2], m[3]), inclusive: !m[1] };
  });
  take(String.raw`(?:(pod|nizsie (?:ako|nez)|menej (?:ako|nez))|do|maximalne|max\.?) ${NUM}${UNIT}`, (m) => {
    filter.maxEle = { value: toNumber(m[2], m[3]), inclusive: !m[1] };
  });

  // 3. Radenie a počet.
  let single = false;
  take(String.raw`naj(vyss|nizs)(ie sedlo\b|i\b|ia\b|iu\b|\w*)`, (m) => {
    filter.sort = m[1] === 'vyss' ? 'ele_desc' : 'ele_asc';
    if (m[2] === 'ie sedlo') addCategory('saddle');
    single ||= ['ie sedlo', 'i', 'ia', 'iu'].includes(m[2]);
  });
  // Samotné číslo je počet, len ak za ním ide kategória alebo „naj…“. Inak ho priznáme ako nepochopené.
  const count = String.raw`(\d+)\b(?! ?(?:km|kilomet\w*|m|metr\w*)\b)(?![.,]\d)`;
  take(String.raw`(?:top|prv\w+|najviac) ?${count}|${count}(?= (?:horsk\w+ |turistick\w+ |${DRINKING} )?(?:\||naj|${ANY_CATEGORY}))`, (m) => {
    const limit = Number(m[1] ?? m[2]);
    if (limit > 0 && filter.limit === undefined) filter.limit = limit;
    else reject(m);
  });
  if (single) filter.limit ??= 1;

  // 4. Územie. Turiec znamená celé územie, preto má prednosť pred časťami.
  let wholeArea = false;
  const regions = new Set<Region>();
  take(REGION_NAMES[0][0], () => regions.add('Turiec'));
  take(String.raw`tur(?:iec|ca|ci|cu|com)\b|cel\w+ uzem\w+`, () => {
    wholeArea = true;
  });
  for (const [pattern, found] of REGION_NAMES.slice(1)) {
    take(pattern, () => found.forEach((region) => regions.add(region)));
  }
  if (!wholeArea) filter.regions = [...regions];
  if (excluded.size) {
    const from = filter.regions.length ? filter.regions : REGIONS;
    const kept = from.filter((region) => !excluded.has(region));
    // Prázdny zoznam znamená celé územie, preto rozpor len priznáme.
    if (kept.length) filter.regions = kept;
    else exclusions.forEach(reject);
  }

  // 5. Kategórie a zvyšné slová.
  take(String.raw`${DRINKING} vod\w+`, () => addCategory('spring'));
  take(DRINKING, () => {});
  for (const [pattern, category] of CATEGORY_WORDS) take(pattern, () => addCategory(category));
  if (!filter.categories.length) {
    if (filter.publicOnly) filter.categories.push('hut', 'wilderness_hut');
    else if (filter.drinkingOnly && filter.maxWaterM === undefined) filter.categories.push('spring');
  }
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
  if ((nameWords.length || unknown.length || filter.near) && names.full.has(wordsOf(original).join(' '))) {
    return { filter: { categories: [], regions: [], sort: 'ele_desc', name: original }, unknown: [] };
  }

  unknown.sort((a, b) => a.at - b.at);
  return { filter, unknown: unknown.map((part) => part.text) };
}

/** Či veta určila, čo hľadať. Samotné radenie a počet nestačia. */
export const hasConditions = (filter: PoiFilter): boolean =>
  filter.categories.length > 0 || filter.regions.length > 0 || filter.name !== undefined
  || filter.near !== undefined || filter.minEle !== undefined || filter.maxEle !== undefined || filter.maxWaterM !== undefined;

/** Zrušiteľné podmienky filtra. Kategórie majú vlastné tlačidlá, radenie výsledky neobmedzuje. */
const RELEASABLE = ['name', 'near', 'minEle', 'maxEle', 'maxWaterM', 'drinkingOnly', 'publicOnly', 'limit'] as const;

/** Či úprava filtra niektorú podmienku zrušila. */
export const releasesCondition = (before: PoiFilter, after: PoiFilter): boolean =>
  after.regions.length < before.regions.length
  || RELEASABLE.some((key) => before[key] !== undefined && after[key] === undefined);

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

  let columns = 'id, name, category, region, lon, lat, ele_m, has_ele, dist_water_m,\n  dist_drinking_m, access, drinking_water, has_guidepost, host_id';
  const waterColumn = filter.drinkingOnly ? 'dist_drinking_m' : 'dist_water_m';
  if (filter.near) {
    // Vzdušná vzdialenosť na guli (haversine), pri viacerých bodoch platí najbližší.
    const distances = filter.near.points.map(([lon, lat]) => {
      const [first, second, third] = [bind(lat), bind(lat), bind(lon)];
      return `2 * 6371008.8 * asin(sqrt(pow(sin(radians(lat - ${first}) / 2), 2)`
        + ` + cos(radians(lat)) * cos(radians(${second})) * pow(sin(radians(lon - ${third}) / 2), 2)))`;
    });
    columns += `,\n  least(${distances.join(',\n    ')}) AS dist_place_m`;
    where.push(`dist_place_m <= ${bind(filter.near.maxM)}`);
  }
  if (filter.categories.length) where.push(`category IN (${filter.categories.map(bind).join(', ')})`);
  // Smerovníkov je veľa, bez zvolenej kategórie sa nájdu len podľa názvu.
  else if (!filter.name) where.push("category <> 'guidepost'");
  if (filter.publicOnly) where.push("coalesce(access, 'yes') = 'yes'");
  if (filter.drinkingOnly) where.push("(category <> 'spring' OR drinking_water = 'yes')");
  if (filter.regions.length) where.push(`region IN (${filter.regions.map(bind).join(', ')})`);
  for (const word of wordsOf(filter.name ?? '')) {
    where.push(`regexp_matches(strip_accents(lower(name)), ${bind(`\\b${word}`)})`);
  }
  if (filter.minEle) where.push(`ele_m ${filter.minEle.inclusive ? '>=' : '>'} ${bind(filter.minEle.value)}`);
  if (filter.maxEle) where.push(`ele_m ${filter.maxEle.inclusive ? '<=' : '<'} ${bind(filter.maxEle.value)}`);
  if (filter.maxWaterM !== undefined) where.push(`${waterColumn} <= ${bind(filter.maxWaterM)}`);

  let sql = `WITH found AS (\nSELECT ${columns}\nFROM poi`;
  if (where.length) sql += `\nWHERE ${where.join('\n  AND ')}`;
  // Smerovník pri nájdenom vrchole či chate sa neopakuje, bod má namiesto neho štítok.
  sql += '\n)\nSELECT * EXCLUDE (host_id),\n  (SELECT string_agg(g.name, \' · \' ORDER BY g.name <> found.name, g.name) FROM poi g WHERE g.host_id = found.id) AS guidepost_names\nFROM found\nWHERE host_id IS NULL OR host_id NOT IN (SELECT id FROM found)';
  // Pri hľadaní podľa názvu ide vrchol či chata pred rovnomenným smerovníkom.
  const guidepostsLast = filter.name && !filter.categories.length ? "category = 'guidepost', " : '';
  sql += `\nORDER BY ${guidepostsLast}${ORDER_BY[filter.sort].replace('dist_water_m', waterColumn)}, id`;
  if (filter.limit !== undefined) sql += `\nLIMIT ${bind(filter.limit)}`;

  let next = 0;
  const displaySql = sql.replace(/\?/g, () => {
    const value = params[next++];
    return typeof value === 'number' ? String(value) : `'${value.replace(/'/g, "''")}'`;
  });
  return { sql, params, displaySql };
}
