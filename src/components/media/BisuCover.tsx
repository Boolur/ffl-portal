import { bisuArtwork, type BisuPreset } from '../../lib/bisuArtwork';

export function BisuCover({ preset, banner = false }: { preset: BisuPreset; banner?: boolean }) {
  return <span className={'bm-cover bm-brand bm-' + preset + (banner ? ' bm-banner' : '')} aria-hidden="true">
    <span className="bm-brand-field">
      {/* Keep the original vector or PNG intact at every size. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={bisuArtwork[preset].src} alt="" loading="lazy" />
    </span>
  </span>;
}
