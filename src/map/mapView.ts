import { WebMercatorViewport } from '@deck.gl/core';
import { MapboxOverlay } from '@deck.gl/mapbox';
import { LngLat, LngLatBounds } from 'maplibre-gl';
import type { GeoJSONSource, LngLatLike, Map as MapLibreMap } from 'maplibre-gl';
import type { Poi } from '../types';
import { clusterMarkers, separateMarkers } from './cluster';
import type { Marker, ScreenPoint } from './cluster';
import {
  AREA_BOUNDS, DEM_MAX_ZOOM, FLAT_MEDIA, GUIDEPOSTS_URL, MAX_PITCH, PITCH, SELECTED_ZOOM, TERRAIN_EXAGGERATION,
} from './config';
import { createResultLayers } from './deckLayers';
import { isMovedGuidepost, labelFeatures, matchGuideposts } from './labels';
import type { Guidepost, GuidepostMatch, GuidepostProperties, LabelOptions } from './labels';
import { AREA_MAX_ELEVATION, cachedHeights, isBehindTerrain } from './occlusion';
import type { HeightAt } from './occlusion';
import { createTerrainMap, GUIDEPOST_MIN_ZOOM } from './terrainStyle';
import type { ZoomLimits } from './terrainStyle';

export interface MapHandlers {
  onSelect(poi: Poi): void;
  onError(): void;
  /** Mapa sa po chybe znova načítala celá. */
  onRecovered(): void;
  /** Popis bodu alebo skupiny bodov rovnakej kategórie. */
  describe(pois: Poi[]): string;
}

const FRAME_MARGIN = 40;
const FRAME_MAX_ZOOM = 13;
/** Na mobile je dole nad panelom rozbalená atribúcia. */
const MOBILE_BOTTOM_MARGIN = 90;

/** Od tohto priblíženia je každý bod samostatne. */
const SEPARATE_ZOOM = 17;
const SELECTED_SCALE = 1.5;
/** O koľko sa dá oddialiť od pohľadu na celé územie. */
const ZOOM_OUT_RESERVE = 0.1;
/** Pri približovaní sa skupiny prepočítajú aj počas pohybu, vždy po takejto zmene. */
const REDRAW_ZOOM_STEP = 0.5;
/** Ako často sa počas pohybu zisťuje, ktoré body sú za terénom. */
const HIDDEN_INTERVAL_MS = 150;
/** Tolerancia na hrane hrebeňa v pixeloch, najmenej však v metroch. */
const CLEARANCE_PX = 2;
const MIN_CLEARANCE_M = 5;
/** Hustota mriežky výšok, pri oddialení stačí hrubšia. */
const HEIGHT_CELL_PX = 4;
const MIN_HEIGHT_CELL_M = 25;
/** Krok merania pri bode oproti rozostupu mriežky. */
const SIGHT_STEP = 0.8;
/** Koľko pixelov za okrajom obrazovky sa ešte zisťuje, či je bod za terénom. */
const HIDDEN_MARGIN_PX = 200;
/** Po načítaní dlaždíc terénu sa chvíľu čaká na ďalšie, výšky sa potom čítajú nanovo. */
const TERRAIN_SETTLE_MS = 400;

const metersPerPixel = (zoom: number, lat: number) =>
  (40_075_016 * Math.cos((lat * Math.PI) / 180)) / (512 * 2 ** zoom);

/** Ikony majú 18 px pri pohľade na celé územie a 24 px zblízka. */
const iconSize = (zoom: number) => 18 + 6 * Math.min(Math.max((zoom - 9) / 5, 0), 1);

const boundsOf = (pois: Poi[]) =>
  pois.reduce((box, poi) => box.extend([poi.lon, poi.lat]), new LngLatBounds());

const easeInOut = (t: number) => (t < 0.5 ? 2 * t * t : 1 - 2 * (1 - t) ** 2);

interface Camera {
  center: [lon: number, lat: number];
  zoom: number;
  /** Výška stredu mapy v metroch aj s prevýšením. */
  elevation: number;
}

interface FrameOptions {
  width: number;
  height: number;
  /** Miesto zakryté panelom. */
  padding: { top: number; right: number; bottom: number; left: number };
  /** Odstup bodov od okrajov voľného miesta. */
  margins: { top: number; right: number; bottom: number; left: number };
  minZoom: number;
  maxZoom: number;
  pitch: number;
  /** Násobok výšky bodov, 0 v 2D. */
  exaggeration: number;
}

const FRAME_STEPS = 12;

/**
 * Upraví pohľad tak, aby boli všetky body vo voľnom mieste. MapLibre pri výpočte neráta s výškou bodov,
 * preto sa pri naklonenej mape vysoko položené body dostanú za panel alebo mimo obrazovky.
 */
export function frameCamera(pois: Poi[], start: Camera, options: FrameOptions): Camera {
  const { width, height, padding, margins, minZoom, maxZoom, pitch, exaggeration } = options;
  const free = {
    left: padding.left + margins.left,
    right: width - padding.right - margins.right,
    top: padding.top + margins.top,
    bottom: height - padding.bottom - margins.bottom,
  };
  const { elevation } = start;
  let [lon, lat] = start.center;
  let { zoom } = start;

  /** Obdĺžnik bodov na obrazovke, null ak je niektorý za kamerou. */
  const boxAt = (longitude: number, latitude: number) => {
    const viewport = new WebMercatorViewport({
      width, height, longitude, latitude, zoom, pitch, bearing: 0, padding, position: [0, 0, elevation],
    });
    const m = viewport.viewProjectionMatrix;
    const box = { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity };
    for (const poi of pois) {
      const at = [poi.lon, poi.lat, poi.ele_m * exaggeration];
      const [px, py, pz] = viewport.projectPosition(at);
      if (m[3] * px + m[7] * py + m[11] * pz + m[15] <= 0) return null;
      const [x, y] = viewport.project(at);
      box.left = Math.min(box.left, x);
      box.right = Math.max(box.right, x);
      box.top = Math.min(box.top, y);
      box.bottom = Math.max(box.bottom, y);
    }
    return { x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2, w: box.right - box.left, h: box.bottom - box.top };
  };

  for (let step = 0; step < FRAME_STEPS; step++) {
    const box = boxAt(lon, lat);
    if (!box) {
      zoom -= 1;
      continue;
    }
    // Posun stredu mapy o malý kúsok ukáže, ako sa pohne stred bodov na obrazovke.
    const delta = 20 / 2 ** zoom;
    const east = boxAt(lon + delta, lat);
    const north = boxAt(lon, lat + delta);
    if (east && north) {
      const [a, b, c, d] = [east.x - box.x, north.x - box.x, east.y - box.y, north.y - box.y];
      const [dx, dy] = [(free.left + free.right) / 2 - box.x, (free.top + free.bottom) / 2 - box.y];
      const determinant = a * d - b * c;
      if (determinant) {
        lon += (delta * (d * dx - b * dy)) / determinant;
        lat += (delta * (a * dy - c * dx)) / determinant;
      }
    }
    const scale = Math.min((free.right - free.left) / Math.max(box.w, 1), (free.bottom - free.top) / Math.max(box.h, 1));
    zoom = Math.min(Math.max(zoom + Math.log2(scale), minZoom), maxZoom);
  }
  return { center: [lon, lat], zoom, elevation };
}

/** Mapa s výsledkami. Bežný pohyb rešpektuje systémové obmedzenie animácií. */
export class MapView {
  private readonly map: MapLibreMap;
  private readonly overlay: MapboxOverlay;
  private results: Poi[] = [];
  /** Výsledky so štítkami smerovníkov. */
  private pois: Poi[] = [];
  private selectedId: string | undefined;
  private drawnZoom = 0;
  /** Body za terénom, v 2D žiadne. */
  private hidden = new Set<Poi>();
  private heightAt: HeightAt | undefined;
  /** Priblíženie, pre ktoré platí mriežka výšok. */
  private heightZoom = 0;
  /** Rozostup mriežky výšok v metroch. */
  private heightCell = MIN_HEIGHT_CELL_M;
  private hiddenTimer: number | undefined;
  private terrainTimer: number | undefined;
  /** Stále smerovníky z podkladu v poradí, v akom sú v súbore. */
  private guideposts: Guidepost[] = [];
  private match: GuidepostMatch = { hosted: [], own: new Map(), hostIds: new Set() };
  /** Smerovníky, ktoré sú samy výsledkom, podľa id výsledku. */
  private ownGuideposts = new Map<string, GuidepostProperties>();
  private guidepostKey = '';
  private labelKey = '';
  /** 2D: pohľad zhora bez terénu, všetko leží v nulovej výške. */
  private flat = matchMedia(FLAT_MEDIA).matches;
  private readonly limits: ZoomLimits = { min: 0, max: 20 };

  constructor(container: HTMLElement, private readonly panel: HTMLElement, handlers: MapHandlers) {
    this.map = createTerrainMap(container, this.limits, this.flat, (flat) => this.setFlat(flat));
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
    let failed = false;
    let noticed = false;
    this.map.on('error', (event) => {
      console.warn(event.error);
      failed = true;
      noticed = true;
      handlers.onError();
    });
    // Prvé dokončenie po chybe môže byť aj bez chýbajúcich dlaždíc, rozhoduje až ďalšie bez novej chyby.
    this.map.on('idle', () => {
      if (noticed && !failed) {
        noticed = false;
        handlers.onRecovered();
      }
      failed = false;
    });
    this.map.on('moveend', () => this.draw());
    this.map.on('zoom', () => {
      const zoom = this.map.getZoom();
      const guidepostsAppeared = zoom >= GUIDEPOST_MIN_ZOOM && this.drawnZoom < GUIDEPOST_MIN_ZOOM;
      if (guidepostsAppeared || Math.abs(zoom - this.drawnZoom) >= REDRAW_ZOOM_STEP) this.draw();
    });
    // Vrstvy názvov a smerovníkov vzniknú až so štýlom, výsledky môžu byť hotové skôr.
    this.map.on('style.load', () => this.render());
    void this.loadGuideposts();
    this.map.on('move', () => this.scheduleHidden());
    this.map.on('sourcedata', (event) => {
      if (event.sourceId !== 'terrain' || !event.tile) return;
      window.clearTimeout(this.terrainTimer);
      this.terrainTimer = window.setTimeout(() => {
        this.heightAt = undefined;
        this.scheduleHidden();
      }, TERRAIN_SETTLE_MS);
    });
    this.reservePanelSpace();
    this.map.on('resize', () => this.reservePanelSpace());
    // Zbalenie a rozbalenie panela mení voľné miesto na mape.
    new ResizeObserver(() => this.reservePanelSpace(true)).observe(panel);
    this.frame([]);
  }

  private get pitch(): number {
    return this.flat ? 0 : PITCH;
  }

  private get exaggeration(): number {
    return this.flat ? 0 : TERRAIN_EXAGGERATION;
  }

  /** Zmení len sklon, stred a priblíženie ostanú. */
  private setFlat(flat: boolean): void {
    this.flat = flat;
    this.draw();
    if (flat) {
      // Až po narovnaní, inak by mapa skočila. V 2D sa potom nedá nakloniť.
      this.map.once('moveend', () => {
        if (this.flat) this.map.setMaxPitch(0);
      });
      this.map.easeTo({ pitch: this.pitch });
      return;
    }
    this.map.setMaxPitch(MAX_PITCH);
    // MapLibre 5.24 po prelete už neupravuje výšku stredu podľa terénu. Koniec pohybu s freezeElevation to obnoví.
    this.map.easeTo({ duration: 0, freezeElevation: true });
    // Kým terén nie je načítaný, má výšku 0 a po naklonení by kamera skončila v hore.
    this.map.once('idle', () => {
      if (!this.flat) this.map.easeTo({ pitch: this.pitch });
    });
  }

  show(pois: Poi[], selectedId: string | undefined): void {
    this.results = pois;
    this.selectedId = selectedId;
    this.matchGuideposts();
    this.draw();
  }

  private async loadGuideposts(): Promise<void> {
    try {
      const response = await fetch(GUIDEPOSTS_URL);
      if (!response.ok) throw new Error(`Smerovníky sa nepodarilo načítať (HTTP ${response.status}).`);
      this.guideposts = (await response.json() as { features: Guidepost[] }).features;
      this.matchGuideposts();
      this.draw();
    } catch (error) {
      // Bez nich mapa funguje, len sa smerovník pri bode ukáže dvakrát.
      console.warn(error);
    }
  }

  /** Spáruje výsledky so stálymi smerovníkmi. Bod so smerovníkom dostane štítok. */
  private matchGuideposts(): void {
    this.match = matchGuideposts(this.guideposts, this.results);
    this.ownGuideposts = new Map([...this.match.own].map(([index, id]) => [id, this.guideposts[index].properties]));
    this.pois = this.results.map((poi) =>
      (!poi.has_guidepost && this.match.hostIds.has(poi.id) ? { ...poi, has_guidepost: true } : poi));
  }

  /** V podklade ostanú len smerovníky, ktoré neukazujú výsledky. Za terénom zmizne ikona aj názov. */
  private updateGuideposts(hiddenIds: Set<string>, markers: Marker[]): void {
    // Zmena filtra prekreslí celý terén, preto len keď smerovníky vidno a keď sa naozaj zmenili.
    if (this.drawnZoom < GUIDEPOST_MIN_ZOOM || !this.map.getLayer('atm-guidepost-names')) return;
    // Názov odsunutého smerovníka je medzi názvami výsledkov.
    const moved = new Set(markers.filter(isMovedGuidepost).map(({ pois }) => pois[0].id));
    const named = [...this.match.own]
      .filter(([, id]) => !hiddenIds.has(id) && !moved.has(id) && id !== this.selectedId).map(([index]) => index);
    const shown = [...this.match.hosted, ...this.match.own.keys()];
    const key = `${shown}|${named}`;
    if (key === this.guidepostKey) return;
    this.guidepostKey = key;
    this.map.setFilter('atm-guideposts', ['!', ['in', ['id'], ['literal', shown]]]);
    this.map.setFilter('atm-guidepost-names', ['in', ['id'], ['literal', named]]);
  }

  private updateLabels(markers: Marker[], options: LabelOptions): void {
    const source = this.map.getSource<GeoJSONSource>('result-labels');
    if (!source) return;
    const labels = labelFeatures(markers, options);
    // Nové dáta prekreslia aj trasy a tieňovanie na teréne, preto len keď sa názvy zmenili.
    const key = JSON.stringify(labels.features);
    if (key === this.labelKey) return;
    this.labelKey = key;
    source.setData(labels);
  }

  private draw(): void {
    // Čakajúci prepočet by hneď zopakoval ten istý výpočet.
    window.clearTimeout(this.hiddenTimer);
    this.hiddenTimer = undefined;
    this.updateHidden();
    this.render();
  }

  /** Počas pohybu sa prekresľuje, len keď sa niektorý bod skryl alebo ukázal. */
  private scheduleHidden(): void {
    if (this.flat || this.hiddenTimer !== undefined) return;
    this.hiddenTimer = window.setTimeout(() => {
      this.hiddenTimer = undefined;
      if (this.updateHidden()) this.render();
    }, HIDDEN_INTERVAL_MS);
  }

  /** Zistí, ktoré body sú za terénom, a vráti, či sa niečo zmenilo. */
  private updateHidden(): boolean {
    const before = this.hidden;
    this.hidden = new Set(this.flat ? [] : this.pois.filter(this.behindTerrain()));
    return before.size !== this.hidden.size || [...this.hidden].some((poi) => !before.has(poi));
  }

  private behindTerrain(): (poi: Poi) => boolean {
    const { terrain, transform } = this.map;
    if (!terrain) return () => false;
    const zoom = this.map.getZoom();
    const { lat: centerLat } = this.map.getCenter();
    if (!this.heightAt || this.heightZoom !== Math.ceil(zoom)) {
      this.heightZoom = Math.ceil(zoom);
      // MapLibre hľadá načítanú dlaždicu len smerom k hrubším, preto sa pýtame na jemnejšiu, než je na obrazovke.
      const tileZoom = Math.min(this.heightZoom + 2, DEM_MAX_ZOOM + 1);
      this.heightCell = Math.max(MIN_HEIGHT_CELL_M, HEIGHT_CELL_PX * metersPerPixel(this.heightZoom, centerLat));
      this.heightAt = cachedHeights(
        (lon, lat) => terrain.getElevationForLngLatZoom(new LngLat(lon, lat), tileZoom),
        this.heightCell,
        AREA_BOUNDS,
      );
    }
    const { heightAt, exaggeration } = this;
    const { lng: lon, lat } = transform.getCameraLngLat();
    const camera = { lon, lat, height: transform.getCameraAltitude() };
    const options = {
      clearance: Math.max(MIN_CLEARANCE_M, CLEARANCE_PX * metersPerPixel(zoom, centerLat)),
      maxHeight: AREA_MAX_ELEVATION * exaggeration,
      step: SIGHT_STEP * this.heightCell,
    };
    const project = this.projection();
    const { clientWidth: width, clientHeight: height } = this.map.getContainer();
    const nearScreen = (at: ScreenPoint | null) => at !== null
      && at[0] > -HIDDEN_MARGIN_PX && at[0] < width + HIDDEN_MARGIN_PX
      && at[1] > -HIDDEN_MARGIN_PX && at[1] < height + HIDDEN_MARGIN_PX;
    return (poi) => nearScreen(project(poi)) && isBehindTerrain(
      { lon: poi.lon, lat: poi.lat, height: poi.ele_m * exaggeration }, camera, heightAt, options);
  }

  /** Zlúči viditeľné body podľa toho, ako sú práve blízko seba na obrazovke. */
  private render(): void {
    const zoom = this.map.getZoom();
    this.drawnZoom = zoom;
    const size = iconSize(zoom);
    const selectedSize = size * SELECTED_SCALE;
    // Vybraný bod sa nesmie stratiť, za terénom je len stlmený.
    const pois = this.pois.filter((poi) => !this.hidden.has(poi) || poi.id === this.selectedId);
    const hiddenIds = new Set([...this.hidden].map((poi) => poi.id));
    const selectedHidden = this.selectedId !== undefined && hiddenIds.has(this.selectedId);
    const markers = zoom >= SEPARATE_ZOOM
      ? separateMarkers(pois, this.selectedId)
      : clusterMarkers(pois, {
        project: this.projection(),
        // Rezerva je na číslo skupiny, ktoré presahuje ikonu.
        slot: { width: size + 12, height: size + 10 },
        size,
        selectedId: this.selectedId,
        selectedSize,
      });
    this.overlay.setProps({
      layers: createResultLayers(markers, size, selectedSize, this.exaggeration, selectedHidden),
    });
    this.updateGuideposts(hiddenIds, markers);
    this.updateLabels(markers, { zoom, size, selectedSize, selectedHidden, guideposts: this.ownGuideposts });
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
    const { exaggeration } = this;
    return (poi) => {
      const at = [poi.lon, poi.lat, poi.ele_m * exaggeration];
      const [x, y, z] = viewport.projectPosition(at);
      const inFront = m[3] * x + m[7] * y + m[11] * z + m[15] > 0;
      if (!inFront) return null;
      const [screenX, screenY] = viewport.project(at);
      return [screenX, screenY];
    };
  }

  /** Ukáže všetky výsledky, bez výsledkov celé územie. */
  frame(pois: Poi[]): void {
    const margins = this.frameMargins();
    const bounds = pois.length ? boundsOf(pois) : new LngLatBounds(AREA_BOUNDS);
    const start = this.map.cameraForBounds(bounds, { padding: margins, maxZoom: FRAME_MAX_ZOOM });
    if (!pois.length || start?.zoom === undefined) {
      this.map.fitBounds(bounds, { padding: margins, pitch: this.pitch, maxZoom: FRAME_MAX_ZOOM });
      return;
    }
    const { clientWidth: width, clientHeight: height } = this.map.getContainer();
    const { top = 0, right = 0, bottom = 0, left = 0 } = this.map.getPadding();
    const elevation = pois.reduce((sum, poi) => sum + poi.ele_m, 0) / pois.length;
    const camera = frameCamera(
      pois,
      { center: bounds.getCenter().toArray(), zoom: start.zoom, elevation: elevation * this.exaggeration },
      {
        width, height, padding: { top, right, bottom, left }, margins, minZoom: this.limits.min, maxZoom: FRAME_MAX_ZOOM,
        pitch: this.pitch, exaggeration: this.exaggeration,
      },
    );
    this.fly(camera.center, camera.zoom, elevation, 0);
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

  private fly(center: LngLatLike, zoom: number, elevation: number, bearing = this.map.getBearing()): void {
    // Dobehnutie predošlého preletu vypne jeho úpravu výšky, preto ho zastavíme ako prvý.
    this.map.stop();
    // MapLibre 5.24 počas preletu nechá stred mapy v pôvodnej výške a bod by skončil mimo stredu.
    const from = this.map.getCenterElevation();
    const to = elevation * this.exaggeration;
    let progress = 1;
    this.map.transformCameraUpdate = () => ({ elevation: from + (to - from) * progress });
    this.map.once('moveend', () => {
      this.map.transformCameraUpdate = null;
    });
    this.map.flyTo({ center, zoom, bearing, pitch: this.pitch, easing: (t) => (progress = easeInOut(t)) });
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
    // Zastavenie preletu tiež ohlási koniec pohybu, preto musí byť pred čakaním naň.
    this.map.stop();
    // Celé územie sa meria až s novým voľným miestom.
    this.map.once('moveend', () => this.updateMinZoom());
    if (animate) this.map.easeTo({ padding, duration: 250 });
    else this.map.setPadding(padding);
  }
}
