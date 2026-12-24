import { MapboxOverlay } from '@deck.gl/mapbox';
import { LngLatBounds } from 'maplibre-gl';
import type { Map as MapLibreMap } from 'maplibre-gl';
import type { Poi, ViewMode } from '../types';
import { AREA_BOUNDS, PITCH, SELECTED_ZOOM, TERRAIN_EXAGGERATION } from './config';
import { createResultLayers } from './deckLayers';
import { createTerrainMap } from './terrainStyle';

export interface MapHandlers {
  onSelect(poi: Poi): void;
  onError(): void;
  describe(poi: Poi): string;
}

const FRAME_MARGIN = 40;
/** Na mobile je dole nad panelom rozbalená atribúcia. */
const MOBILE_BOTTOM_MARGIN = 90;

const easeInOut = (t: number) => (t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) ** 2);

/** Mapa s výsledkami. Bežný pohyb rešpektuje systémové obmedzenie animácií. */
export class MapView {
  private readonly map: MapLibreMap;
  private readonly overlay: MapboxOverlay;

  constructor(container: HTMLElement, private readonly panel: HTMLElement, handlers: MapHandlers) {
    this.map = createTerrainMap(container);
    this.overlay = new MapboxOverlay({
      interleaved: true,
      layers: [],
      pickingRadius: 6,
      onClick: ({ object }) => {
        if (object) handlers.onSelect(object as Poi);
      },
      getTooltip: ({ object }) => (object ? { text: handlers.describe(object as Poi) } : null),
    });
    this.map.addControl(this.overlay);
    this.map.on('error', (event) => {
      console.warn(event.error);
      handlers.onError();
    });
    this.reservePanelSpace();
    this.map.on('resize', () => this.reservePanelSpace());
    this.frame([]);
  }

  show(pois: Poi[], mode: ViewMode, selectedId: string | undefined): void {
    this.overlay.setProps({ layers: createResultLayers(pois, mode, selectedId) });
  }

  /** Ukáže všetky výsledky, bez výsledkov celé územie. */
  frame(pois: Poi[]): void {
    const bounds = pois.length
      ? pois.reduce((box, poi) => box.extend([poi.lon, poi.lat]), new LngLatBounds())
      : AREA_BOUNDS;
    const margin = FRAME_MARGIN;
    const bottom = this.panelIsBeside() ? margin : MOBILE_BOTTOM_MARGIN;
    this.map.fitBounds(bounds, {
      padding: { top: margin, right: margin, bottom, left: margin }, pitch: PITCH, maxZoom: 13,
    });
  }

  flyTo(poi: Poi): void {
    // Dobehnutie predošlého preletu vypne jeho úpravu výšky, preto ho zastavíme ako prvý.
    this.map.stop();
    // MapLibre 5.24 počas preletu nechá stred mapy v pôvodnej výške a bod by skončil mimo stredu.
    const from = this.map.getCenterElevation();
    const to = poi.ele_m * TERRAIN_EXAGGERATION;
    let progress = 1;
    this.map.transformCameraUpdate = () => ({ elevation: from + (to - from) * progress });
    this.map.once('moveend', () => {
      this.map.transformCameraUpdate = null;
    });
    this.map.flyTo({
      center: [poi.lon, poi.lat],
      zoom: Math.max(this.map.getZoom(), SELECTED_ZOOM),
      pitch: PITCH,
      easing: (t) => (progress = easeInOut(t)),
    });
  }

  private panelIsBeside(): boolean {
    return this.panel.getBoundingClientRect().width < this.map.getContainer().clientWidth * 0.7;
  }

  /** Stred mapy patrí do voľného miesta: vedľa panela, na mobile nad ním. */
  private reservePanelSpace(): void {
    const map = this.map.getContainer().getBoundingClientRect();
    const panel = this.panel.getBoundingClientRect();
    const beside = this.panelIsBeside();
    this.map.setPadding({
      top: 0,
      right: 0,
      left: beside ? panel.right - map.left : 0,
      bottom: beside ? 0 : map.bottom - panel.top,
    });
  }
}
