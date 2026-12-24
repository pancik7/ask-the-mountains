import { CATEGORIES, REGIONS } from '../types';
import type { Bound, Category, ParseResult, Poi, PoiFilter, Region, SortOrder } from '../types';

const CATEGORY_LABELS: Record<Category, { many: string; one: string; unnamed: string }> = {
  peak: { many: 'Vrcholy', one: 'Vrchol', unnamed: 'Vrchol bez názvu' },
  saddle: { many: 'Sedlá', one: 'Sedlo', unnamed: 'Sedlo bez názvu' },
  hut: { many: 'Chaty', one: 'Chata', unnamed: 'Chata bez názvu' },
  wilderness_hut: { many: 'Útulne', one: 'Útulňa', unnamed: 'Útulňa bez názvu' },
  spring: { many: 'Pramene', one: 'Prameň', unnamed: 'Prameň bez názvu' },
  parking: { many: 'Parkoviská', one: 'Parkovisko', unnamed: 'Parkovisko bez názvu' },
};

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

const SCENARIOS = ['Útulne nad 1 200 m', 'Vrcholy nad 1 500 m', 'Prameň pri chate'];
const EXAMPLE = 'Ukáž mi top 10 útulní nad 1000 m do 400 m od vody vo Veľkej Fatre';
const MAX_ROWS = 200;

const meters = new Intl.NumberFormat('sk-SK', { maximumFractionDigits: 0 });

export interface PanelHandlers {
  /** Používateľ odoslal vetu. */
  onText(text: string): void;
  /** Používateľ upravil štítky. */
  onFilter(filter: PoiFilter): void;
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
  private readonly input = el('input', {
    type: 'text', id: 'question', placeholder: EXAMPLE, autocomplete: 'off',
  });
  private readonly buttons: HTMLButtonElement[] = [];
  private readonly tags = el('div', { className: 'tags' });
  private readonly unknown = el('p', { className: 'unknown', hidden: true });
  private readonly status = el('p', { className: 'status' });
  private readonly sql = el('code');
  private readonly results = el('ol', { className: 'results' });

  constructor(root: HTMLElement, private readonly handlers: PanelHandlers) {
    this.status.setAttribute('role', 'status');

    const submit = el('button', { type: 'submit', textContent: 'Hľadať' });
    const form = el('form', { className: 'ask' }, this.input, submit);
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      handlers.onText(this.input.value);
    });

    const scenarios = el('div', { className: 'scenarios' });
    for (const text of SCENARIOS) {
      const button = el('button', { type: 'button', textContent: text });
      button.addEventListener('click', () => {
        this.input.value = text;
        handlers.onText(text);
      });
      scenarios.append(button);
      this.buttons.push(button);
    }
    this.buttons.push(submit);

    root.append(
      el('main', { className: 'panel' },
        el('h1', { textContent: 'Ask the Mountains' }),
        el('label', { htmlFor: 'question', textContent: 'Opýtaj sa na Turiec, Malú a Veľkú Fatru' }),
        form,
        scenarios,
        el('h2', { textContent: 'Takto som ti rozumel' }),
        this.tags,
        this.unknown,
        el('details', {}, el('summary', { textContent: 'SQL dotaz' }), el('pre', {}, this.sql)),
        this.status,
        this.results,
        this.attribution(),
      ),
    );
  }

  setReady(ready: boolean): void {
    for (const button of this.buttons) button.disabled = !ready;
  }

  setStatus(text: string, isError = false): void {
    this.status.textContent = text;
    this.status.classList.toggle('error', isError);
  }

  showInterpretation({ filter, unknown }: ParseResult, displaySql: string): void {
    this.renderTags(filter);
    this.unknown.hidden = unknown.length === 0;
    this.unknown.textContent = `Nerozumel som: ${unknown.map((text) => `„${text}“`).join(', ')}`;
    this.sql.textContent = displaySql;
  }

  clearResults(): void {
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
    this.results.replaceChildren(...pois.slice(0, MAX_ROWS).map((poi) => this.resultRow(poi)));
  }

  private resultRow(poi: Poi): HTMLLIElement {
    const labels = CATEGORY_LABELS[poi.category];
    const details = [labels.one, REGION_LABELS[poi.region]];
    if (poi.category !== 'spring') details.push(`prameň ${meters.format(poi.dist_water_m)} m`);
    const elevation = el('span', {
      className: 'elevation',
      title: poi.has_ele ? 'Výška z OpenStreetMap' : 'Výška z modelu terénu',
      textContent: `${poi.has_ele ? '' : '~'}${meters.format(poi.ele_m)} m`,
    });
    return el('li', {},
      el('div', {},
        el('strong', { textContent: poi.name ?? labels.unnamed }),
        el('small', { textContent: details.join(' · ') })),
      elevation);
  }

  private renderTags(filter: PoiFilter): void {
    const change = (patch: Partial<PoiFilter>) => this.handlers.onFilter({ ...filter, ...patch });

    const categories = el('div', { className: 'categories' });
    categories.setAttribute('role', 'group');
    categories.setAttribute('aria-label', 'Kategórie');
    for (const category of CATEGORIES) {
      const active = filter.categories.includes(category);
      const button = el('button', { type: 'button', textContent: CATEGORY_LABELS[category].many });
      button.setAttribute('aria-pressed', String(active));
      button.addEventListener('click', () =>
        change({
          categories: active
            ? filter.categories.filter((item) => item !== category)
            : [...filter.categories, category],
        }));
      categories.append(button);
    }

    const bound = (value: number | undefined, current?: Bound): Bound | undefined =>
      value === undefined ? undefined : { value, inclusive: current?.inclusive ?? true };

    this.tags.replaceChildren(
      categories,
      this.regionTag(filter, change),
      this.numberTag(`Výška ${filter.minEle?.inclusive === false ? 'nad' : 'od'} (m)`, filter.minEle?.value,
        (value) => change({ minEle: bound(value, filter.minEle) })),
      this.numberTag(`Výška ${filter.maxEle?.inclusive === false ? 'pod' : 'do'} (m)`, filter.maxEle?.value,
        (value) => change({ maxEle: bound(value, filter.maxEle) })),
      this.numberTag('Od prameňa do (m)', filter.maxWaterM, (value) => change({ maxWaterM: value })),
      this.numberTag('Najviac výsledkov', filter.limit, (value) => change({ limit: value }), 1),
      this.selectTag('Radenie', SORT_LABELS, filter.sort, (sort) => change({ sort })),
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
    return el('footer', {},
      'Dáta © ', link('https://www.openstreetmap.org/copyright', 'prispievatelia OpenStreetMap'),
      ' · Výšky ', link('https://mapterhorn.com/attribution', 'Mapterhorn'), ', DMR 5.0 © ÚGKK SR');
  }
}
