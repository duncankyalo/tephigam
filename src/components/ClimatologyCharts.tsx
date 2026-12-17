import React, { useMemo, useState } from 'react';
import { Download, Layers } from 'lucide-react';
import type { CompositeProfile, SoundingProfile } from '../types/sounding';
import { buildCompositeProfile } from '../lib/cleaning';
import { exportCombinedCleanedCSV, exportIndicesSummaryCSV } from '../lib/parsers';

interface ClimatologyChartsProps {
  profiles: SoundingProfile[];
  activeProfileId: string | null;
  onSelectProfile: (id: string) => void;
  onApplyComposite: (comp: CompositeProfile | null) => void;
  activeComposite: CompositeProfile | null;
}

type SeasonFilter = 'ALL' | 'MAM' | 'JJAS' | 'OND' | 'JF';
type MetricKey = 'cape' | 'pwatMm' | 'freezingLevelM' | 'kIndex';

const METRIC_META: Record<MetricKey, { label: string; unit: string; color: string }> = {
  cape: { label: 'CAPE', unit: 'J/kg', color: '#D97706' },
  pwatMm: { label: 'Precipitable Water (PWAT)', unit: 'mm', color: '#0284C7' },
  freezingLevelM: { label: 'Freezing Level (0°C)', unit: 'm MSL', color: '#059669' },
  kIndex: { label: 'K-Index', unit: '°C', color: '#DC2626' },
};

function matchesSeason(month: number, season: SeasonFilter): boolean {
  if (season === 'ALL') return true;
  if (season === 'MAM') return month >= 3 && month <= 5;
  if (season === 'JJAS') return month >= 6 && month <= 9;
  if (season === 'OND') return month >= 10 && month <= 12;
  return month === 1 || month === 2;
}

function triggerDownload(content: string, filename: string) {
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export const ClimatologyCharts: React.FC<ClimatologyChartsProps> = ({
  profiles,
  activeProfileId,
  onSelectProfile,
  onApplyComposite,
  activeComposite,
}) => {
  const [season, setSeason] = useState<SeasonFilter>('ALL');
  const [yearFilter, setYearFilter] = useState<string>('ALL');
  const [metric, setMetric] = useState<MetricKey>('cape');

  const years = useMemo(() => {
    const s = new Set<number>(profiles.map((p) => p.year));
    return Array.from(s).sort((a, b) => a - b);
  }, [profiles]);

  const filtered = useMemo(() => {
    return profiles
      .filter((p) => matchesSeason(p.month, season))
      .filter((p) => yearFilter === 'ALL' || p.year === Number(yearFilter))
      .sort((a, b) => a.timestampUtc.localeCompare(b.timestampUtc));
  }, [profiles, season, yearFilter]);

  const generatedComposite = useMemo(() => {
    const label = `${season === 'ALL' ? 'All Seasons' : season} ${yearFilter === 'ALL' ? '2010–2026' : yearFilter}`;
    return buildCompositeProfile(filtered, label);
  }, [filtered, season, yearFilter]);

  // SVG Time Series geometry
  const W = 860;
  const H = 240;
  const PL = 56;
  const PR = 20;
  const PT = 20;
  const PB = 34;
  const PW = W - PL - PR;
  const PH = H - PT - PB;

  const seriesData = useMemo(() => {
    const pts: { x: number; y: number; val: number; profile: SoundingProfile }[] = [];
    const valid = filtered
      .map((p) => ({ p, val: p.indices[metric] }))
      .filter((x): x is { p: SoundingProfile; val: number } => typeof x.val === 'number' && Number.isFinite(x.val));

    if (valid.length === 0) return { pts: [], minV: 0, maxV: 100, pathD: '' };

    let minV = Math.min(...valid.map((v) => v.val));
    let maxV = Math.max(...valid.map((v) => v.val));
    if (minV === maxV) {
      minV = Math.max(0, minV - 10);
      maxV = maxV + 10;
    } else {
      const pad = (maxV - minV) * 0.1;
      minV = metric === 'cape' || metric === 'pwatMm' ? Math.max(0, minV - pad) : minV - pad;
      maxV += pad;
    }

    valid.forEach((item, idx) => {
      const x = valid.length === 1 ? PL + PW / 2 : PL + (idx / (valid.length - 1)) * PW;
      const y = PT + (1 - (item.val - minV) / (maxV - minV)) * PH;
      pts.push({ x, y, val: item.val, profile: item.p });
    });

    const pathD = pts.map((pt, i) => `${i === 0 ? 'M' : 'L'}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(' ');
    return { pts, minV, maxV, pathD };
  }, [filtered, metric]);

  const meta = METRIC_META[metric];

  return (
    <div className="space-y-6">
      {/* Filter & Composite Generator Toolbar */}
      <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1523] rounded-lg p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-900 rounded-md">
            {(['ALL', 'MAM', 'JJAS', 'OND', 'JF'] as SeasonFilter[]).map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setSeason(s)}
                className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                  season === s
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {s === 'ALL' ? 'All Seasons' : s}
              </button>
            ))}
          </div>

          <select
            value={yearFilter}
            onChange={(e) => setYearFilter(e.target.value)}
            className="px-3 py-1.5 text-xs font-mono border border-slate-200 dark:border-slate-700 rounded-md bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200"
          >
            <option value="ALL">All Years ({profiles.length} soundings)</option>
            {years.map((y) => (
              <option key={y} value={String(y)}>
                {y}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={!generatedComposite}
            onClick={() =>
              onApplyComposite(
                activeComposite?.label === generatedComposite?.label ? null : generatedComposite
              )
            }
            className={`px-3 py-1.5 text-xs font-medium rounded-md border transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 ${
              activeComposite && activeComposite.label === generatedComposite?.label
                ? 'bg-blue-600 border-blue-600 text-white'
                : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800'
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
            <span>
              {activeComposite && activeComposite.label === generatedComposite?.label
                ? 'Composite Overlay Active'
                : 'Overlay Composite on Tephigram'}
            </span>
          </button>

          <button
            type="button"
            disabled={filtered.length === 0}
            onClick={() =>
              triggerDownload(
                exportIndicesSummaryCSV(filtered),
                `sounding_indices_${season}_${yearFilter}.csv`
              )
            }
            className="px-3 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-40"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Indices CSV</span>
          </button>

          <button
            type="button"
            disabled={filtered.length === 0}
            onClick={() =>
              triggerDownload(
                exportCombinedCleanedCSV(filtered),
                `cleaned_soundings_${season}_${yearFilter}.csv`
              )
            }
            className="px-3 py-1.5 text-xs font-medium rounded-md bg-blue-600 text-white hover:bg-blue-700 transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-40"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Combined Cleaned CSV</span>
          </button>
        </div>
      </div>

      {/* Composite Summary KPIs */}
      {generatedComposite && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1523] rounded-lg p-4">
            <div className="text-xs uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Sample Size
            </div>
            <div className="mt-1 text-2xl font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
              {generatedComposite.count}
              <span className="text-xs font-normal text-slate-400 ml-1.5">profiles</span>
            </div>
          </div>
          <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1523] rounded-lg p-4">
            <div className="text-xs uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Mean CAPE
            </div>
            <div className="mt-1 text-2xl font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
              {generatedComposite.meanCape}
              <span className="text-xs font-normal text-slate-400 ml-1.5">J/kg</span>
            </div>
          </div>
          <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1523] rounded-lg p-4">
            <div className="text-xs uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Mean PWAT
            </div>
            <div className="mt-1 text-2xl font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
              {generatedComposite.meanPwat}
              <span className="text-xs font-normal text-slate-400 ml-1.5">mm</span>
            </div>
          </div>
          <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1523] rounded-lg p-4">
            <div className="text-xs uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Mean 0°C Level
            </div>
            <div className="mt-1 text-2xl font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
              {generatedComposite.meanFreezingM ?? '—'}
              <span className="text-xs font-normal text-slate-400 ml-1.5">m MSL</span>
            </div>
          </div>
        </div>
      )}

      {/* Time-Series Explorer */}
      <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1523] rounded-lg p-4">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Multi-Year Thermodynamic Time Series ({meta.label})
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Click any observation point to load that sounding onto the Tephigram.
            </p>
          </div>
          <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-900 rounded-md">
            {(Object.keys(METRIC_META) as MetricKey[]).map((k) => (
              <button
                key={k}
                type="button"
                onClick={() => setMetric(k)}
                className={`px-2.5 py-1 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                  metric === k
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {METRIC_META[k].label.split(' ')[0]}
              </button>
            ))}
          </div>
        </div>

        {seriesData.pts.length === 0 ? (
          <div className="h-44 flex items-center justify-center text-sm text-slate-500 dark:text-slate-400">
            No matching sounding observations for the selected filter.
          </div>
        ) : (
          <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto block">
            {[0, 0.25, 0.5, 0.75, 1].map((t) => {
              const y = PT + t * PH;
              const val = seriesData.maxV - t * (seriesData.maxV - seriesData.minV);
              return (
                <g key={t}>
                  <line
                    x1={PL}
                    y1={y}
                    x2={PL + PW}
                    y2={y}
                    stroke="currentColor"
                    className="text-slate-200 dark:text-slate-800"
                    strokeWidth={1}
                  />
                  <text
                    x={PL - 8}
                    y={y + 3.5}
                    textAnchor="end"
                    fontSize={10}
                    fontFamily="IBM Plex Mono, monospace"
                    className="fill-slate-500 dark:fill-slate-400"
                  >
                    {val.toFixed(metric === 'pwatMm' ? 1 : 0)}
                  </text>
                </g>
              );
            })}

            <path d={seriesData.pathD} fill="none" stroke={meta.color} strokeWidth={1.8} />

            {seriesData.pts.map((pt) => {
              const isActive = pt.profile.id === activeProfileId;
              return (
                <circle
                  key={pt.profile.id}
                  cx={pt.x}
                  cy={pt.y}
                  r={isActive ? 5.5 : 3.5}
                  fill={isActive ? '#2563EB' : meta.color}
                  stroke="#FFFFFF"
                  strokeWidth={1.2}
                  className="cursor-pointer"
                  onClick={() => onSelectProfile(pt.profile.id)}
                >
                  <title>{`${pt.profile.timestampUtc.slice(0, 16)} UTC: ${pt.val} ${meta.unit}`}</title>
                </circle>
              );
            })}

            {/* X axis start / mid / end timestamps */}
            {seriesData.pts.length >= 1 && (
              <>
                <text
                  x={seriesData.pts[0].x}
                  y={H - 10}
                  textAnchor="start"
                  fontSize={10}
                  fontFamily="IBM Plex Mono, monospace"
                  className="fill-slate-500 dark:fill-slate-400"
                >
                  {seriesData.pts[0].profile.timestampUtc.slice(0, 10)}
                </text>
                {seriesData.pts.length >= 2 && (
                  <text
                    x={seriesData.pts[seriesData.pts.length - 1].x}
                    y={H - 10}
                    textAnchor="end"
                    fontSize={10}
                    fontFamily="IBM Plex Mono, monospace"
                    className="fill-slate-500 dark:fill-slate-400"
                  >
                    {seriesData.pts[seriesData.pts.length - 1].profile.timestampUtc.slice(0, 10)}
                  </text>
                )}
              </>
            )}
          </svg>
        )}
      </div>

      {/* Generated Composite Vertical Profile Table */}
      {generatedComposite && (
        <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1523] rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Synthesized Vertical Atmospheric Profile ({generatedComposite.label})
            </h3>
            <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
              Standard Levels · Mean ± P10/P90
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs font-mono tabular-nums">
              <thead className="bg-slate-50 dark:bg-slate-900/70 text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-slate-800">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Pressure (hPa)</th>
                  <th className="px-4 py-2.5 font-medium">Mean T (°C)</th>
                  <th className="px-4 py-2.5 font-medium">P10–P90 T (°C)</th>
                  <th className="px-4 py-2.5 font-medium">Mean Td (°C)</th>
                  <th className="px-4 py-2.5 font-medium">P10–P90 Td (°C)</th>
                  <th className="px-4 py-2.5 font-medium">Mean Wind u/v (kt)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                {generatedComposite.pressures.map((p, i) => {
                  if (generatedComposite.meanT[i] === null) return null;
                  return (
                    <tr key={p} className="hover:bg-slate-50/70 dark:hover:bg-slate-900/40">
                      <td className="px-4 py-2 font-semibold text-slate-900 dark:text-slate-100">{p}</td>
                      <td className="px-4 py-2 text-red-600 dark:text-red-400">
                        {generatedComposite.meanT[i]?.toFixed(1)}
                      </td>
                      <td className="px-4 py-2 text-slate-600 dark:text-slate-300">
                        {generatedComposite.p10T[i]?.toFixed(1)} to {generatedComposite.p90T[i]?.toFixed(1)}
                      </td>
                      <td className="px-4 py-2 text-sky-600 dark:text-sky-400">
                        {generatedComposite.meanTd[i]?.toFixed(1) ?? '—'}
                      </td>
                      <td className="px-4 py-2 text-slate-600 dark:text-slate-300">
                        {generatedComposite.p10Td[i] !== null
                          ? `${generatedComposite.p10Td[i]?.toFixed(1)} to ${generatedComposite.p90Td[i]?.toFixed(1)}`
                          : '—'}
                      </td>
                      <td className="px-4 py-2 text-slate-600 dark:text-slate-300">
                        {generatedComposite.meanUKt[i] !== null
                          ? `${generatedComposite.meanUKt[i]?.toFixed(1)}, ${generatedComposite.meanVKt[i]?.toFixed(1)}`
                          : '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
