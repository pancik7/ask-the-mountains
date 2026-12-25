import chevronIcon from '../icons/chevron_left.svg?raw';
import locationIcon from '../icons/location_searching.svg?raw';
import tuneIcon from '../icons/tune.svg?raw';
import { hasConditions, releasesCondition } from '../db/nlParser';
import { OSM_DATA_DATE } from '../map/config';
import { MARKER_URLS } from '../map/icons';
import { CATEGORIES, REGIONS } from '../types';
import type {
  Bound, Category, Near, ParseResult, Poi, PoiFilter, Region, SortOrder,
} from '../types';

const CATEGORY_LABELS: Record<Category, { many: string; one: string; unnamed: string }> = {
  peak: { many: 'Vrcholy', one: 'Vrchol', unnamed: 'Vrchol bez názvu' },
  saddle: { many: 'Sedlá', one: 'Sedlo', unnamed: 'Sedlo bez názvu' },
  hut: { many: 'Chaty', one: 'Chata', unnamed: 'Chata bez názvu' },
  wilderness_hut: { many: 'Útulne', one: 'Útulňa', unnamed: 'Útulňa bez názvu' },
  spring: { many: 'Pramene', one: 'Prameň', unnamed: 'Prameň bez názvu' },
  parking: { many: 'Parkoviská', one: 'Parkovisko', unnamed: 'Parkovisko bez názvu' },
  guidepost: { many: 'Smerovníky', one: 'Smerovník', unnamed: 'Smerovník bez názvu' },
};

/** Prístup a pitnosť z OSM. Chýbajúci údaj sa priznáva, neznamená „áno“. */
const ACCESS_LABELS = { yes: 'verejná', permit: 'len na povolenie', private: 'súkromná', no: 'neprístupná' };
const DRINKING_LABELS = { yes: 'pitný podľa OSM', conditional: 'pitný s podmienkou', no: 'nepitný' };
/** Farba štítka podľa hodnoty, bez údaja ostáva sivý. */
const BADGE_CLASSES = { yes: 'badge ok', permit: 'badge limited', conditional: 'badge limited', private: 'badge warn', no: 'badge warn' };

function poiBadge(poi: Poi): HTMLElement | undefined {
  if (poi.category === 'hut' || poi.category === 'wilderness_hut') {
    const { access } = poi;
    return el('span', {
      className: access ? BADGE_CLASSES[access] : 'badge',
      textContent: access ? ACCESS_LABELS[access] : 'prístup neuvedený',
    });
  }
  if (poi.category === 'spring') {
    const { drinking_water: drinking } = poi;
    return el('span', {
      className: drinking ? BADGE_CLASSES[drinking] : 'badge',
      textContent: drinking ? DRINKING_LABELS[drinking] : 'pitnosť neuvedená',
    });
  }
  return undefined;
}

const REGION_LABELS: Record<Region, string> = {
  'Mala Fatra': 'Malá Fatra',
  'Velka Fatra': 'Veľká Fatra',
  Turiec: 'Turčianska kotlina',
};

const SORT_LABELS: Record<SortOrder, string> = {
  ele_desc: 'od najvyšších',
  ele_asc: 'od najnižších',
  water_asc: 'najbližšie k prameňu',
};

const SCENARIOS = [
  'Útulne nad 1 200 m', 'Vrcholy nad 1 500 m', 'Chaty pri Martine', 'Chaty pri prameni', 'Top 5 sediel',
];
const DEFAULT_SORT: SortOrder = 'ele_desc';
const MAX_ROWS = 200;

const meters = new Intl.NumberFormat('sk-SK', { maximumFractionDigits: 0 });
const kilometers = new Intl.NumberFormat('sk-SK', { maximumFractionDigits: 1 });
const distance = (value: number) =>
  (value < 1000 ? `${meters.format(value)} m` : `${kilometers.format(value / 1000)} km`);

export interface PanelHandlers {
  /** Používateľ odoslal vetu. */
  onText(text: string): void;
  /** Používateľ upravil štítky. */
  onFilter(filter: PoiFilter): void;
  /** Používateľ vypol poslednú kategóriu. */
  onNoCategory(filter: PoiFilter): void;
  /** Nájde miesto, ktoré používateľ napísal do štítka. */
  findPlace(text: string): Near | undefined;
  /** Používateľ vybral výsledok v zozname. */
  onSelect(poi: Poi): void;
  /** Používateľ chce vidieť všetky výsledky na mape. */
  onShowAll(): void;
}

const poiName = (poi: Poi) => poi.name ?? CATEGORY_LABELS[poi.category].unnamed;
// Vlnovka označuje výšku z modelu terénu, nie z OpenStreetMap.
const poiElevation = (poi: Poi) => `${poi.has_ele ? '' : '~'}${meters.format(poi.ele_m)} m`;

/** Krátky popis bodu alebo skupiny do bubliny na mape. */
export function describePois(pois: Poi[]): string {
  const [poi] = pois;
  if (pois.length > 1) return `${CATEGORY_LABELS[poi.category].many}: ${pois.length}\nKlikni a priblíž`;
  return `${poiName(poi)}\n${CATEGORY_LABELS[poi.category].one} · ${poiElevation(poi)}${poi.guidepost_names ? `\nSmerovník: ${poi.guidepost_names}` : ''}`;
}

/** Rovnaká ikona ako na mape. Názov kategórie je vždy vedľa nej, preto je alt prázdny. */
function categoryIcon(category: Category): HTMLElement {
  return el('img', { className: 'category-icon', src: MARKER_URLS[category], alt: '' });
}

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

export class ControlsPanel {
  readonly mapElement = el('div', { className: 'map' });
  readonly panelElement = el('main', { className: 'panel' });
  private readonly input = el('input', {
    type: 'text', id: 'question', placeholder: 'Napíš, čo hľadáš', autocomplete: 'off',
  });
  private readonly buttons: HTMLButtonElement[] = [];
  private readonly examples = el('div', { className: 'examples' });
  private readonly heading = el('h2', { textContent: 'Takto som ti rozumel', hidden: true });
  private readonly editedNote = el('p', { className: 'note', textContent: 'Upravené filtrami', hidden: true });
  /** Chyby a nepochopené otázky sú hneď pod otázkou, aby ich bolo vidno bez posúvania. */
  private readonly message = el('p', { className: 'status error', hidden: true });
  private readonly activeFilters = el('div', { className: 'active-filters' });
  private readonly filterCount = el('span', { className: 'filter-count', hidden: true });
  private readonly filterToggle = el('button', { type: 'button', className: 'filter-toggle', innerHTML: tuneIcon },
    'Filtre', this.filterCount, el('span', { className: 'chevron', innerHTML: chevronIcon }));
  private readonly clearButton = el('button', {
    type: 'button', className: 'chip clear', textContent: 'Vymazať všetko', hidden: true,
  });
  private readonly tags = el('div', { className: 'tags', id: 'filters' });
  /** Či filter pochádza z vety. Po ručnej úprave už veta ani jej nepochopené časti neplatia. */
  private fromText = false;
  private readonly categories = el('div', { className: 'categories' });
  private filter: PoiFilter | undefined;
  /** Zapnuté tlačidlá kategórií, aj keď ich určili len nájdené výsledky. */
  private shownCategories: Category[] = [];
  private readonly unknown = el('p', { className: 'unknown', hidden: true });
  private readonly status = el('p', { className: 'status' });
  private readonly showAll = el('button', {
    type: 'button', className: 'chip show-all', innerHTML: `${locationIcon}Zamerať v mape`, hidden: true,
  });
  private readonly mapNotice = el('p', { className: 'status error', hidden: true });
  private readonly results = el('ol', { className: 'results' });
  private readonly rows = new Map<string, HTMLLIElement>();
  /** Vybraný bod z mapy, ktorý v skrátenom zozname nie je a stojí navrchu. */
  private extraId: string | undefined;
  /** Bod vybraný pri zbalenom paneli, po rozbalení sa k nemu zoznam posunie. */
  private scrollToId: string | undefined;

  constructor(root: HTMLElement, private readonly handlers: PanelHandlers) {
    this.status.setAttribute('role', 'status');
    this.message.setAttribute('role', 'alert');
    this.categories.setAttribute('role', 'group');
    this.categories.setAttribute('aria-label', 'Kategórie');
    this.showAll.addEventListener('click', () => handlers.onShowAll());

    const submit = el('button', { type: 'submit', textContent: 'Hľadať' });
    const form = el('form', { className: 'ask' }, this.input, submit);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      // Prázdna otázka by zobrazila všetky body.
      if (this.input.value.trim()) this.ask(this.input.value);
    });
    // Rozpísaná veta je nová otázka, nie upravená stará.
    this.input.addEventListener('input', () => this.markEdited(false));

    this.filterToggle.setAttribute('aria-controls', this.tags.id);
    this.filterToggle.addEventListener('click', () => this.setFiltersOpen(Boolean(this.tags.hidden)));
    this.setFiltersOpen(false);
    this.clearButton.addEventListener('click', () => this.clearAll());

    for (const text of SCENARIOS) {
      const button = el('button', { type: 'button', className: 'chip', textContent: text });
      button.addEventListener('click', () => {
        this.input.value = text;
        this.ask(text);
      });
      this.examples.append(button);
      this.buttons.push(button);
    }
    this.buttons.push(submit);

    this.panelElement.append(
      this.header(),
      el('label', { htmlFor: 'question', textContent: 'Opýtaj sa na Turiec, Malú a Veľkú Fatru' }),
      form,
      this.editedNote,
      this.message,
      this.unknown,
      this.examples,
      this.heading,
      this.categories,
      this.filterToggle,
      this.tags,
      el('div', { className: 'filter-bar' }, this.activeFilters, this.clearButton),
      this.mapNotice,
      el('div', { className: 'summary' }, this.status, this.showAll),
      this.results,
      this.attribution(),
    );
    root.append(this.mapElement, this.panelElement);
  }

  private ask(text: string): void {
    this.fromText = true;
    this.handlers.onText(text);
  }

  /** Ručná zmena filtra. Po zrušení podmienky ostanú zapnuté kategórie, bez nich sa nesmie zobraziť všetko. */
  private edit(filter: PoiFilter): void {
    this.fromText = false;
    if (!filter.categories.length && this.filter && releasesCondition(this.filter, filter)) {
      filter = { ...filter, categories: this.shownCategories };
    }
    const emptied = !hasConditions(filter) && this.filter !== undefined && hasConditions(this.filter);
    if (emptied) this.handlers.onNoCategory(filter);
    else this.handlers.onFilter(filter);
  }

  /** Zruší otázku a všetky filtre, zapnuté kategórie ostanú. */
  private clearAll(): void {
    this.input.value = '';
    this.fromText = false;
    const filter: PoiFilter = { categories: this.shownCategories, regions: [], sort: DEFAULT_SORT };
    if (filter.categories.length) this.handlers.onFilter(filter);
    else this.handlers.onNoCategory(filter);
  }

  private setFiltersOpen(open: boolean): void {
    this.tags.hidden = !open;
    this.filterToggle.setAttribute('aria-expanded', String(open));
  }

  private markEdited(edited: boolean): void {
    this.editedNote.hidden = !edited;
    this.input.classList.toggle('edited', edited);
  }

  /** Názov s tlačidlom, ktoré schová zvyšok panela. Obsah panela sa pritom nemení. */
  private header(): HTMLElement {
    const button = el('button', { type: 'button', className: 'collapse', innerHTML: chevronIcon });
    let scrollTop = 0;
    const setCollapsed = (collapsed: boolean) => {
      if (collapsed) scrollTop = this.panelElement.scrollTop;
      this.panelElement.classList.toggle('collapsed', collapsed);
      if (!collapsed) {
        this.panelElement.scrollTop = scrollTop;
        if (this.scrollToId) this.rows.get(this.scrollToId)?.scrollIntoView({ block: 'nearest' });
        this.scrollToId = undefined;
      }
      const title = collapsed ? 'Rozbaliť panel' : 'Zbaliť panel';
      button.title = title;
      button.setAttribute('aria-label', title);
      button.setAttribute('aria-expanded', String(!collapsed));
    };
    button.addEventListener('click', () =>
      setCollapsed(!this.panelElement.classList.contains('collapsed')));
    setCollapsed(false);
    return el('header', { className: 'panel-header' },
      el('h1', { textContent: 'Ask the Mountains' }), button);
  }

  setMapNotice(text: string): void {
    this.mapNotice.hidden = false;
    this.mapNotice.textContent = text;
  }

  clearMapNotice(): void {
    this.mapNotice.hidden = true;
  }

  setReady(ready: boolean): void {
    for (const button of this.buttons) button.disabled = !ready;
  }

  setStatus(text: string, isError = false): void {
    this.status.textContent = isError ? '' : text;
    this.message.textContent = isError ? text : '';
    this.message.hidden = !isError;
  }

  showInterpretation({ filter, unknown }: ParseResult): void {
    this.filter = filter;
    this.renderTags(filter);
    this.renderActiveFilters(filter);
    const count = this.activeFilters.childElementCount;
    this.filterCount.textContent = String(count);
    this.filterCount.hidden = count === 0;
    const active = filter.categories.length > 0 || count > 0;
    const misunderstood = this.fromText && unknown.length > 0;
    this.heading.hidden = !this.fromText || !active;
    // Samotné kategórie sa vypínajú ich tlačidlami.
    this.clearButton.hidden = count === 0 && !misunderstood && !(active && this.input.value.trim());
    this.markEdited(!this.fromText && this.input.value.trim() !== '');
    this.unknown.hidden = !misunderstood;
    this.unknown.textContent =
      `Nerozumel som a nezohľadnil: ${unknown.map((text) => `„${text}“`).join(', ')}`;
  }

  clearResults(): void {
    this.showAll.hidden = true;
    this.examples.hidden = false;
    this.rows.clear();
    this.extraId = undefined;
    this.results.replaceChildren();
  }

  showResults(pois: Poi[]): void {
    if (pois.length === 0) {
      this.setStatus('Nič sa nenašlo. Skús uvoľniť niektorý zo štítkov, napríklad územie alebo výšku.');
    } else if (pois.length > MAX_ROWS) {
      this.setStatus(`Počet výsledkov: ${pois.length}, v zozname je prvých ${MAX_ROWS}.`);
    } else {
      this.setStatus(`Počet výsledkov: ${pois.length}`);
    }
    this.clearResults();
    // Bez zvolenej kategórie tlačidlá ukážu nájdené kategórie, filtrom sa stanú až po kliknutí.
    if (this.filter && !this.filter.categories.length) {
      this.renderCategories(this.filter, CATEGORIES.filter((category) =>
        pois.some((poi) => poi.category === category)));
    }
    this.showAll.hidden = pois.length === 0;
    this.examples.hidden = pois.length > 0;
    this.results.append(...pois.slice(0, MAX_ROWS).map((poi) => this.resultRow(poi)));
  }

  showSelected(poi: Poi): void {
    this.markSelected(poi);
    if (this.panelElement.classList.contains('collapsed')) this.scrollToId = poi.id;
    else this.rows.get(poi.id)!.scrollIntoView({ block: 'nearest' });
  }

  /** Označí výsledok bez posunutia panela, bez výsledku označenie zruší. */
  markSelected(poi: Poi | undefined): void {
    // Bod z mapy nemusí byť v skrátenom zozname, vtedy ho pridáme navrch.
    if (this.extraId !== undefined && this.extraId !== poi?.id) {
      this.rows.get(this.extraId)?.remove();
      this.rows.delete(this.extraId);
      this.extraId = undefined;
    }
    if (poi && !this.rows.has(poi.id)) {
      this.results.prepend(this.resultRow(poi));
      this.extraId = poi.id;
    }
    for (const [id, row] of this.rows) {
      row.firstElementChild!.setAttribute('aria-pressed', String(id === poi?.id));
    }
  }

  private resultRow(poi: Poi): HTMLLIElement {
    // Kategóriu ukazuje ikona, bod bez názvu ju má v názve.
    const details = [REGION_LABELS[poi.region]];
    if (poi.category !== 'spring') {
      details.push(this.filter?.drinkingOnly
        ? `pitný prameň ${meters.format(poi.dist_drinking_m)} m`
        : `prameň ${meters.format(poi.dist_water_m)} m`);
    }
    const badge = poiBadge(poi);
    if (poi.dist_place_m !== undefined && this.filter?.near) {
      details.push(`${this.filter.near.name} ${distance(poi.dist_place_m)}`);
    }
    const elevation = el('span', {
      className: 'elevation',
      title: poi.has_ele ? 'Výška z OpenStreetMap' : 'Výška z modelu terénu',
      textContent: poiElevation(poi),
    });
    const button = el('button', { type: 'button' },
      el('img', { className: 'category-icon', src: MARKER_URLS[poi.category], alt: CATEGORY_LABELS[poi.category].one }),
      el('span', { className: 'result-text' },
        el('span', { className: 'result-title' }, el('strong', { textContent: poiName(poi) }), elevation),
        // Riadok sa láme len medzi údajmi, nie vnútri nich.
        el('small', {},
          ...(badge ? [badge, ' '] : []),
          ...details.flatMap((text, i) =>
            [el('span', { textContent: i < details.length - 1 ? `${text} ·` : text }), ' '])),
        ...(poi.guidepost_names ? [el('small', { className: 'result-guidepost' },
          el('img', { className: 'category-icon', src: MARKER_URLS.guidepost, alt: CATEGORY_LABELS.guidepost.one }),
          poi.guidepost_names)] : [])));
    button.setAttribute('aria-pressed', 'false');
    button.addEventListener('click', () => this.handlers.onSelect(poi));
    const row = el('li', {}, button);
    this.rows.set(poi.id, row);
    return row;
  }

  private renderCategories(filter: PoiFilter, active: Category[]): void {
    this.shownCategories = active;
    const toggleAll = el('button', {
      type: 'button', className: 'toggle-all', textContent: active.length ? 'Vypnúť všetky' : 'Zapnúť všetky',
    });
    toggleAll.addEventListener('click', () => {
      this.fromText = false;
      if (active.length) this.handlers.onNoCategory({ ...filter, categories: [] });
      else this.handlers.onFilter({ ...filter, categories: [...CATEGORIES] });
    });
    this.categories.replaceChildren(...CATEGORIES.map((category) => {
      const pressed = active.includes(category);
      const button = el('button', { type: 'button' }, categoryIcon(category), CATEGORY_LABELS[category].many);
      button.setAttribute('aria-pressed', String(pressed));
      button.addEventListener('click', () => {
        const categories = pressed ? active.filter((item) => item !== category) : [...active, category];
        // Prázdny zoznam vo filtri znamená všetky kategórie, preto sa vypnutie poslednej rieši zvlášť.
        this.fromText = false;
        if (categories.length) this.handlers.onFilter({ ...filter, categories });
        else this.handlers.onNoCategory({ ...filter, categories });
      });
      return button;
    }), toggleAll);
  }

  /** Štítky len tých podmienok, ktoré platia. Kliknutie podmienku zruší. */
  private renderActiveFilters(filter: PoiFilter): void {
    const chips: [text: string, without: Partial<PoiFilter>][] = [];
    const { name, near, minEle, maxEle, maxWaterM, drinkingOnly, publicOnly, limit, sort } = filter;
    if (name) chips.push([`názov: ${name}`, { name: undefined }]);
    if (near) chips.push([`${near.name} do ${distance(near.maxM)}`, { near: undefined }]);
    for (const region of filter.regions) {
      chips.push([REGION_LABELS[region], { regions: filter.regions.filter((item) => item !== region) }]);
    }
    if (minEle) chips.push([`${minEle.inclusive ? 'od' : 'nad'} ${meters.format(minEle.value)} m`, { minEle: undefined }]);
    if (maxEle) chips.push([`${maxEle.inclusive ? 'do' : 'pod'} ${meters.format(maxEle.value)} m`, { maxEle: undefined }]);
    if (maxWaterM !== undefined) chips.push([`prameň do ${distance(maxWaterM)}`, { maxWaterM: undefined }]);
    if (drinkingOnly) chips.push(['pitná voda', { drinkingOnly: undefined }]);
    if (publicOnly) chips.push(['verejné', { publicOnly: undefined }]);
    if (limit !== undefined) chips.push([`najviac ${limit}`, { limit: undefined }]);
    if (sort !== DEFAULT_SORT) chips.push([SORT_LABELS[sort], { sort: DEFAULT_SORT }]);
    this.activeFilters.replaceChildren(...chips.map(([text, without]) => {
      const chip = el('button', { type: 'button', className: 'chip active', title: 'Zrušiť filter' }, `${text} ×`);
      chip.setAttribute('aria-label', `Zrušiť filter ${text}`);
      chip.addEventListener('click', () => this.edit({ ...filter, ...without }));
      return chip;
    }));
  }

  private renderTags(filter: PoiFilter): void {
    const change = (patch: Partial<PoiFilter>) => this.edit({ ...filter, ...patch });
    this.renderCategories(filter, filter.categories);

    const bound = (value: number | undefined, current?: Bound): Bound | undefined =>
      value === undefined ? undefined : { value, inclusive: current?.inclusive ?? true };

    this.tags.replaceChildren(
      this.nameTag(filter.name, (name) => change({ name })),
      this.placeTag(filter.near, (near) => change({ near })),
      ...(filter.near ? [this.numberTag('Od miesta do (km)', filter.near.maxM / 1000, (value) =>
        change({ near: value === undefined ? undefined : { ...filter.near!, maxM: value * 1000 } }))] : []),
      this.regionTag(filter, change),
      this.numberTag(`Výška ${filter.minEle?.inclusive === false ? 'nad' : 'od'} (m)`, filter.minEle?.value,
        (value) => change({ minEle: bound(value, filter.minEle) })),
      this.numberTag(`Výška ${filter.maxEle?.inclusive === false ? 'pod' : 'do'} (m)`, filter.maxEle?.value,
        (value) => change({ maxEle: bound(value, filter.maxEle) })),
      this.numberTag(filter.drinkingOnly ? 'Od pitného prameňa do (m)' : 'Od prameňa do (m)', filter.maxWaterM, (value) => change({ maxWaterM: value })),
      this.numberTag('Najviac výsledkov', filter.limit, (value) => change({ limit: value }), 1),
      this.selectTag('Radenie', SORT_LABELS, filter.sort, (sort) => change({ sort })),
      // Bez zvolenej kategórie by prepínač ukázal aj body, ktorých sa netýka.
      this.checkTag('Len verejné chaty a útulne', filter.publicOnly, (publicOnly) =>
        change({ publicOnly, categories: filter.categories.length ? filter.categories : ['hut', 'wilderness_hut'] })),
      this.checkTag('Len pitné pramene', filter.drinkingOnly, (drinkingOnly) =>
        change({ drinkingOnly, categories: filter.categories.length ? filter.categories : ['spring'] })),
    );
  }

  private regionTag(filter: PoiFilter, change: (patch: Partial<PoiFilter>) => void): HTMLElement {
    const options: Record<string, string> = { '': 'celé územie' };
    for (const region of REGIONS) options[region] = REGION_LABELS[region];
    const current = filter.regions.join('+');
    if (filter.regions.length > 1) {
      options[current] = filter.regions.map((region) => REGION_LABELS[region]).join(' + ');
    }
    return this.selectTag('Územie', options, current, (value) =>
      change({ regions: value ? (value.split('+') as Region[]) : [] }));
  }

  private nameTag(value: string | undefined, onChange: (value?: string) => void): HTMLElement {
    const input = el('input', { type: 'text', placeholder: '–', autocomplete: 'off', value: value ?? '' });
    input.addEventListener('change', () => onChange(input.value.trim() || undefined));
    return el('label', { className: value === undefined ? 'tag wide' : 'tag wide active' }, 'Názov', input);
  }

  private placeTag(near: Near | undefined, onChange: (near?: Near) => void): HTMLElement {
    const input = el('input', { type: 'text', placeholder: '–', autocomplete: 'off', value: near?.name ?? '' });
    input.addEventListener('input', () => input.setCustomValidity(''));
    input.addEventListener('change', () => {
      const text = input.value.trim();
      const found = text ? this.handlers.findPlace(text) : undefined;
      input.setCustomValidity(text && !found ? 'Toto miesto nepoznám. Skús celý názov obce, vrcholu alebo chaty.' : '');
      if (input.reportValidity()) onChange(found);
    });
    const count = near && near.points.length > 1 ? ` (rovnaký názov má viac miest: ${near.points.length})` : '';
    return el('label', { className: near ? 'tag wide active' : 'tag wide' }, `V okolí miesta${count}`, input);
  }

  private numberTag(
    label: string, value: number | undefined, onChange: (value?: number) => void, min = 0,
  ): HTMLElement {
    const input = el('input', { type: 'number', min: String(min), step: min ? '1' : 'any', placeholder: '–' });
    input.value = value === undefined ? '' : String(value);
    input.addEventListener('change', () => {
      if (input.reportValidity()) onChange(input.value === '' ? undefined : input.valueAsNumber);
    });
    return el('label', { className: value === undefined ? 'tag' : 'tag active' }, label, input);
  }

  private checkTag(label: string, checked: boolean | undefined, onChange: (value?: true) => void): HTMLElement {
    const input = el('input', { type: 'checkbox', checked: checked ?? false });
    input.addEventListener('change', () => onChange(input.checked || undefined));
    return el('label', { className: 'tag check' }, input, label);
  }

  private selectTag<T extends string>(
    label: string, options: Record<T, string>, value: T, onChange: (value: T) => void,
  ): HTMLElement {
    const select = el('select');
    for (const key of Object.keys(options) as T[]) {
      select.append(el('option', { value: key, textContent: options[key] }));
    }
    select.value = value;
    select.addEventListener('change', () => onChange(select.value as T));
    return el('label', { className: 'tag' }, label, select);
  }

  private attribution(): HTMLElement {
    const link = (href: string, textContent: string) => el('a', { href, textContent });
    const date = new Date(OSM_DATA_DATE).toLocaleDateString('sk-SK', { timeZone: 'UTC' });
    return el('footer', {},
      el('div', {}, el('span', { className: 'badge', textContent: `Dáta OSM k ${date}` })),
      'Dáta © ', link('https://www.openstreetmap.org/copyright', 'prispievatelia OpenStreetMap'),
      ' · Výšky ', link('https://mapterhorn.com/attribution', 'Mapterhorn'), ', DMR 5.0 © ÚGKK SR · Podklad ', link('https://openfreemap.org/', 'OpenFreeMap'),
      ' © ', link('https://openmaptiles.org/', 'OpenMapTiles'));
  }
}
