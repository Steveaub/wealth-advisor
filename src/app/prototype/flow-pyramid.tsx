import { money } from '@/components/format';
import type { Allocation } from './goals';
import styles from './prototype.module.css';
export function FlowPyramid({
  income,
  spending,
  allocation,
  runway,
  funded,
  layer,
  onLayer,
}: {
  income: number | null;
  spending: number | null;
  allocation: Allocation | null;
  runway: number | null;
  funded: number | null;
  layer: string;
  onLayer: (id: string) => void;
}) {
  const layers = [
    {
      id: 'today',
      name: '01 Today',
      points: '320,25 260,155 380,155',
      y: 113,
      detail: 'Bills & lifestyle',
      fill: '#e7d1a8',
    },
    {
      id: 'safety',
      name: '02 Safety',
      points: '257,163 197,300 443,300 383,163',
      y: 218,
      detail: runway === null ? 'Confirm cash and budget' : `${runway.toFixed(1)} months of backup`,
      fill: '#c7d2d9',
    },
    {
      id: 'optional',
      name: '03 Work Optional',
      points: '194,308 132,448 508,448 446,308',
      y: 362,
      detail:
        funded === null
          ? 'Confirm lifestyle and investments'
          : `${funded.toFixed(1)} lifestyle months / year`,
      fill: '#343f52',
    },
  ];
  return (
    <svg
      className={styles.flowDiagram}
      viewBox="0 0 640 475"
      aria-label="Monthly income flows from the left into Today, Safety and Work Optional; spending leaves on the right"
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
          {income === null ? 'Not confirmed' : money(income)}
        </text>
        <text x="495" y="38">
          Spending out
        </text>
        <text x="495" y="66">
          {spending === null ? 'Not confirmed' : money(spending)}
        </text>
        <text x="90" y="121">
          Today {spending === null ? 'Not confirmed' : money(spending)}
        </text>
        <text x="20" y="202">
          To Safety
        </text>
        <text x="20" y="226" data-testid="reserve-flow">
          {allocation === null ? 'Not proposed' : `${money(allocation.reserve)}/mo`}
        </text>
        <text x="20" y="350">
          To investments
        </text>
        <text x="20" y="374" data-testid="investment-flow">
          {allocation === null ? 'Not proposed' : `${money(allocation.investments)}/mo`}
        </text>
      </g>
      {layers.map((l) => (
        <g
          key={l.id}
          role="button"
          tabIndex={0}
          aria-label={l.name}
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
            points={l.points}
            fill={l.fill}
            stroke={layer === l.id ? '#a33b25' : '#faf7f0'}
            strokeWidth={layer === l.id ? 3 : 1}
          />
          <g
            pointerEvents="none"
            fill={l.id === 'optional' ? 'white' : '#242424'}
            textAnchor="middle"
          >
            <text x="320" y={l.y} fontSize={l.id === 'today' ? 24 : 25}>
              {l.name.slice(3)}
            </text>
            <text x="320" y={l.y + 27} fontSize={l.id === 'today' ? 14 : 18}>
              {l.detail}
            </text>
          </g>
        </g>
      ))}
    </svg>
  );
}
