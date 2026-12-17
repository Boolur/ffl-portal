import { useState } from 'react';
import { Check, ChevronDown, Images, WandSparkles } from 'lucide-react';
import { Artwork, isTheme, themeNames, type Theme } from './Artwork';
import { bisuArtwork, bisuPresets, isBisuPreset } from '../../lib/bisuArtwork';
import { BisuCover } from './BisuCover';
import './media-visuals.css';

export function MediaPresetPicker({ value, onChange }: { value: string; onChange: (key: string) => void }) {
  const [open, setOpen] = useState(false);
  const selected = isTheme(value) || isBisuPreset(value) ? value : '';
  const label = isBisuPreset(selected) ? bisuArtwork[selected].label : selected ? themeNames[selected] : 'Automatic';
  const options: (Theme | '')[] = ['', ...Object.keys(themeNames) as Theme[]];
  const check = <Check className="bm-picked" size={19} strokeWidth={3} aria-hidden="true" />;
  return <details className="bm-presets" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>
      <Images size={17} />
      <span className="bm-preset-title">Premade Thumbnails &amp; Banners<small>BISU Assets · Themes &amp; occasions</small></span>
      <span>{label}</span>
      <ChevronDown size={16} />
    </summary>
    {open && <>
      <div className="bm-preset-heading">BISU Assets</div>
      <div className="bm-preset-grid bm-brand-grid" role="group" aria-label="BISU Assets">
        {bisuPresets.map(key => <button key={key} type="button" aria-pressed={selected === key} onClick={() => onChange(key)}>
          <BisuCover preset={key} />
          {bisuArtwork[key].label}
          {selected === key && check}
        </button>)}
      </div>
      <div className="bm-preset-heading">Themes &amp; occasions</div>
      <div className="bm-preset-grid" role="group" aria-label="Themes and occasions">
        {options.map(key => <button key={key} type="button" aria-pressed={selected === key} onClick={() => onChange(key)}>
          <span className={'bm-cover bm-' + (key || 'auto')} aria-hidden="true">
            {key ? <Artwork theme={key} /> : <WandSparkles size={25} />}
          </span>
          {key ? themeNames[key] : 'Automatic'}
          {selected === key && check}
        </button>)}
      </div>
    </>}
  </details>;
}
