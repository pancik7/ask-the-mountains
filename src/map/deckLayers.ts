import type { Layer } from '@deck.gl/core';
import { IconLayer, TextLayer } from '@deck.gl/layers';
import { hasGuidepostBadge } from './cluster';
import type { Marker } from './cluster';
import { ICON_SIZE, MARKER_URLS, SELECTED_MARKER_URLS } from './icons';

const COUNT_FONT_SIZE = 11;
/** Veľkosť štítka smerovníka oproti ikone bodu a jeho posun k pravému hornému okraju. */
const BADGE_SCALE = 0.6;
const BADGE_SHIFT = 0.42;

/** Terén by ikonu odrezal, preto sa celé body za terénom vynechávajú už v MapView. */
const parameters = { depthCompare: 'always' } as const;

const HIDDEN_ALPHA = 0.4 * 255;

/**
 * @param size priemer ikony v pixeloch
 * @param exaggeration násobok výšky bodov, 0 v 2D
 * @param selectedHidden vybraný bod je za terénom, preto je stlmený
 */
export function createResultLayers(
  markers: Marker[], size: number, selectedSize: number, exaggeration: number, selectedHidden: boolean,
): Layer[] {
  const position = ({ anchor }: Marker): [number, number, number] =>
    [anchor.lon, anchor.lat, anchor.ele_m * exaggeration];
  const color = ({ selected }: Marker): [number, number, number, number] =>
    [0, 0, 0, selected && selectedHidden ? HIDDEN_ALPHA : 255];
  return [
    new IconLayer<Marker>({
      id: 'results',
      data: markers,
      pickable: true,
      sizeUnits: 'pixels',
      getPosition: position,
      getPixelOffset: (marker) => marker.offset,
      getIcon: (marker) => ({
        url: (marker.selected ? SELECTED_MARKER_URLS : MARKER_URLS)[marker.category],
        width: ICON_SIZE,
        height: ICON_SIZE,
      }),
      getSize: (marker) => (marker.selected ? selectedSize : size),
      getColor: color,
      parameters,
    }),
    new IconLayer<Marker>({
      id: 'result-guideposts',
      data: markers.filter(hasGuidepostBadge),
      sizeUnits: 'pixels',
      getPosition: position,
      getPixelOffset: ({ offset: [x, y], selected }) => {
        const shift = (selected ? selectedSize : size) * BADGE_SHIFT;
        return [x + shift, y - shift];
      },
      getIcon: () => ({ url: MARKER_URLS.guidepost, width: ICON_SIZE, height: ICON_SIZE }),
      getSize: ({ selected }) => (selected ? selectedSize : size) * BADGE_SCALE,
      getColor: color,
      parameters,
    }),
    new TextLayer<Marker>({
      id: 'result-counts',
      data: markers.filter((marker) => marker.pois.length > 1),
      characterSet: '0123456789',
      fontFamily: 'system-ui, sans-serif',
      fontWeight: 700,
      sizeUnits: 'pixels',
      getPosition: position,
      getPixelOffset: ({ offset: [x, y] }) => [x, y + size / 2],
      getText: (marker) => String(marker.pois.length),
      getSize: COUNT_FONT_SIZE,
      getColor: [255, 255, 255],
      background: true,
      getBackgroundColor: [20, 28, 32],
      backgroundPadding: [4, 1],
      backgroundBorderRadius: 6,
      parameters,
    }),
  ];
}
