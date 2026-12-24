/** The built-in photos, shipped with the app at phone size (Unsplash License, see ui/public/backgrounds/CREDITS.md). */
import { BACKGROUND_GRIDS } from './backgrounds.generated';
import { unpackGrid } from './grid-codec';

const FILES = {
  lounge: require('../../../assets/backgrounds/lounge.jpg'),
  dunes: require('../../../assets/backgrounds/dunes.jpg'),
  alpenglow: require('../../../assets/backgrounds/alpenglow.jpg'),
  'city-night': require('../../../assets/backgrounds/city-night.jpg'),
  lake: require('../../../assets/backgrounds/lake.jpg'),
  'forest-mist': require('../../../assets/backgrounds/forest-mist.jpg'),
  coast: require('../../../assets/backgrounds/coast.jpg'),
  'summit-night': require('../../../assets/backgrounds/summit-night.jpg'),
};

/** Same ids, names and order as the web's Appearance page. */
export const BUILTIN_BACKGROUNDS = [
  { id: 'lounge', label: 'Lounge' },
  { id: 'dunes', label: 'Dunes' },
  { id: 'alpenglow', label: 'Alpenglow' },
  { id: 'city-night', label: 'City night' },
  { id: 'lake', label: 'Morning lake' },
  { id: 'forest-mist', label: 'Forest mist' },
  { id: 'coast', label: 'Coast' },
  { id: 'summit-night', label: 'Summit night' },
];

const cache = {};
/** `{ key, source, grid, width, height }` for a `builtin:<id>` ref, or null (an id newer than this app). */
export function builtinPhoto(ref) {
  const id = String(ref || '').replace(/^builtin:/, '');
  if (!FILES[id]) return null;
  if (!cache[id]) {
    const grid = unpackGrid(BACKGROUND_GRIDS[id]);
    cache[id] = { key: `builtin:${id}`, source: FILES[id], grid, width: grid.width, height: grid.height };
  }
  return cache[id];
}
