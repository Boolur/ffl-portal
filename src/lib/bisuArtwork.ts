// Persist stable keys only. Artwork comes from the bundled catalog, never a
// client-provided path or an uploaded SVG.
export const bisuArtwork = {
  'bisu-sky': { label: 'Blue on sky', src: '/media/bisu/logo-blue.svg' },
  'bisu-navy': { label: 'White on navy', src: '/media/bisu/logo-white.svg' },
  'bisu-white': { label: 'Blue on white', src: '/media/bisu/logo-on-white.svg' },
  'bisu-silver': { label: 'Black on silver', src: '/media/bisu/logo-black.svg' },
  'bisu-square': { label: 'Square logo', src: '/media/bisu/logo-square.png' },
  'bisu-symbol': { label: 'BISU symbol', src: '/media/bisu/symbol.png' },
} as const;

export type BisuPreset = keyof typeof bisuArtwork;
export const bisuPresets = Object.keys(bisuArtwork) as BisuPreset[];

export function isBisuPreset(value?: string): value is BisuPreset {
  return typeof value === 'string' && Object.hasOwn(bisuArtwork, value);
}
