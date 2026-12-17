import { useState } from 'react';
import { Check, ChevronDown, Images, WandSparkles } from 'lucide-react';
import { Artwork, isTheme, themeNames, type Theme } from './Artwork';
import './media-visuals.css';

export function MediaPresetPicker({ value, onChange }: { value: string; onChange: (key: string) => void }) {
  const [open, setOpen] = useState(false);
  const selected = isTheme(value) ? value : '';
  const options: (Theme | '')[] = ['', ...Object.keys(themeNames) as Theme[]];
  return <details className="bm-presets" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>
      <Images size={17} />Premade Thumbnails
      <span>{selected ? themeNames[selected] : 'Automatic'}</span>
      <ChevronDown size={16} />
    </summary>
    {open && <div className="bm-preset-grid" role="group" aria-label="Premade Thumbnails">
      {options.map(key => <button key={key} type="button" aria-pressed={selected === key} onClick={() => onChange(key)}>
        <span className={'bm-cover bm-' + (key || 'auto')} aria-hidden="true">
          {key ? <Artwork theme={key} /> : <WandSparkles size={25} />}
        </span>
        {key ? themeNames[key] : 'Automatic'}
        {selected === key && <Check className="bm-picked" size={19} strokeWidth={3} aria-hidden="true" />}
      </button>)}
    </div>}
  </details>;
}
