import React, { useMemo } from 'react';
import type { SoundingProfile } from '../types/sounding';

interface HodographChartProps {
  profile: SoundingProfile | null;
  isDark: boolean;
}

const SIZE = 280;
const CENTER = SIZE / 2;
const MAX_KT = 60;
const R_MAX = 112;

export const HodographChart: React.FC<HodographChartProps> = ({ profile, isDark }) => {
  const { pathD, points } = useMemo(() => {
    if (!profile) return { pathD: '', points: [] };
    const sfcZ = profile.indices.surfaceHeight;
    const lvls = profile.cleanedLevels.filter(
      (l) => l.uKt !== null && l.vKt !== null && l.height - sfcZ <= 12500
    );
    const pts = lvls.map((l) => {
      const aglKm = (l.height - sfcZ) / 1000;
      const scale = R_MAX / MAX_KT;
      const x = CENTER + (l.uKt ?? 0) * scale;
      const y = CENTER - (l.vKt ?? 0) * scale;
      let color = '#EF4444'; // 0-3 km
      if (aglKm >= 3 && aglKm < 6) color = '#10B981';
      else if (aglKm >= 6 && aglKm < 9) color = '#0284C7';
      else if (aglKm >= 9) color = '#8B5CF6';
      return { x, y, aglKm, p: l.pressure, speedKt: l.speedKt ?? 0, color };
    });

    const d = pts
      .map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
      .join(' ');
    return { pathD: d, points: pts };
  }, [profile]);

  const rings = [20, 40, 60];

  return (
    <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1523] rounded-lg p-4">
      <div className="flex items-center justify-between mb-2">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
          Wind Hodograph (0–12 km AGL)
        </h3>
        <span className="text-xs font-mono tabular-nums text-slate-500 dark:text-slate-400">
          0–6 km Shear: {profile?.indices.bulkShear06Kt ?? '—'} kt
        </span>
      </div>

      <svg viewBox={`0 0 ${SIZE} ${SIZE}`} className="w-full max-w-[260px] mx-auto block">
        <rect width={SIZE} height={SIZE} fill="transparent" />
        {rings.map((kt) => {
          const r = (kt / MAX_KT) * R_MAX;
          return (
            <g key={kt}>
              <circle
                cx={CENTER}
                cy={CENTER}
                r={r}
                fill="none"
                stroke={isDark ? '#1E293B' : '#E2E8F0'}
                strokeWidth={1}
              />
              <text
                x={CENTER + 3}
                y={CENTER - r + 10}
                fontSize={9}
                fontFamily="IBM Plex Mono, monospace"
                fill={isDark ? '#64748B' : '#94A3B8'}
              >
                {kt}kt
              </text>
            </g>
          );
        })}

        <line
          x1={CENTER - R_MAX}
          y1={CENTER}
          x2={CENTER + R_MAX}
          y2={CENTER}
          stroke={isDark ? '#334155' : '#CBD5E1'}
          strokeWidth={1}
        />
        <line
          x1={CENTER}
          y1={CENTER - R_MAX}
          x2={CENTER}
          y2={CENTER + R_MAX}
          stroke={isDark ? '#334155' : '#CBD5E1'}
          strokeWidth={1}
        />

        {pathD && (
          <path
            d={pathD}
            fill="none"
            stroke={isDark ? '#94A3B8' : '#475569'}
            strokeWidth={1.6}
          />
        )}
        {points.map((pt, idx) => (
          <circle key={idx} cx={pt.x} cy={pt.y} r={3} fill={pt.color}>
            <title>{`${pt.p} hPa (${pt.aglKm.toFixed(1)} km AGL): ${pt.speedKt} kt`}</title>
          </circle>
        ))}
      </svg>

      <div className="mt-2 flex items-center justify-center gap-3 text-[11px] font-mono text-slate-500 dark:text-slate-400">
        <span className="inline-flex items-center gap-1">
          <span className="w-2 h-2 rounded-full bg-red-500 inline-block" /> 0–3km
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="w-2 h-2 rounded-full bg-emerald-500 inline-block" /> 3–6km
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="w-2 h-2 rounded-full bg-sky-600 inline-block" /> 6–9km
        </span>
        <span className="inline-flex items-center gap-1">
          <span className="w-2 h-2 rounded-full bg-violet-500 inline-block" /> 9–12km
        </span>
      </div>
    </div>
  );
};
