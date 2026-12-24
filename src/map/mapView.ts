import { WebMercatorViewport } from '@deck.gl/core';
import { MapboxOverlay } from '@deck.gl/mapbox';
import { LngLatBounds } from 'maplibre-gl';
import type { LngLatLike, Map as MapLibreMap } from 'maplibre-gl';
import type { Poi } from '../types';
import { clusterMarkers, separateMarkers } from './cluster';
import type { Marker, ScreenPoint } from './cluster';
import { AREA_BOUNDS, PITCH, SELECTED_ZOOM, TERRAIN_EXAGGERATION } from './config';
import { createResultLayers } from './deckLayers';
import { createTerrainMap } from './terrainStyle';
import type { ZoomLimits } from './terrainStyle';

export interface MapHandlers {
  onSelect(poi: Poi): void;
  onError(): void;
  /** Popis bodu alebo skupiny bodov rovnakej kategórie. */
  describe(pois: Poi[]): string;
}

const FRAME_MARGIN = 40;
/** Na mobile je dole nad panelom rozbalená atribúcia. */
const MOBILE_BOTTOM_MARGIN = 90;

/** Od tohto priblíženia je každý bod samostatne. */
const SEPARATE_ZOOM = 17;
const SELECTED_SCALE = 1.5;
/** O koľko sa dá oddialiť od pohľadu na celé územie. */
const ZOOM_OUT_RESERVE = 0.1;
/** Pri približovaní sa skupiny prepočítajú aj počas pohybu, vždy po takejto zmene. */
const REDRAW_ZOOM_STEP = 0.5;

/** Ikony majú 18 px pri pohľade na celé územie a 30 px zblízka. */
const iconSize = (zoom: number) => 18 + 12 * Math.min(Math.max((zoom - 9) / 5, 0), 1);

const boundsOf = (pois: Poi[]) =>
  pois.reduce((box, poi) => box.extend([poi.lon, poi.lat]), new LngLatBounds());

const easeInOut = (t: number) => (t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) ** 2);

/** Mapa s výsledkami. Bežný pohyb rešpektuje systémové obmedzenie animácií. */
export class MapView {
  private readonly map: MapLibreMap;
  private readonly overlay: MapboxOverlay;
  private pois: Poi[] = [];
  private selectedId: string | undefined;
  private drawnZoom = 0;
  private readonly limits: ZoomLimits = { min: 0, max: 20 };

  constructor(container: HTMLElement, private readonly panel: HTMLElement, handlers: MapHandlers) {
    this.map = createTerrainMap(container, this.limits);
    this.overlay = new MapboxOverlay({
      interleaved: true,
      layers: [],
      pickingRadius: 6,
      onClick: ({ object }) => {
        if (!object) return;
        const { pois } = object as Marker;
        if (pois.length > 1) this.openGroup(pois);
        else handlers.onSelect(pois[0]);
      },
      getTooltip: ({ object }) => (object ? { text: handlers.describe((object as Marker).pois) } : null),
    });
    this.map.addControl(this.overlay);
    this.map.on('error', (event) => {
      console.warn(event.error);
      handlers.onError();
    });
    this.map.on('moveend', () => this.draw());
    this.map.on('zoom', () => {
      if (Math.abs(this.map.getZoom() - this.drawnZoom) >= REDRAW_ZOOM_STEP) this.draw();
    });
    this.reservePanelSpace();
    this.map.on('resize', () => this.reservePanelSpace());
    // Zbalenie a rozbalenie panela mení voľné miesto na mape.
    new ResizeObserver(() => this.reservePanelSpace(true)).observe(panel);
    this.frame([]);
  }

  show(pois: Poi[], selectedId: string | undefined): void {
    this.pois = pois;
    this.selectedId = selectedId;
    this.draw();
  }

  /** Zlúči body podľa toho, ako sú práve blízko seba na obrazovke. */
  private draw(): void {
    const zoom = this.map.getZoom();
    this.drawnZoom = zoom;
    const size = iconSize(zoom);
    const selectedSize = size * SELECTED_SCALE;
    const markers = zoom >= SEPARATE_ZOOM
      ? separateMarkers(this.pois, this.selectedId)
      : clusterMarkers(this.pois, {
        project: this.projection(),
        // Rezerva je na číslo skupiny, ktoré presahuje ikonu.
        slot: { width: size + 12, height: size + 10 },
        selectedId: this.selectedId,
        selectedSize,
      });
    this.overlay.setProps({ layers: createResultLayers(markers, size, selectedSize) });
  }

  /** Rovnaká projekcia, akou deck.gl kreslí ikony. */
  private projection(): (poi: Poi) => ScreenPoint | null {
    const { clientWidth: width, clientHeight: height } = this.map.getContainer();
    const center = this.map.getCenter();
    const viewport = new WebMercatorViewport({
      width,
      height,
      longitude: center.lng,
      latitude: center.lat,
      zoom: this.map.getZoom(),
      pitch: this.map.getPitch(),
      bearing: this.map.getBearing(),
      padding: this.map.getPadding(),
      position: [0, 0, this.map.getCenterElevation()],
    });
    const m = viewport.viewProjectionMatrix;
    return (poi) => {
      const at = [poi.lon, poi.lat, poi.ele_m * TERRAIN_EXAGGERATION];
      const [x, y, z] = viewport.projectPosition(at);
      const inFront = m[3] * x + m[7] * y + m[11] * z + m[15] > 0;
      if (!inFront) return null;
      const [screenX, screenY] = viewport.project(at);
      return [screenX, screenY];
    };
  }

  /** Ukáže všetky výsledky, bez výsledkov celé územie. */
  frame(pois: Poi[]): void {
    const bounds = pois.length ? boundsOf(pois) : AREA_BOUNDS;
    this.map.fitBounds(bounds, { padding: this.frameMargins(), pitch: PITCH, maxZoom: 13 });
  }

  private frameMargins() {
    const margin = FRAME_MARGIN;
    const bottom = this.panelIsBeside() ? margin : MOBILE_BOTTOM_MARGIN;
    return { top: margin, right: margin, bottom, left: margin };
  }

  /** Oddialiť sa dá len po pohľad na celé územie. */
  private updateMinZoom(): void {
    const area = this.map.cameraForBounds(AREA_BOUNDS, { padding: this.frameMargins() });
    if (area?.zoom !== undefined) this.limits.min = Math.max(area.zoom - ZOOM_OUT_RESERVE, 0);
  }

  flyTo(poi: Poi): void {
    this.fly([poi.lon, poi.lat], Math.max(this.map.getZoom(), SELECTED_ZOOM), poi.ele_m);
  }

  /** Priblíži mapu tak, aby sa skupina rozpadla. */
  private openGroup(pois: Poi[]): void {
    const bounds = boundsOf(pois);
    const fit = this.map.cameraForBounds(bounds, { padding: FRAME_MARGIN, maxZoom: SEPARATE_ZOOM });
    const zoom = Math.min(Math.max(fit?.zoom ?? 0, this.map.getZoom() + 1), SEPARATE_ZOOM);
    const elevation = pois.reduce((sum, poi) => sum + poi.ele_m, 0) / pois.length;
    this.fly(bounds.getCenter(), zoom, elevation);
  }

  private fly(center: LngLatLike, zoom: number, elevation: number): void {
    // Dobehnutie predošlého preletu vypne jeho úpravu výšky, preto ho zastavíme ako prvý.
    this.map.stop();
    // MapLibre 5.24 počas preletu nechá stred mapy v pôvodnej výške a bod by skončil mimo stredu.
    const from = this.map.getCenterElevation();
    const to = elevation * TERRAIN_EXAGGERATION;
    let progress = 1;
    this.map.transformCameraUpdate = () => ({ elevation: from + (to - from) * progress });
    this.map.once('moveend', () => {
      this.map.transformCameraUpdate = null;
    });
    this.map.flyTo({ center, zoom, pitch: PITCH, easing: (t) => (progress = easeInOut(t)) });
  }

  private panelIsBeside(): boolean {
    return this.panel.getBoundingClientRect().width < this.map.getContainer().clientWidth * 0.7;
  }

  /** Stred mapy patrí do voľného miesta: vedľa panela, na mobile nad ním. */
  private reservePanelSpace(animate = false): void {
    const map = this.map.getContainer().getBoundingClientRect();
    const panel = this.panel.getBoundingClientRect();
    const beside = this.panelIsBeside();
    // Zbalený panel vedľa mapy je len malý blok v rohu.
    const collapsed = panel.height < map.height / 4;
    const padding = {
      top: 0,
      right: 0,
      left: beside && !collapsed ? panel.right - map.left : 0,
      bottom: beside ? 0 : map.bottom - panel.top,
    };
    const current = this.map.getPadding();
    // Zmena odsadenia zastaví prebiehajúci prelet, preto len keď je naozaj potrebná.
    if (current.left === padding.left && current.bottom === padding.bottom) {
      this.updateMinZoom();
      return;
    }
    // Celé územie sa meria až s novým voľným miestom.
    this.map.once('moveend', () => this.updateMinZoom());
    if (animate) this.map.easeTo({ padding, duration: 250 });
    else this.map.setPadding(padding);
  }
}
