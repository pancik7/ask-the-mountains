import type { IControl } from 'maplibre-gl';
import paletteIcon from '../icons/palette.svg?raw';
import stacksIcon from '../icons/stacks.svg?raw';
import { LAYER_GROUPS, THEME_IDS } from '../map/themes';
import type { LayerGroup, ThemeId } from '../map/themes';

const LAYER_LABELS: Record<LayerGroup, string> = {
  trails: 'Turistické trasy',
  guideposts: 'Smerovníky',
  landcover: 'Krajinná pokrývka',
  relief: 'Farby podľa výšky',
  buildings: 'Budovy a zástavba',
  water: 'Rieky, potoky a jazerá',
  paths: 'Chodníky a lesné cesty',
  hillshade: 'Tieňovanie terénu',
};

const THEME_LABELS: Record<ThemeId, string> = {
  tourist: 'Turistický',
  elevation: 'Výškový',
  light: 'Svetlý',
  dark: 'Tmavý',
};

/** Tlačidlo na mape, ktoré otvorí okienko s voľbami. */
class PopupControl implements IControl {
  private readonly element = document.createElement('details');

  constructor(icon: string, title: string, options: HTMLInputElement[]) {
    this.element.className = 'maplibregl-ctrl map-controls';
    // Prehliadač nechá otvorené len jedno okienko s rovnakým menom.
    this.element.setAttribute('name', 'map-controls');
    const summary = document.createElement('summary');
    summary.innerHTML = icon;
    summary.title = title;
    summary.setAttribute('aria-label', title);
    const popup = document.createElement('fieldset');
    const legend = document.createElement('legend');
    legend.textContent = title;
    popup.append(legend, ...options.map((input) => input.parentElement!));
    this.element.append(summary, popup);
  }

  /** Stlačenie mimo okienka ho zbalí, voľby v ňom ostanú. */
  private readonly closeOutside = (event: PointerEvent) => {
    if (!this.element.contains(event.target as Node)) this.element.open = false;
  };

  onAdd(): HTMLElement {
    // Zachytáva sa skôr, než udalosť spracuje mapa.
    document.addEventListener('pointerdown', this.closeOutside, true);
    return this.element;
  }

  onRemove(): void {
    document.removeEventListener('pointerdown', this.closeOutside, true);
    this.element.remove();
  }
}

/** Tlačidlo na prepnutie medzi 2D a 3D. Ukazuje režim, do ktorého prepne. */
export class ModeControl implements IControl {
  private readonly element = document.createElement('div');

  constructor(flat: boolean, onChange: (flat: boolean) => void) {
    this.element.className = 'maplibregl-ctrl maplibregl-ctrl-group mode-control';
    const button = document.createElement('button');
    button.type = 'button';
    const update = () => {
      button.textContent = flat ? '3D' : '2D';
      button.title = flat ? 'Prepnúť na 3D' : 'Prepnúť na 2D';
    };
    update();
    button.addEventListener('click', () => {
      flat = !flat;
      update();
      onChange(flat);
    });
    this.element.append(button);
  }

  onAdd(): HTMLElement {
    return this.element;
  }

  onRemove(): void {
    this.element.remove();
  }
}

/** Prepínanie vrstiev mapy. */
export class LayerControl extends PopupControl {
  private readonly inputs: Record<LayerGroup, HTMLInputElement>;

  constructor(available: readonly LayerGroup[], onToggle: (group: LayerGroup, visible: boolean) => void) {
    const inputs = Object.fromEntries(LAYER_GROUPS.map((group) => {
      const input = option('checkbox', LAYER_LABELS[group], true, () => onToggle(group, input.checked));
      return [group, input];
    })) as Record<LayerGroup, HTMLInputElement>;
    super(stacksIcon, 'Mapové vrstvy', Object.values(inputs));
    this.inputs = inputs;
    this.show(available);
  }

  /** Ponúkne len vrstvy vybraného štýlu, všetky zapnuté. */
  show(available: readonly LayerGroup[]): void {
    for (const group of LAYER_GROUPS) {
      const input = this.inputs[group];
      input.checked = true;
      input.parentElement!.hidden = !available.includes(group);
    }
  }
}

/** Výber štýlu mapy. */
export class ThemeControl extends PopupControl {
  constructor(selected: ThemeId, onTheme: (theme: ThemeId) => void) {
    super(paletteIcon, 'Štýl mapy', THEME_IDS.map((id) => {
      const input = option('radio', THEME_LABELS[id], id === selected, () => onTheme(id));
      input.name = 'map-theme';
      return input;
    }));
  }
}

function option(type: 'radio' | 'checkbox', text: string, checked: boolean, onChange: () => void): HTMLInputElement {
  const input = document.createElement('input');
  input.type = type;
  input.checked = checked;
  input.addEventListener('change', onChange);
  document.createElement('label').append(input, text);
  return input;
}
