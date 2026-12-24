import { Map as MapLibreMap, NavigationControl } from 'maplibre-gl';
import type { RasterDEMSourceSpecification } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import {
  AREA_BOUNDS, BASEMAP_STYLE_URL, DEM_ATTRIBUTION, DEM_MAX_ZOOM, DEM_TILES_URL, DEM_TILE_SIZE, PITCH,
  TERRAIN_EXAGGERATION,
} from './config';

function demSource(): RasterDEMSourceSpecification {
  return {
    type: 'raster-dem',
    tiles: [DEM_TILES_URL],
    encoding: 'terrarium',
    tileSize: DEM_TILE_SIZE,
    maxzoom: DEM_MAX_ZOOM,
    attribution: DEM_ATTRIBUTION,
  };
}

/** Vytvorí mapu s 3D terénom a tieňovaním svahov. */
export function createTerrainMap(container: HTMLElement): MapLibreMap {
  const map = new MapLibreMap({
    container,
    style: BASEMAP_STYLE_URL,
    bounds: AREA_BOUNDS,
    pitch: PITCH,
    maxPitch: 75,
  });
  map.addControl(new NavigationControl({ visualizePitch: true }), 'top-right');
  map.on('style.load', () => {
    // Tieňovanie má vlastný zdroj, terén si totiž vyberá iné úrovne dlaždíc.
    map.addSource('terrain', demSource());
    map.addSource('hillshade', demSource());
    const firstLabel = map.getStyle().layers.find((layer) => layer.type === 'symbol')?.id;
    map.addLayer(
      {
        id: 'hillshade',
        type: 'hillshade',
        source: 'hillshade',
        paint: { 'hillshade-exaggeration': 0.45, 'hillshade-shadow-color': '#3d4a4f' },
      },
      firstLabel,
    );
    map.setTerrain({ source: 'terrain', exaggeration: TERRAIN_EXAGGERATION });
  });
  return map;
}
