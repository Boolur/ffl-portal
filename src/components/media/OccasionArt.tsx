type Paints = { p: (name: string) => string };

const pearl = ['#ffffff', '#e7f4ff', '#99bbec'];
const ink = ['#5d7092', '#102647', '#06122c'];
export const occasionPalettes = {
  teams: {
    lilac: ['#e2dcff', '#ac9ffd', '#766bdf'],
    purple: ['#938dff', '#5c55d2', '#372d92'],
    tile: ['#afa5ff', '#7368ea', '#443bbd', '#4233a2'],
  },
  microsoft: { pearl, edge: ['#9ebee5', '#f7ffff', '#6695ce'] },
  meeting: { pearl, ink, screen: ['#e8f9ff', '#9addf7'] },
  christmas: { pine: ['#8aefd1', '#109770', '#035453', '#0a7560'], berry: ['#fff4d1', '#ff524c', '#8e0b2a'] },
  halloween: { squash: ['#ffef91', '#ffab27', '#fb681b', '#a43216'], fire: ['#fffbbb', '#ffbc28'] },
  holiday: { pearl, crimson: ['#ffbd96', '#f24358', '#ab123f', '#ed6773'], blue: ['#cbfcff', '#63c7fe', '#1069c7', '#56b3e9'] },
  federal: { pearl, stripe: ['#e53047', '#ff5756', '#ae1638', '#f7374d'], cobalt: ['#13459a', '#2256bc', '#092762'] },
  dinner: { ink, dome: ['#bad9fb', '#ffffff', '#b1c5dc', '#527196', '#d7e1ec'] },
  awards: { ink, cup: ['#fffde5', '#ffe78e', '#e29927', '#a95e08', '#ffca67'] },
};

function Star({ x, y, size, color }: { x: number; y: number; size: number; color: string }) {
  return <path transform={`translate(${x} ${y}) scale(${size / 10})`} fill={color}
    d="M0 -10 2.95 -4 9.51 -3.09 4.76 1.55 5.88 8.09 0 5 -5.88 8.09 -4.76 1.55 -9.51 -3.09 -2.95 -4Z" />;
}

function Teams({ p }: Paints) {
  return <g>
    <circle cx="412" cy="123" r="42" fill={p('purple')} />
    <path d="M365 180H456Q472 180 472 196V238A60 60 0 0 1 352 238V196Q352 180 365 180" fill={p('purple')} />
    <circle cx="304" cy="98" r="56" fill={p('lilac')} />
    <path d="M232 169H376Q391 169 391 184V244A87 87 0 0 1 217 244V184Q217 169 232 169" fill={p('lilac')} />
    <rect x="149" y="139" width="177" height="171" rx="21" fill="#210c79" opacity=".32" />
    <rect x="132" y="129" width="178" height="169" rx="20" fill="#342b99" />
    <rect x="130" y="125" width="175" height="167" rx="20" fill={p('tile')} stroke="#aaa0ff" strokeWidth="2" />
    <path d="M169 161H266V181H229V258H206V181H169Z" fill="white" />
  </g>;
}

function Microsoft({ p }: Paints) {
  return <g transform="rotate(-8 300 200)">
    <rect x="164" y="70" width="276" height="276" rx="54" fill={p('edge')} />
    <rect x="160" y="57" width="276" height="276" rx="54" fill={p('pearl')} stroke="#fff" strokeWidth="3" />
    {['#f25022','#7fba00','#00a4ef','#ffb900'].map((color, i) =>
      <rect key={color} x={206 + (i % 2) * 96} y={103 + Math.floor(i / 2) * 96} width="88" height="88" fill={color} />)}
  </g>;
}

function Meeting({ p }: Paints) {
  return <g>
    <rect x="117" y="66" rx="22" width="366" height="250" fill={p('ink')} stroke="#b0e3ff" strokeWidth="4" />
    <rect x="131" y="84" width="338" height="210" rx="9" fill={p('screen')} />
    <circle cx="300" cy="75" r="3" fill="#9fc7d7" />
    {['#2189dc','#6b5ad1','#109786'].map((color, i) =>
      <g key={color} transform={`translate(${197 + i * 103} 172)`}>
        <rect x="-47" y="-62" rx="10" width="94" height="124" fill={color} />
        <circle cy="-13" r="24" fill={p('pearl')} />
        <path d="M-39 62V55A39 34 0 0 1 39 55V62Z" fill={p('pearl')} />
      </g>)}
    <path d="M79 308H521Q519 332 492 332H108Q81 332 79 308" fill={p('pearl')} />
    <path d="M251 308H349Q349 318 337 318H263Q251 318 251 308" fill="#6c8cb2" />
    <rect x="266" y="247" width="68" height="32" rx="16" fill="#e4415a" />
    <path d="M282 264Q300 248 318 264L312 270L304 265V262H296V265L288 270Z" fill="white" />
    <circle cx="238" cy="263" r="15" fill="#27426b" />
    <path d="M231 258H240V268H231ZM240 263 246 258V268Z" fill="#fff" />
    <circle cx="362" cy="263" r="15" fill="#27426b" />
    <g stroke="white" strokeWidth="2" fill="none">
      <rect x="359" y="254" width="6" height="10" rx="3" />
      <path d="M356 262A6 6 0 0 0 368 262M362 268V272" />
    </g>
  </g>;
}

function Christmas({ p }: Paints) {
  return <g>
    <rect x="274" y="271" width="52" height="73" rx="8" fill={p('gold')} />
    {[130, 100, 74].map((r, i) =>
      <g key={r} transform={`translate(300 ${303 - i * 67}) scale(${r / 100})`}>
        <path d="M0 -127Q-40 -56 -105 -4Q-109 2 -101 5Q-14 27 101 5Q109 2 105 -4Q40 -56 0 -127" fill={p('pine')} />
        <path d="M-68 -37Q-5 1 83 -20" stroke={p('gold')} strokeWidth="5" fill="none" />
        <path d="M-103 -4Q-49 -47 -17 -96Q-47 -31 -103 -4Z" fill="#b9fff4" opacity=".58" />
        {[-56, 0, 58].map((x, j) => <circle key={x} cx={x} cy={-22 + j % 2 * 13} r="10" fill={p((i+j) % 2 ? 'gold' : 'berry')} />)}
      </g>)}
    <Star x={300} y={66} size={43} color={p('gold')} />
    <Star x={300} y={66} size={21} color="#fffac9" />
  </g>;
}

function Halloween({ p }: Paints) {
  return <g>
    <path d="M422 35A66 66 0 1 0 483 116A59 59 0 0 1 422 35" fill={p('fire')} />
    <path d="M287 140Q299 93 262 65L293 56Q330 85 315 144" fill="#3d7454" stroke="#254237" strokeWidth="6" />
    {[[-72,68], [72,68], [-39,61], [39,61], [0,60]].map(([dx, rx], i) =>
      <ellipse key={dx} cx={300 + dx} cy="227" rx={rx} ry={104 + 3 * i} fill={p('squash')} stroke="#a4421d" strokeWidth="3" />)}
    <g fill={p('fire')} stroke="#6d2319" strokeWidth="9" strokeLinejoin="round">
      <path d="M215 207L240 165 273 215ZM385 207L360 165 327 215ZM283 239L300 215 317 239Z" />
      <path d="M202 243L240 258V271H263V262Q299 277 351 258V268H371V253L397 242Q372 299 314 305V290H289V306Q228 298 202 243Z" />
    </g>
    {[[156, 114, 1], [489, 189, .7], [225, 62, .5]].map(([x, y, scale]) =>
      <path key={x} transform={`translate(${x} ${y}) rotate(-12) scale(${scale})`}
        d="M-56 -18Q-26 -22 -9 -4L-8 -15 0 -10 8 -15 9 -4Q26 -22 56 -18Q38 -9 36 5Q18 0 0 23Q-18 0 -36 5Q-38 -9 -56 -18" fill="#1b1033" />)}
  </g>;
}

function Holiday({ p }: Paints) {
  return <g>
    {[[387, 166, .8], [235, 229, 1]].map(([x, y, scale], i) =>
      <g key={x} transform={`translate(${x} ${y}) scale(${scale})`}>
        <path d="M0 -250V-111" fill="none" stroke="#ffedaf" strokeWidth="3" />
        <rect x="-24" y="-129" width="48" height="36" rx="8" fill={p('gold')} />
        <circle r="106" fill={p(i ? 'crimson' : 'blue')} />
        <path d="M-80 -28Q-69 -90 12 -90Q-60 -62 -80 -28Z" fill="#fff" opacity=".63" />
        <g stroke="white" strokeWidth="6" strokeLinecap="round" fill="none">
          {[0,60,120,180,240,300].map(angle =>
            <path key={angle} transform={`rotate(${angle})`} d="M0 0V-66M-16 -55L0 -40 16 -55M-12 -27L0 -16 12 -27" />)}
        </g>
        <circle r="11" fill={p('gold')} />
      </g>)}
  </g>;
}

function Federal({ p }: Paints) {
  return <g>
    <path d="M153 88Q220 49 302 88T466 88V244Q384 283 302 244T153 244Z" fill={p('pearl')} />
    {Array.from({ length: 7 }, (_, i) => <path key={i} transform={`translate(0 ${24 * i})`}
      d="M153 88Q220 49 302 88T466 88V100Q384 139 302 100T153 100Z" fill={p('stripe')} />)}
    <path d="M153 88Q220 49 285 81V165Q220 133 153 172Z" fill={p('cobalt')} />
    {Array.from({ length: 9 }, (_, row) => Array.from({ length: row % 2 ? 5 : 6 }, (_, col) => {
      const x = 163 + 22 * col + row % 2 * 11;
      return <Star key={col} x={x} y={77 + 8.4 * row + (x - 223) ** 2 / 225} size={4} color="#fff" />;
    }))}
    <rect x="142" y="66" width="14" height="275" rx="6" fill={p('gold')} />
    <circle cx="149" cy="62" r="15" fill={p('gold')} />
    <rect x="108" y="331" width="82" height="15" rx="7" fill={p('gold')} />
  </g>;
}

function Dinner({ p }: Paints) {
  return <g>
    {[231, 300, 369].map((x, i) => <path key={x} transform={`translate(${x} ${i === 1 ? 30 : 53})`}
      d="M3 0Q-21 14 -7 29T-4 57Q18 42 4 27T3 0" fill="#fff0d1" opacity=".75" />)}
    <rect x="280" y="101" width="40" height="29" rx="13" fill={p('gold')} />
    <path d="M137 274A163 154 0 0 1 463 274Z" fill={p('dome')} />
    <path d="M158 257Q170 151 280 136Q195 168 192 257Z" fill="#fff" opacity=".75" />
    <rect x="126" y="261" width="348" height="14" rx="7" fill={p('gold')} />
    <path d="M101 283H499Q467 319 402 319H198Q133 319 101 283" fill={p('silver')} />
    <rect x="86" y="277" width="428" height="13" rx="6.5" fill={p('ink')} />
    <rect x="86" y="272" width="428" height="10" rx="5" fill={p('gold')} />
    <path d="M361 128Q364 164 395 167Q364 170 361 206Q358 170 327 167Q358 164 361 128" fill="#fff" />
  </g>;
}

function Awards({ p }: Paints) {
  return <g>
    <path d="M221 103H153Q153 205 252 207M379 103H447Q447 205 348 207"
      fill="none" stroke={p('gold')} strokeWidth="17" strokeLinejoin="round" />
    <path d="M280 219Q294 269 251 278V294H349V278Q306 269 320 219" fill={p('gold')} />
    <path d="M202 72H398Q391 241 300 241Q209 241 202 72" fill={p('cup')} />
    <path d="M219 78Q226 213 286 226Q243 196 240 78" fill="#fff9cd" opacity=".7" />
    <rect x="189" y="57" width="222" height="22" rx="11" fill={p('gold')} />
    <Star x={300} y={153} size={48} color="#b56913" />
    <Star x={300} y={149} size={45} color="#fff8c7" />
    <rect x="237" y="278" width="126" height="16" rx="8" fill={p('gold')} />
    <rect x="224" y="291" width="152" height="54" rx="10" fill={p('ink')} />
    <rect x="250" y="302" width="100" height="27" rx="4" fill={p('gold')} />
    <rect x="206" y="338" width="188" height="11" rx="5.5" fill={p('gold')} />
  </g>;
}

export const occasionArt = {
  teams: Teams, microsoft: Microsoft, meeting: Meeting, christmas: Christmas, halloween: Halloween,
  holiday: Holiday, federal: Federal, dinner: Dinner, awards: Awards,
};
