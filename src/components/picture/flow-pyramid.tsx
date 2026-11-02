import styles from './picture.module.css';

export interface PyramidLayer {
  id: string;
  /** Short name shown inside the layer, e.g. "Safety". */
  title: string;
  /** One line under the title; callers pass engine figures or a "Needs: …" state. */
  detail: string;
  /** Accessible name; defaults to the title and detail. */
  ariaLabel?: string;
}

/**
 * The whiteboard triangle: income flows in on the left, spending leaves on the right, and three
 * layers stack from Today (top) to the long-term layer (base). Purely presentational: every
 * string is formatted by the caller from engine results, so missing values never render as $0.
 */
export function FlowPyramid({
  income,
  spending,
  toSafety,
  toLongTerm,
  safetyFlowLabel = 'To Safety',
  longTermFlowLabel = 'To investments',
  layers,
  layer,
  onLayer,
}: {
  income: string;
  spending: string;
  toSafety: string;
  toLongTerm: string;
  safetyFlowLabel?: string;
  longTermFlowLabel?: string;
  layers: readonly [PyramidLayer, PyramidLayer, PyramidLayer];
  layer: string;
  onLayer: (id: string) => void;
}) {
  // `fit` is a little under the shape's width at the top of the detail line's glyphs, so a long
  // detail cannot cross its edges.
  const geometry = [
    {
      points: '320,25 260,155 380,155',
      y: 113,
      fill: '#e7d1a8',
      ink: '#242424',
      size: [24, 13],
      fit: 88,
    },
    {
      points: '257,163 197,300 443,300 383,163',
      y: 218,
      fill: '#c7d2d9',
      ink: '#242424',
      size: [25, 18],
      fit: 176,
    },
    {
      points: '194,308 132,448 508,448 446,308',
      y: 362,
      fill: '#343f52',
      ink: 'white',
      size: [25, 18],
      fit: 300,
    },
  ];
  /** Squeezes text only when its estimated width would exceed `max` (SVG text never wraps). */
  const fit = (text: string, fontSize: number, max: number) =>
    text.length * fontSize * 0.56 > max
      ? { textLength: max, lengthAdjust: 'spacingAndGlyphs' as const }
      : {};
  return (
    <svg
      className={styles.flowDiagram}
      viewBox="0 0 640 475"
      aria-label={`Monthly income flows from the left into ${layers.map((l) => l.title).join(', ')}; spending leaves on the right`}
    >
      <defs>
        <marker
          id="flow-arrow"
          viewBox="0 0 10 10"
          refX="8"
          refY="5"
          markerWidth="6"
          markerHeight="6"
          orient="auto-start-reverse"
        >
          <path d="M0 0 L10 5 L0 10 z" fill="#713423" />
        </marker>
      </defs>
      <g fill="none" stroke="#713423" strokeWidth="2" markerEnd="url(#flow-arrow)">
        <path d="M8 86 L8 135 L265 135" />
        <path d="M8 135 L8 240 L223 240" />
        <path d="M8 240 L8 392 L151 392" />
        <path d="M375 135 L575 135 L575 86" />
      </g>
      <g className={styles.flowLabels} fill="#242424">
        <text x="8" y="38">
          Monthly income
        </text>
        <text x="8" y="66" data-testid="monthly-income">
          {income}
        </text>
        <text x="632" y="38" textAnchor="end">
          Monthly spending
        </text>
        <text x="632" y="66" textAnchor="end">
          {spending}
        </text>
        {/* Right-aligned to end before the Today shape, whatever the spending text's length. */}
        <text x="250" y="121" textAnchor="end" {...fit(`${layers[0].title} ${spending}`, 19, 230)}>
          {layers[0].title} {spending}
        </text>
        <text x="20" y="199">
          {safetyFlowLabel}
        </text>
        <text x="20" y="226" data-testid="reserve-flow">
          {toSafety}
        </text>
        <text x="20" y="347">
          {longTermFlowLabel}
        </text>
        <text x="20" y="374" data-testid="investment-flow">
          {toLongTerm}
        </text>
      </g>
      {layers.map((l, i) => (
        <g
          key={l.id}
          role="button"
          tabIndex={0}
          aria-label={l.ariaLabel ?? `${l.title}: ${l.detail}`}
          aria-pressed={layer === l.id}
          aria-controls="layer-detail"
          onMouseEnter={() => onLayer(l.id)}
          onFocus={() => onLayer(l.id)}
          onClick={() => onLayer(l.id)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              onLayer(l.id);
            }
          }}
          className={styles.svgLayer}
        >
          <polygon
            points={geometry[i].points}
            fill={geometry[i].fill}
            stroke={layer === l.id ? '#a33b25' : '#faf7f0'}
            strokeWidth={layer === l.id ? 3 : 1}
          />
          <g pointerEvents="none" fill={geometry[i].ink} textAnchor="middle">
            <text x="320" y={geometry[i].y} fontSize={geometry[i].size[0]}>
              {l.title}
            </text>
            <text
              x="320"
              y={geometry[i].y + 27}
              fontSize={geometry[i].size[1]}
              {...fit(l.detail, geometry[i].size[1], geometry[i].fit)}
            >
              {l.detail}
            </text>
          </g>
        </g>
      ))}
    </svg>
  );
}
