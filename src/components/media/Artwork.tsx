import { useId } from 'react';
import { occasionArt, occasionPalettes } from './OccasionArt';

export const themeNames = {
  teams: 'Microsoft Teams', microsoft: 'Microsoft', meeting: 'Meeting',
  christmas: 'Christmas Party', halloween: 'Halloween', holiday: 'Holiday Party',
  federal: 'Federal Holiday', dinner: 'Dinner', awards: 'Awards',
  gift: 'Gifts', camera: 'Photography', city: 'City', celebrate: 'Celebration',
};
export type Theme = keyof typeof themeNames;
export function isTheme(value?: string): value is Theme {
  return Boolean(value && Object.hasOwn(themeNames, value));
}
type Paint = (name: string) => string;

const gold = ['#b45a11', '#f6ab37', '#fff3b6', '#ffcb53', '#e48b16', '#ffe392'];
const silver = ['#97bbcf', '#f6ffff', '#b8d5e0', '#e4fcff', '#7794a8'];
const palettes: Record<Theme, Record<string, string[]>> = {
  ...occasionPalettes,
  gift: {
    blueTop: ['#98deff', '#4988ff', '#2656da'],
    blueFront: ['#3c97ff', '#1149ce', '#092a9f'],
    blueSide: ['#0c3c9a', '#07176e', '#06144b'],
    iceTop: ['#ffffff', '#c3f5ff', '#82d4ff'],
    iceFront: ['#b1edff', '#65c4ff', '#2982db'],
    iceSide: ['#4da5ef', '#2a68cb', '#0e3680'],
    pearlTop: ['#eefbff', '#ffffff', '#cbdfff'],
    pearlFront: ['#ffffff', '#eaf4ff', '#97b9ef'],
    pearlSide: ['#c4e5ff', '#8da9ec', '#4772be'],
  },
  camera: {
    silver,
    metal: ['#546980', '#162638', '#061227', '#3d4b5e', '#11182c'],
    glass: ['#173251', '#0a1732', '#3459a7', '#568cd6', '#133044'],
    dark: ['#354f66', '#091525', '#0e263e'],
    flash: ['#91e7ff', '#fff', '#b9f4ff'],
  },
  city: {
    sky: ['#ff8589', '#ffbd89', '#ffecb6'],
    glass: ['#9bf2ff', '#4681ec', '#253781'],
    lit: ['#fff1b5', '#ff937e', '#b362a0'],
    dusk: ['#a49be9', '#7068d4', '#233886'],
    shade: ['#473385', '#152567', '#111d4d'],
    sea: ['#b9edfa', '#6399ee', '#364abf'],
  },
  celebrate: {},
};

function Paints({ prefix, theme }: { prefix: string; theme: Theme }) {
  const gradients: Record<string, string[]> = { gold, ...(theme === 'dinner' ? { silver } : {}), ...palettes[theme] };
  if (theme === 'gift' || theme === 'celebrate') {
    gradients.edge = ['#ffefaa', '#ffbd36', '#cd6810', '#fff0a0', '#f09309'];
    gradients.inside = ['#7d300a', '#ec8e1f', '#ffdc66', '#95400b'];
  }
  return (
    <defs>
      {Object.entries(gradients).map(([name, stops]) => (
        <linearGradient key={name} id={prefix + name} x1="0" y1="0"
          x2={['sky', 'sea', 'lit'].includes(name) ? '0' : '1'} y2={name === 'gold' ? '.28' : '1'}>
          {stops.map((color, i) => <stop key={i} offset={i / (stops.length - 1)} stopColor={color} />)}
        </linearGradient>
      ))}
      <radialGradient id={prefix + 'shadow'}>
        <stop stopColor="#070b34" stopOpacity=".6" />
        <stop offset="1" stopColor="#070b34" stopOpacity="0" />
      </radialGradient>
      {theme === 'celebrate' && [
        ['amber', '#fffde0', '#ffcf64', '#da7417', '#ffdf86'],
        ['rose', '#ffe7ee', '#ff8ba9', '#d12a68', '#ff929e'],
        ['lilac', '#fff1ff', '#bfa9ff', '#6631af', '#cc9dff'],
        ['indigo', '#aca4ff', '#7e6bf2', '#321171', '#9a7bea'],
      ].map(([name, a, b, c, d]) => (
        <radialGradient key={name} id={prefix + name} cx=".32" cy=".26" r=".8">
          <stop stopColor={a} />
          <stop offset=".42" stopColor={b} />
          <stop offset=".84" stopColor={c} />
          <stop offset="1" stopColor={d} />
        </radialGradient>
      ))}
    </defs>
  );
}

function Sparkles({ festive = false }: { festive?: boolean }) {
  return (
    <g>
      {[[87, 117, 11], [176, 53, 16], [242, 15, 5], [327, 34, 9],
        [440, 78, 18], [531, 157, 10], [560, 256, 6], [108, 322, 11],
        [195, 356, 6], [428, 348, 9], [39, 209, 5], [496, 54, 5],
      ].map(([x, y, s], i) => (
        <path key={i} transform={`translate(${x} ${y}) scale(${s / 10})`}
          fill={i % 3 ? '#ffe69f' : '#fff'}
          d="M0 -13 Q1 -1 10 0 Q1 1 0 13 Q-1 1 -10 0 Q-1 -1 0 -13Z" />
      ))}
      {Array.from({ length: festive ? 54 : 25 }, (_, i) => {
        const angle = i * 2.4;
        const x = 305 + (197 + (i * 41) % 70) * Math.sin(angle);
        const y = 194 + (138 + (i * 53) % 50) * Math.cos(angle);
        const color = ['#c6f5ff', '#ffe98f', '#ffffff', '#ffbb49'][i % 4];
        return festive && i % 3 === 0
          ? <path key={i} fill={color} d="M-3 -7 L3 -7 Q0 0 3 7 L-3 7 Q-6 0 -3 -7"
              transform={`translate(${x} ${y}) rotate(${i * 29})`} />
          : <circle key={i} fill={color} cx={x} cy={y} r={1 + (i % 5) * .45} />;
      })}
    </g>
  );
}

function Bow({ p }: { p: Paint }) {
  return (
    <g>
      <ellipse cy="2" rx="79" ry="24" fill={p('shadow')} />
      <path fill={p('edge')} d="M0 -14 C-26 -2 -44 3 -50 29 L-34 20 L-26 35 Q-23 6 0 -3Z" />
      <path fill={p('gold')} d="M0 -13 Q17 12 47 23 L38 9 L58 9 Q24 0 11 -19Z" />
      {[-1, 1].map(side => (
        <g key={side} transform={`scale(${side} 1) rotate(${side * 6})`}>
          <path fill={p('inside')} d="M2 -9 C56 -12 95 3 83 -49 C77 -74 21 -38 2 -9Z" />
          <path fill={p('gold')} stroke="#ffe48b" strokeWidth=".9"
            d="M0 -11 C4 -48 58 -99 83 -49 C54 -63 18 -17 12 -9Z" />
          <path fill={p('edge')} d="M5 -12 C30 -3 84 -22 84 -39 C94 -1 37 7 3 -5Z" />
          <path d="M9 -25 Q36 -70 67 -59" fill="none" stroke="#fff8cd" strokeWidth="2" opacity=".75" />
        </g>
      ))}
      <rect x="-15" y="-25" width="30" height="26" rx="8" fill={p('gold')} transform="rotate(9)" />
    </g>
  );
}

function Gift({ p, tint, pose }: { p: Paint; tint: string; pose: string }) {
  return (
    <g transform={pose}>
      <path d="M-103 9 V113 L0 161 V55Z" fill={p(tint + 'Front')} />
      <path d="M103 9 V113 L0 161 V55Z" fill={p(tint + 'Side')} />
      {[-1, 1].map(side => (
        <g key={side} transform={`scale(${side} 1)`}>
          <path fill={p('gold')} d="M39 32 V143 L65 131 V20Z" />
          <path fill="#000a47" opacity=".28" d="M0 56 V83 L103 30 V5Z" />
          <path d="M0 50 V72 L110 22 V0Z" fill={p(tint + (side > 0 ? 'Side' : 'Front'))} />
          <path d="M39 31 V54 L67 41 V19Z" fill={p('edge')} />
          <path d="M0 72 L110 22" stroke="#d5fbff" strokeOpacity=".4" />
        </g>
      ))}
      <path fill={p(tint + 'Top')} d="M-110 0 L0 -50 L110 0 L0 50Z" />
      <path fill={p('edge')} d="M-67 -20 L-39 -32 L67 20 L39 32Z" />
      <path fill={p('gold')} d="M67 -20 L39 -32 L-67 20 L-39 32Z" />
      <path d="M-110 0 L0 50 L110 0 M0 50 V161" fill="none" stroke="#fff" strokeOpacity=".5" />
      <Bow p={p} />
    </g>
  );
}

function Presents({ p }: { p: Paint }) {
  return (
    <g>
      <ellipse fill={p('shadow')} cx="304" cy="365" rx="206" ry="22" />
      <Gift p={p} tint="ice" pose="translate(117 182) rotate(-21) scale(.58)" />
      <Gift p={p} tint="blue" pose="translate(268 146) rotate(-9) scale(1.23)" />
      <Gift p={p} tint="pearl" pose="translate(461 209) rotate(14) scale(.75)" />
      <Sparkles festive />
    </g>
  );
}

function Camera({ p }: { p: Paint }) {
  return (
    <g>
      <ellipse fill={p('shadow')} cx="300" cy="357" rx="204" ry="20" />
      <g transform="translate(300 201) rotate(-9)">
        <path stroke="#264256" strokeWidth="14" fill="none" d="M158 -35 C330 -85 239 188 173 90" />
        <path stroke={p('silver')} strokeWidth="3" fill="none" d="M158 -39 C330 -89 239 184 173 86" />
        <rect x="-141" y="-114" width="49" height="19" fill={p('silver')} rx="6" />
        <rect x="76" y="-121" width="58" height="25" fill={p('metal')} rx="4" />
        <path d="M80 -112 H132" stroke="#bad0d9" strokeWidth="13" strokeDasharray="2 3" />
        <path fill={p('silver')} d="M-83 -96 L-60 -135 Q-57 -142 -49 -142 H25 Q35 -142 39 -133 L58 -96Z" />
        <rect x="-46" y="-134" width="78" height="30" rx="5" fill={p('dark')} />
        <rect x="-42" y="-130" width="70" height="22" rx="3" fill={p('flash')} />
        <path d="M-38 -119 H25" stroke="#4d9abe" strokeWidth="20" strokeDasharray="1 4" opacity=".6" />
        <rect x="-177" y="-101" width="354" height="210" rx="23" fill={p('metal')} />
        <rect x="-178" y="-103" width="350" height="206" rx="20" fill={p('silver')} />
        <rect x="-178" y="-57" width="350" height="141" rx="10" fill={p('dark')} />
        <rect x="-166" y="-48" width="51" height="125" rx="9" fill={p('metal')} />
        {Array.from({ length: 6 }, (_, i) => (
          <path key={i} d={`M${-158 + i * 7} -39 v105`} stroke="#6b8f9e" opacity=".55" strokeWidth="2.5" />
        ))}
        <rect x="100" y="-94" width="56" height="30" rx="6" fill={p('metal')} />
        <rect x="106" y="-89" width="44" height="20" fill={p('glass')} rx="3" />
        <path d="M110 -85 h21" stroke="#aefffc" strokeWidth="2.5" strokeLinecap="round" />
        <circle cx="-127" cy="-79" r="14" fill={p('metal')} />
        <circle cx="-127" cy="-79" r="10" fill={p('gold')} />
        <circle cx="132" cy="-21" r="6" fill="#ff7456" />
        <g transform="translate(3 13)">
          <circle cx="10" cy="5" r="106" fill={p('metal')} />
          <circle r="105" fill={p('silver')} />
          <circle r="99" fill={p('metal')} />
          <circle r="93" stroke="#718d96" strokeDasharray="1.5 4" strokeWidth="7" />
          <circle r="86" fill={p('dark')} stroke={p('silver')} strokeWidth="3" />
          <circle r="76" fill="#061728" stroke={p('gold')} strokeWidth="2" />
          <circle r="69" fill={p('glass')} />
          <circle r="53" fill={p('dark')} stroke="#5a94ab" />
          <circle r="39" fill="#030c1d" />
          <circle cx="-20" cy="-24" r="23" fill="#72daff" opacity=".36" />
          <ellipse cx="-24" cy="-46" rx="18" ry="6" fill="#fff" transform="rotate(-17)" opacity=".85" />
          <path d="M60 -11 A61 61 0 0 1 -19 58 Q37 58 60 -11" fill="#81faff" />
          <circle cx="25" cy="25" r="8" fill="#94d2ff" opacity=".52" />
        </g>
      </g>
      <Sparkles />
    </g>
  );
}

function Palm({ pose }: { pose: string }) {
  return (
    <g transform={pose} fill="#0b1a4a">
      <path d="M-4 0 Q15 66 -12 153 H6 Q25 62 1 0Z" />
      {[-1, 1].map(side => (
        <g key={side} transform={`scale(${side} 1) rotate(${side * 9})`}>
          {[-55, -21, 12, 51].map(angle => (
            <path key={angle} transform={`rotate(${angle})`}
              d="M0 0 Q49 -34 75 23 Q59 9 48 5 L44 -2 L45 4 L32 1 L24 -7 L27 1 Q13 -3 0 3Z" />
          ))}
        </g>
      ))}
    </g>
  );
}

function Waterfront({ p }: { p: Paint }) {
  const towers = [
    [124, 38, 232], [162, 48, 163], [208, 51, 195], [254, 66, 114],
    [320, 51, 173], [370, 54, 145], [423, 52, 211],
  ];
  return (
    <g>
      <circle fill={p('sky')} cx="301" cy="187" r="156" />
      <circle cx="246" cy="136" r="43" fill="#ffffcd" />
      <path fill="#ffdfab" d="M71 147 H228 L178 154 H60Z M363 91 H520 L423 97 H329Z M118 107 H218 L173 112 H90Z" />
      <path fill={p('dusk')} d="M90 260 L166 201 L212 225 L293 163 L360 198 L425 145 L524 247 V284 H90Z" />
      {towers.map(([x, width, y], i) => (
        <g key={x} transform={`translate(${x} ${y})`}>
          <rect width={width} height={293 - y} fill={p(i % 3 ? 'dusk' : 'glass')} />
          <path fill={p('shade')} d={`M${width} 0 l18 12 V${293 - y} h-18Z`} />
          <rect width="5" height={293 - y} fill={p('lit')} />
          <rect width={width} height="4" fill="#ffe0a0" />
          {Array.from({ length: Math.floor((278 - y) / 10) }, (_, j) => (
            <path key={j} d={`M8 ${10 + j * 10} H${width - 3}`}
              stroke={j % 5 ? '#d7eeff' : '#ffe99a'} opacity={j % 5 ? '.58' : '.84'}
              strokeWidth="4" strokeDasharray={i % 2 ? '5 3' : undefined} />
          ))}
        </g>
      ))}
      <Palm pose="translate(125 148) scale(.95)" />
      <Palm pose="translate(201 220) scale(-.48 .48)" />
      <Palm pose="translate(480 183) scale(-.72 .72)" />
      <Palm pose="translate(419 234) scale(.38)" />
      <path d="M49 293 Q89 271 137 282 Q193 250 230 284 Q302 263 345 279 Q415 259 484 282 Q523 272 551 293Z" fill="#142453" />
      <path d="M49 293 H551 L496 305 H100Z M107 312 H496 L450 325 H149Z M170 332 H449 L389 343 H222Z M248 351 H362 L292 358Z" fill={p('sea')} />
      <path d="M181 294 H320 L282 300 H125Z M215 312 H314 L282 317 H167Z M258 333 H319 L276 337 H233Z" fill="#ffe1a6" />
      <path d="M279 79 Q299 72 308 81 Q313 69 329 69 Q315 73 310 89 Q297 78 279 79Z" fill="#403777" />
      <Sparkles />
    </g>
  );
}

function Balloons({ p }: { p: Paint }) {
  const balloons: [string, number, number, number, number][] = [
    ['indigo', 186, 151, -32, .89], ['rose', 365, 112, 19, 1.03],
    ['lilac', 422, 192, 31, .89], ['amber', 258, 114, -18, 1.13],
    ['indigo', 313, 197, 2, .85],
  ];
  return (
    <g>
      <g fill="none" stroke={p('gold')} strokeWidth="2">
        <path d="M121 73 C51 138 171 80 150 122 S53 130 94 178 S139 216 100 246" />
        <path d="M488 83 C537 117 459 94 481 129 S573 110 535 169 S500 207 540 223" />
        <path d="M273 390 Q314 380 304 330 C280 259 207 250 177 169 M261 132 L304 330 L443 167" />
        <path d="M331 397 Q319 364 304 330 L321 203 M304 330 C388 254 340 211 365 107" />
      </g>
      {balloons.map(([tone, x, y, angle, scale]) => (
        <g key={x} transform={`translate(${x} ${y}) rotate(${angle}) scale(${scale})`}>
          <path d="M0 90 L-8 104 Q0 107 8 104Z" fill={p(tone)} />
          <path d="M0 93 C-28 90 -78 30 -72 -17 C-62 -104 62 -104 72 -17 C78 30 28 90 0 93Z"
            fill={p(tone)} stroke="#ffd6e7" strokeOpacity=".3" />
          <path d="M-55 -8 Q-53 -52 -15 -59" fill="none" stroke="#fff" strokeWidth="8" strokeLinecap="round" opacity=".7" />
          <ellipse cx="-52" cy="10" rx="3" ry="7" fill="#fff" opacity=".6" />
          <path d="M62 -18 Q73 25 28 66 Q58 18 62 -18Z" fill="#fff5e3" opacity=".55" />
        </g>
      ))}
      <g transform="translate(304 337) rotate(-8) scale(.52)"><Bow p={p} /></g>
      <Sparkles festive />
    </g>
  );
}

const art = { ...occasionArt, gift: Presents, camera: Camera, city: Waterfront, celebrate: Balloons };

export function Artwork({ theme }: { theme: Theme }) {
  // A highlight and an event card can show the same art on the same page.
  const prefix = useId();
  const Picture = art[theme];
  return (
    <svg viewBox="0 0 600 400" width="100%" height="100%" preserveAspectRatio="xMidYMid meet"
      aria-hidden="true" focusable="false" xmlns="http://www.w3.org/2000/svg">
      <Paints prefix={prefix} theme={theme} />
      {Object.hasOwn(occasionArt, theme) && <>
        <ellipse cx="300" cy="350" rx="220" ry="28" fill={'url(#' + prefix + 'shadow)'} />
        <Sparkles festive={theme === 'awards' || theme === 'holiday' || theme === 'christmas'} />
      </>}
      <Picture p={name => `url(#${prefix}${name})`} />
    </svg>
  );
}
