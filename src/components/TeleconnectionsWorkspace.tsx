import React, { useEffect, useMemo, useState } from 'react';
import { BookOpen, RefreshCw } from 'lucide-react';
import type { ParcelType, QCOptions, RawSoundingRow, SoundingProfile } from '../types/sounding';
import { buildSoundingProfile } from '../lib/cleaning';
import { findStationMeta } from '../lib/stations';
import { generateJupyterNotebookJSON } from '../lib/notebookGenerator';
import {
  type ClimateIndicesData,
  computeLinearRegression,
  computeMonsoonAnalysis,
  CROSS_SECTION_PRESSURES,
  enrichSoundingsWithClimateModes,
  getMonsoonSeason,
  summarizePhaseBucket,
} from '../lib/teleconnections';

interface TeleconnectionsWorkspaceProps {
  profiles: SoundingProfile[];
  qcOptions: QCOptions;
  parcelType: ParcelType;
  onAddProfiles: (newProfiles: SoundingProfile[], activateFirst?: boolean) => void;
  onSelectProfile: (id: string) => void;
}

type ModeTab = 'monsoon' | 'qbo' | 'enso' | 'iod' | 'mjo';

function triggerFileDownload(content: string, filename: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

/** Reusable 2010-2026 NOAA Climate Index Time-Series SVG Chart */
const ClimateSeriesChart: React.FC<{
  title: string;
  subtitle: string;
  points: Array<{ label: string; value: number }>;
  posThreshold: number;
  negThreshold: number;
  unit: string;
}> = ({ title, subtitle, points, posThreshold, negThreshold, unit }) => {
  const W = 860;
  const H = 210;
  const PL = 50;
  const PR = 18;
  const PT = 18;
  const PB = 30;
  const PW = W - PL - PR;
  const PH = H - PT - PB;

  if (points.length === 0) {
    return (
      <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1523] rounded-lg p-6 text-xs text-slate-500">
        Waiting for NOAA climate index series…
      </div>
    );
  }

  const maxAbs = Math.max(
    Math.abs(posThreshold) * 1.5,
    ...points.map((p) => Math.abs(p.value))
  );
  const minV = -maxAbs * 1.1;
  const maxV = maxAbs * 1.1;
  const yZero = PT + ((maxV - 0) / (maxV - minV)) * PH;
  const yPosT = PT + ((maxV - posThreshold) / (maxV - minV)) * PH;
  const yNegT = PT + ((maxV - negThreshold) / (maxV - minV)) * PH;

  const barW = Math.max(1.5, PW / points.length - 0.5);

  return (
    <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1523] rounded-lg p-4">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <div>
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">{title}</h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">{subtitle}</p>
        </div>
        <div className="text-xs font-mono text-slate-500 dark:text-slate-400">
          Thresholds: +{posThreshold} / {negThreshold} {unit}
        </div>
      </div>

      <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto block">
        <line
          x1={PL}
          y1={yZero}
          x2={PL + PW}
          y2={yZero}
          stroke="currentColor"
          className="text-slate-300 dark:text-slate-700"
          strokeWidth={1}
        />
        <line
          x1={PL}
          y1={yPosT}
          x2={PL + PW}
          y2={yPosT}
          stroke="#DC2626"
          strokeDasharray="3 3"
          strokeWidth={0.9}
          opacity={0.7}
        />
        <line
          x1={PL}
          y1={yNegT}
          x2={PL + PW}
          y2={yNegT}
          stroke="#0284C7"
          strokeDasharray="3 3"
          strokeWidth={0.9}
          opacity={0.7}
        />

        {points.map((pt, idx) => {
          const x = PL + (idx / points.length) * PW;
          const yVal = PT + ((maxV - pt.value) / (maxV - minV)) * PH;
          const top = Math.min(yZero, yVal);
          const height = Math.max(1, Math.abs(yZero - yVal));
          let fill = '#94A3B8';
          if (pt.value >= posThreshold) fill = '#DC2626';
          else if (pt.value <= negThreshold) fill = '#0284C7';
          return (
            <rect key={`${pt.label}-${idx}`} x={x} y={top} width={barW} height={height} fill={fill} opacity={0.85}>
              <title>{`${pt.label}: ${pt.value.toFixed(2)} ${unit}`}</title>
            </rect>
          );
        })}

        <text x={PL - 6} y={PT + 8} textAnchor="end" fontSize={10} fontFamily="IBM Plex Mono, monospace" className="fill-slate-500">
          +{maxV.toFixed(1)}
        </text>
        <text x={PL - 6} y={yZero + 3} textAnchor="end" fontSize={10} fontFamily="IBM Plex Mono, monospace" className="fill-slate-500">
          0
        </text>
        <text x={PL - 6} y={PT + PH} textAnchor="end" fontSize={10} fontFamily="IBM Plex Mono, monospace" className="fill-slate-500">
          {minV.toFixed(1)}
        </text>
        <text x={PL} y={H - 8} fontSize={10} fontFamily="IBM Plex Mono, monospace" className="fill-slate-500">
          {points[0].label}
        </text>
        <text x={PL + PW} y={H - 8} textAnchor="end" fontSize={10} fontFamily="IBM Plex Mono, monospace" className="fill-slate-500">
          {points[points.length - 1].label}
        </text>
      </svg>
    </div>
  );
};

/** Scatter + Regression Line SVG */
const ScatterRegressionPlot: React.FC<{
  title: string;
  xLabel: string;
  yLabel: string;
  pairs: Array<{ x: number; y: number; label: string; id: string }>;
  onSelect: (id: string) => void;
}> = ({ title, xLabel, yLabel, pairs, onSelect }) => {
  const reg = useMemo(() => computeLinearRegression(pairs), [pairs]);
  const W = 420;
  const H = 250;
  const PL = 48;
  const PR = 18;
  const PT = 18;
  const PB = 34;
  const PW = W - PL - PR;
  const PH = H - PT - PB;

  if (pairs.length < 3) {
    return (
      <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1523] rounded-lg p-4 text-xs text-slate-500">
        Load at least 3 matched soundings to compute {title} regression.
      </div>
    );
  }

  const minX = Math.min(...pairs.map((p) => p.x));
  const maxX = Math.max(...pairs.map((p) => p.x));
  const spanX = maxX - minX || 1;
  const minY = Math.min(...pairs.map((p) => p.y));
  const maxY = Math.max(...pairs.map((p) => p.y));
  const spanY = maxY - minY || 1;

  const toX = (x: number) => PL + ((x - minX) / spanX) * PW;
  const toY = (y: number) => PT + (1 - (y - minY) / spanY) * PH;

  return (
    <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1523] rounded-lg p-4">
      <div className="flex items-center justify-between gap-2 mb-2">
        <h4 className="text-xs font-semibold text-slate-900 dark:text-slate-100">{title}</h4>
        {reg && (
          <span className="text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-300">
            r = {reg.r >= 0 ? '+' : ''}{reg.r.toFixed(3)} · p = {reg.pValueApprox.toFixed(4)} · n={reg.n}
          </span>
        )}
      </div>

      <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto block">
        <rect x={PL} y={PT} width={PW} height={PH} fill="none" stroke="currentColor" className="text-slate-200 dark:text-slate-800" />
        {pairs.map((pt) => (
          <circle
            key={pt.id}
            cx={toX(pt.x)}
            cy={toY(pt.y)}
            r={3}
            fill="#2563EB"
            opacity={0.65}
            className="cursor-pointer hover:opacity-100"
            onClick={() => onSelect(pt.id)}
          >
            <title>{`${pt.label}: ${xLabel}=${pt.x.toFixed(2)}, ${yLabel}=${pt.y.toFixed(1)}`}</title>
          </circle>
        ))}

        {reg && (
          <line
            x1={toX(minX)}
            y1={toY(reg.slope * minX + reg.intercept)}
            x2={toX(maxX)}
            y2={toY(reg.slope * maxX + reg.intercept)}
            stroke="#DC2626"
            strokeWidth={1.8}
          />
        )}

        <text x={PL + PW / 2} y={H - 8} textAnchor="middle" fontSize={10} className="fill-slate-500">
          {xLabel}
        </text>
        <text x={14} y={PT + PH / 2} textAnchor="middle" transform={`rotate(-90, 14, ${PT + PH / 2})`} fontSize={10} className="fill-slate-500">
          {yLabel}
        </text>
      </svg>
    </div>
  );
};

export const TeleconnectionsWorkspace: React.FC<TeleconnectionsWorkspaceProps> = ({
  profiles,
  qcOptions,
  parcelType,
  onAddProfiles,
  onSelectProfile,
}) => {
  const [modeTab, setModeTab] = useState<ModeTab>('monsoon');
  const [climateData, setClimateData] = useState<ClimateIndicesData | null>(null);
  const [loadingIndices, setLoadingIndices] = useState(false);
  const [indicesError, setIndicesError] = useState<string | null>(null);
  const [igraLoading, setIgraLoading] = useState(false);
  const [iodOndOnly, setIodOndOnly] = useState(false);
  const [mjoActiveOnly, setMjoActiveOnly] = useState(true);

  const loadIndices = async () => {
    setLoadingIndices(true);
    setIndicesError(null);
    try {
      const resp = await fetch('/api/climate-indices');
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        setIndicesError(data.error || 'Failed to load NOAA climate indices.');
      } else {
        setClimateData(data);
      }
    } catch (err) {
      setIndicesError(err instanceof Error ? err.message : 'Network error loading climate indices');
    } finally {
      setLoadingIndices(false);
    }
  };

  useEffect(() => {
    loadIndices();
  }, []);

  const primaryStation = profiles[0]?.station ?? '63741';
  const stationMeta = findStationMeta(primaryStation);

  const loadQuickIgra2010_2026 = async () => {
    setIgraLoading(true);
    try {
      const resp = await fetch(
        `/api/igra?igraId=${encodeURIComponent(stationMeta.igraId)}&startYear=2010&endYear=2026&hours=0,12`
      );
      const data = await resp.json();
      if (resp.ok && data.ok && Array.isArray(data.soundings)) {
        const built: SoundingProfile[] = data.soundings.map(
          (s: { station: string; timestampUtc: string; latitude: number; longitude: number; rows: RawSoundingRow[] }) =>
            buildSoundingProfile({
              station: s.station,
              timestampUtc: s.timestampUtc,
              source: 'IGRAv2',
              rawRows: s.rows,
              qcOptions,
              parcelType,
              latitude: s.latitude,
              longitude: s.longitude,
            })
        );
        onAddProfiles(built, true);
      }
    } finally {
      setIgraLoading(false);
    }
  };

  const downloadNotebook = () => {
    const nb = generateJupyterNotebookJSON({
      station: stationMeta.id,
      igraId: stationMeta.igraId,
      stationName: stationMeta.name,
      startYear: 2010,
      endYear: 2026,
      hours: [0, 12],
      delaySeconds: 1.0,
    });
    triggerFileDownload(nb, `sounding_${stationMeta.id}_tephigram_teleconnections_2010_2026.ipynb`, 'application/x-ipynb+json');
  };

  const monsoon = useMemo(() => computeMonsoonAnalysis(profiles), [profiles]);
  const enriched = useMemo(
    () => enrichSoundingsWithClimateModes(profiles, climateData),
    [profiles, climateData]
  );

  // QBO buckets
  const qboBuckets = useMemo(() => {
    const valid = enriched.filter((e) => e.qbo30 !== null);
    return [
      summarizePhaseBucket('QBO Westerly (u30 > +2 m/s)', valid.filter((e) => e.qbo30! > 2)),
      summarizePhaseBucket('QBO Neutral (-2 to +2 m/s)', valid.filter((e) => e.qbo30! >= -2 && e.qbo30! <= 2)),
      summarizePhaseBucket('QBO Easterly (u30 < -2 m/s)', valid.filter((e) => e.qbo30! < -2)),
    ];
  }, [enriched]);

  // ENSO buckets
  const ensoBuckets = useMemo(() => {
    const valid = enriched.filter((e) => e.oni !== null);
    return [
      summarizePhaseBucket('El Niño (ONI ≥ +0.5°C)', valid.filter((e) => e.oni! >= 0.5)),
      summarizePhaseBucket('ENSO Neutral (-0.5 to +0.5°C)', valid.filter((e) => e.oni! > -0.5 && e.oni! < 0.5)),
      summarizePhaseBucket('La Niña (ONI ≤ -0.5°C)', valid.filter((e) => e.oni! <= -0.5)),
    ];
  }, [enriched]);

  // IOD buckets + Joint ENSO x IOD matrix
  const iodSubset = useMemo(
    () => (iodOndOnly ? enriched.filter((e) => getMonsoonSeason(e.profile.month) === 'OND') : enriched),
    [enriched, iodOndOnly]
  );

  const iodBuckets = useMemo(() => {
    const valid = iodSubset.filter((e) => e.dmi !== null);
    return [
      summarizePhaseBucket('Positive IOD (DMI ≥ +0.4°C)', valid.filter((e) => e.dmi! >= 0.4)),
      summarizePhaseBucket('IOD Neutral (-0.4 to +0.4°C)', valid.filter((e) => e.dmi! > -0.4 && e.dmi! < 0.4)),
      summarizePhaseBucket('Negative IOD (DMI ≤ -0.4°C)', valid.filter((e) => e.dmi! <= -0.4)),
    ];
  }, [iodSubset]);

  const jointEnsoIod = useMemo(() => {
    const valid = iodSubset.filter((e) => e.oni !== null && e.dmi !== null);
    return [
      summarizePhaseBucket('El Niño + +IOD (Amplified Wet OND)', valid.filter((e) => e.oni! >= 0.5 && e.dmi! >= 0.4)),
      summarizePhaseBucket('El Niño + Neutral/Neg IOD', valid.filter((e) => e.oni! >= 0.5 && e.dmi! < 0.4)),
      summarizePhaseBucket('ENSO Neutral + +IOD', valid.filter((e) => Math.abs(e.oni!) < 0.5 && e.dmi! >= 0.4)),
      summarizePhaseBucket('La Niña + -IOD (Suppressed Convection)', valid.filter((e) => e.oni! <= -0.5 && e.dmi! <= -0.4)),
    ];
  }, [iodSubset]);

  // MJO 8-phase summary
  const mjoItems = useMemo(() => {
    const matched = enriched.filter((e) => e.mjoPhase !== null && e.mjoAmp !== null);
    return mjoActiveOnly ? matched.filter((e) => e.mjoAmp! >= 1.0) : matched;
  }, [enriched, mjoActiveOnly]);

  const mjoPhaseBuckets = useMemo(() => {
    return [1, 2, 3, 4, 5, 6, 7, 8].map((ph) =>
      summarizePhaseBucket(`Phase ${ph}`, mjoItems.filter((e) => e.mjoPhase === ph))
    );
  }, [mjoItems]);

  return (
    <div className="space-y-6">
      {/* Top Teleconnections Control & Feed Strip */}
      <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1523] rounded-lg p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-900 rounded-md overflow-x-auto">
            {(
              [
                { id: 'monsoon', label: 'Monsoon Regimes' },
                { id: 'qbo', label: 'QBO (30 hPa)' },
                { id: 'enso', label: 'ENSO (ONI)' },
                { id: 'iod', label: 'IOD (DMI)' },
                { id: 'mjo', label: 'MJO (OMI Phases)' },
              ] as const
            ).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setModeTab(t.id)}
                className={`px-3 py-1.5 text-xs font-medium rounded transition-colors whitespace-nowrap shrink-0 ${
                  modeTab === t.id
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          <span className="text-xs font-mono text-slate-500 dark:text-slate-400">
            {profiles.length} sounding{profiles.length === 1 ? '' : 's'} matched
            {climateData
              ? ` · NOAA Feeds: ${[
                  climateData.sources.oni && 'ONI',
                  climateData.sources.dmi && 'DMI',
                  climateData.sources.qbo && 'QBO',
                  climateData.sources.mjo && 'OMI',
                ]
                  .filter(Boolean)
                  .join(' / ')}`
              : ''}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {profiles.length < 20 && (
            <button
              type="button"
              disabled={igraLoading}
              onClick={loadQuickIgra2010_2026}
              className="px-3 py-1.5 text-xs font-medium rounded-md bg-blue-600 text-white hover:bg-blue-700 transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              {igraLoading
                ? `Loading ${stationMeta.igraId}…`
                : `Load 2010–2026 ${stationMeta.id} IGRA Archive`}
            </button>
          )}
          <button
            type="button"
            disabled={loadingIndices}
            onClick={loadIndices}
            className="px-3 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingIndices ? 'animate-spin' : ''}`} />
            <span>Refresh NOAA Indices</span>
          </button>
          <button
            type="button"
            onClick={downloadNotebook}
            className="px-3 py-1.5 text-xs font-medium rounded-md border border-slate-200 dark:border-slate-700 hover:bg-slate-50 dark:hover:bg-slate-800 flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <BookOpen className="w-3.5 h-3.5" />
            <span>Download .ipynb</span>
          </button>
        </div>
      </div>

      {indicesError && (
        <div className="text-xs text-rose-700 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900 rounded px-4 py-2.5">
          ✖ {indicesError}
        </div>
      )}

      {/* 1. MONSOON ANALYSIS */}
      {modeTab === 'monsoon' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            {monsoon.regimes.map((r) => (
              <div
                key={r.season}
                className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1523] rounded-lg p-4 space-y-2.5"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                    {r.label}
                  </span>
                  <span className="text-xs font-mono tabular-nums text-slate-400">n={r.count}</span>
                </div>
                <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
                  {r.description}
                </p>
                <div className="pt-2 border-t border-slate-100 dark:border-slate-800 grid grid-cols-2 gap-y-1.5 text-xs font-mono tabular-nums">
                  <div>
                    <span className="text-slate-400">CAPE: </span>
                    <span className="font-semibold text-amber-600 dark:text-amber-400">{r.meanCape}</span>
                  </div>
                  <div>
                    <span className="text-slate-400">PWAT: </span>
                    <span className="font-semibold text-sky-600 dark:text-sky-400">{r.meanPwat}mm</span>
                  </div>
                  <div>
                    <span className="text-slate-400">850–700 u/v: </span>
                    <span>{r.lowLevelU ?? '—'}/{r.lowLevelV ?? '—'}</span>
                  </div>
                  <div>
                    <span className="text-slate-400">200–100 u: </span>
                    <span>{r.upperJetU ?? '—'}kt</span>
                  </div>
                  <div>
                    <span className="text-slate-400">Shear u: </span>
                    <span>{r.shearU800_200 ?? '—'}kt</span>
                  </div>
                  <div>
                    <span className="text-slate-400">Mid RH: </span>
                    <span>{r.midLevelRh ?? '—'}%</span>
                  </div>
                </div>
              </div>
            ))}
          </div>

          {/* Monthly Vertical Zonal Wind (u) Cross-Section */}
          <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1523] rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Annual Monsoon Vertical Zonal Wind (u, kt) Cross-Section
                </h3>
                <p className="text-xs text-slate-500">
                  Negative values (blue) indicate easterly flow (Tropical Easterly Jet aloft / trade easterlies); positive (amber/red) indicate westerlies.
                </p>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-center text-xs font-mono tabular-nums">
                <thead className="bg-slate-50 dark:bg-slate-900/70 text-slate-500 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-3 py-2 text-left font-medium">P (hPa)</th>
                    {monsoon.monthlyCrossSection.map((m) => (
                      <th key={m.month} className="px-2 py-2 font-medium">
                        {m.monthLabel}
                        <div className="text-[10px] font-normal text-slate-400">n={m.count}</div>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {[...CROSS_SECTION_PRESSURES].reverse().map((p) => (
                    <tr key={p}>
                      <td className="px-3 py-2 text-left font-semibold bg-slate-50/50 dark:bg-slate-900/30">
                        {p}
                      </td>
                      {monsoon.monthlyCrossSection.map((m) => {
                        const u = m.uByPressure[p];
                        let bg = '';
                        if (u !== null) {
                          if (u <= -25) bg = 'bg-sky-600/25 text-sky-800 dark:text-sky-200';
                          else if (u <= -10) bg = 'bg-sky-500/15 text-sky-700 dark:text-sky-300';
                          else if (u < 0) bg = 'bg-sky-500/5';
                          else if (u >= 15) bg = 'bg-amber-600/25 text-amber-900 dark:text-amber-200';
                          else if (u > 0) bg = 'bg-amber-500/10';
                        }
                        return (
                          <td key={`${p}-${m.month}`} className={`px-2 py-2 ${bg}`}>
                            {u !== null ? u.toFixed(1) : '—'}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* 2. QBO DEEP ANALYSIS */}
      {modeTab === 'qbo' && (
        <div className="space-y-6">
          <ClimateSeriesChart
            title="Quasi-Biennial Oscillation (QBO · 30 hPa Equatorial Zonal Wind)"
            subtitle="NOAA PSL monthly 30 hPa zonal wind (m/s), 2010–2026. Red = Westerly (QBO-W), Blue = Easterly (QBO-E)."
            points={(climateData?.qbo ?? []).map((x) => ({
              label: `${x.year}-${String(x.month).padStart(2, '0')}`,
              value: x.u30,
            }))}
            posThreshold={2}
            negThreshold={-2}
            unit="m/s"
          />

          <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1523] rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                QBO Phase Modulation of Nairobi Troposphere &amp; Cold-Point Tropopause
              </h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs font-mono tabular-nums">
                <thead className="bg-slate-50 dark:bg-slate-900/70 text-slate-500 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-4 py-2.5 font-sans font-medium">QBO Regime</th>
                    <th className="px-4 py-2.5 font-medium">Count</th>
                    <th className="px-4 py-2.5 font-medium">Mean CAPE (J/kg)</th>
                    <th className="px-4 py-2.5 font-medium">Mean PWAT (mm)</th>
                    <th className="px-4 py-2.5 font-medium">100 hPa Temp (°C)</th>
                    <th className="px-4 py-2.5 font-medium">200 hPa u (m/s)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {qboBuckets.map((b) => (
                    <tr key={b.label}>
                      <td className="px-4 py-2.5 font-sans font-medium">{b.label}</td>
                      <td className="px-4 py-2.5">{b.count}</td>
                      <td className="px-4 py-2.5 text-amber-600 dark:text-amber-400">{b.meanCape}</td>
                      <td className="px-4 py-2.5 text-sky-600 dark:text-sky-400">{b.meanPwat}</td>
                      <td className="px-4 py-2.5">{b.meanT100 ?? '—'}</td>
                      <td className="px-4 py-2.5">{b.meanU200 ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <ScatterRegressionPlot
              title="QBO 30 hPa u vs 100 hPa Cold-Point Temperature"
              xLabel="QBO 30 hPa u (m/s)"
              yLabel="T 100 hPa (°C)"
              pairs={enriched
                .filter((e) => e.qbo30 !== null && e.t100 !== null)
                .map((e) => ({ x: e.qbo30!, y: e.t100!, label: e.dateStr, id: e.profile.id }))}
              onSelect={onSelectProfile}
            />
            <ScatterRegressionPlot
              title="QBO 30 hPa u vs Sounding PWAT"
              xLabel="QBO 30 hPa u (m/s)"
              yLabel="PWAT (mm)"
              pairs={enriched
                .filter((e) => e.qbo30 !== null)
                .map((e) => ({ x: e.qbo30!, y: e.profile.indices.pwatMm, label: e.dateStr, id: e.profile.id }))}
              onSelect={onSelectProfile}
            />
          </div>
        </div>
      )}

      {/* 3. ENSO DEEP ANALYSIS */}
      {modeTab === 'enso' && (
        <div className="space-y-6">
          <ClimateSeriesChart
            title="Oceanic Niño Index (ONI · Niño 3.4 3-Month SST Anomaly)"
            subtitle="NOAA CPC ONI (°C), 2010–2026. Red ≥ +0.5°C (El Niño), Blue ≤ -0.5°C (La Niña)."
            points={(climateData?.oni ?? []).map((x) => ({
              label: `${x.year}-${String(x.month).padStart(2, '0')}`,
              value: x.anom,
            }))}
            posThreshold={0.5}
            negThreshold={-0.5}
            unit="°C"
          />

          <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1523] rounded-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800">
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                ENSO Phase Sounding Composites
              </h3>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs font-mono tabular-nums">
                <thead className="bg-slate-50 dark:bg-slate-900/70 text-slate-500 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-4 py-2.5 font-sans font-medium">ENSO Phase</th>
                    <th className="px-4 py-2.5 font-medium">Count</th>
                    <th className="px-4 py-2.5 font-medium">Mean CAPE (J/kg)</th>
                    <th className="px-4 py-2.5 font-medium">Mean PWAT (mm)</th>
                    <th className="px-4 py-2.5 font-medium">K-Index (°C)</th>
                    <th className="px-4 py-2.5 font-medium">700 hPa RH (%)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {ensoBuckets.map((b) => (
                    <tr key={b.label}>
                      <td className="px-4 py-2.5 font-sans font-medium">{b.label}</td>
                      <td className="px-4 py-2.5">{b.count}</td>
                      <td className="px-4 py-2.5 text-amber-600 dark:text-amber-400">{b.meanCape}</td>
                      <td className="px-4 py-2.5 text-sky-600 dark:text-sky-400">{b.meanPwat}</td>
                      <td className="px-4 py-2.5">{b.meanKIndex ?? '—'}</td>
                      <td className="px-4 py-2.5">{b.meanRh700 ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <ScatterRegressionPlot
              title="ENSO (ONI) vs Precipitable Water (PWAT)"
              xLabel="ONI Anomaly (°C)"
              yLabel="PWAT (mm)"
              pairs={enriched
                .filter((e) => e.oni !== null)
                .map((e) => ({ x: e.oni!, y: e.profile.indices.pwatMm, label: e.dateStr, id: e.profile.id }))}
              onSelect={onSelectProfile}
            />
            <ScatterRegressionPlot
              title="ENSO (ONI) vs CAPE"
              xLabel="ONI Anomaly (°C)"
              yLabel="CAPE (J/kg)"
              pairs={enriched
                .filter((e) => e.oni !== null)
                .map((e) => ({ x: e.oni!, y: e.profile.indices.cape, label: e.dateStr, id: e.profile.id }))}
              onSelect={onSelectProfile}
            />
          </div>
        </div>
      )}

      {/* 4. IOD DEEP ANALYSIS */}
      {modeTab === 'iod' && (
        <div className="space-y-6">
          <ClimateSeriesChart
            title="Indian Ocean Dipole (IOD · Dipole Mode Index, HadISST1.1)"
            subtitle="NOAA PSL Western minus Eastern Tropical Indian Ocean SST anomaly (°C), 2010–2026. Positive IOD drives strong East African Short Rains."
            points={(climateData?.dmi ?? []).map((x) => ({
              label: `${x.year}-${String(x.month).padStart(2, '0')}`,
              value: x.dmi,
            }))}
            posThreshold={0.4}
            negThreshold={-0.4}
            unit="°C"
          />

          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              IOD &amp; Joint ENSO × IOD Atmospheric Composites
            </h3>
            <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={iodOndOnly}
                onChange={(e) => setIodOndOnly(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300 text-blue-600"
              />
              <span>Focus on OND Short Rains Season Only</span>
            </label>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1523] rounded-lg overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 text-xs font-semibold uppercase tracking-wider text-slate-500">
                Single-Mode IOD Composites
              </div>
              <table className="w-full text-left text-xs font-mono tabular-nums">
                <thead className="bg-slate-50 dark:bg-slate-900/70 text-slate-500 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-3 py-2 font-sans font-medium">IOD Phase</th>
                    <th className="px-3 py-2 font-medium">n</th>
                    <th className="px-3 py-2 font-medium">CAPE</th>
                    <th className="px-3 py-2 font-medium">PWAT</th>
                    <th className="px-3 py-2 font-medium">700 RH</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {iodBuckets.map((b) => (
                    <tr key={b.label}>
                      <td className="px-3 py-2 font-sans">{b.label}</td>
                      <td className="px-3 py-2">{b.count}</td>
                      <td className="px-3 py-2 text-amber-600 dark:text-amber-400">{b.meanCape}</td>
                      <td className="px-3 py-2 text-sky-600 dark:text-sky-400">{b.meanPwat}mm</td>
                      <td className="px-3 py-2">{b.meanRh700 ?? '—'}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1523] rounded-lg overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 text-xs font-semibold uppercase tracking-wider text-slate-500">
                Joint ENSO × IOD Co-Occurrence Matrix
              </div>
              <table className="w-full text-left text-xs font-mono tabular-nums">
                <thead className="bg-slate-50 dark:bg-slate-900/70 text-slate-500 border-b border-slate-200 dark:border-slate-800">
                  <tr>
                    <th className="px-3 py-2 font-sans font-medium">Combined State</th>
                    <th className="px-3 py-2 font-medium">n</th>
                    <th className="px-3 py-2 font-medium">CAPE</th>
                    <th className="px-3 py-2 font-medium">PWAT</th>
                    <th className="px-3 py-2 font-medium">K-Idx</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {jointEnsoIod.map((b) => (
                    <tr key={b.label}>
                      <td className="px-3 py-2 font-sans">{b.label}</td>
                      <td className="px-3 py-2">{b.count}</td>
                      <td className="px-3 py-2 text-amber-600 dark:text-amber-400">{b.meanCape}</td>
                      <td className="px-3 py-2 text-sky-600 dark:text-sky-400">{b.meanPwat}mm</td>
                      <td className="px-3 py-2">{b.meanKIndex ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <ScatterRegressionPlot
              title={`IOD (DMI) vs PWAT (${iodOndOnly ? 'OND Only' : 'All Months'})`}
              xLabel="DMI (°C)"
              yLabel="PWAT (mm)"
              pairs={iodSubset
                .filter((e) => e.dmi !== null)
                .map((e) => ({ x: e.dmi!, y: e.profile.indices.pwatMm, label: e.dateStr, id: e.profile.id }))}
              onSelect={onSelectProfile}
            />
            <ScatterRegressionPlot
              title={`IOD (DMI) vs 700 hPa RH (${iodOndOnly ? 'OND Only' : 'All Months'})`}
              xLabel="DMI (°C)"
              yLabel="700 hPa RH (%)"
              pairs={iodSubset
                .filter((e) => e.dmi !== null && e.rh700 !== null)
                .map((e) => ({ x: e.dmi!, y: e.rh700!, label: e.dateStr, id: e.profile.id }))}
              onSelect={onSelectProfile}
            />
          </div>
        </div>
      )}

      {/* 5. MJO DEEP ANALYSIS */}
      {modeTab === 'mjo' && (
        <div className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Madden–Julian Oscillation (NOAA OMI Daily Phase Space &amp; 8-Phase Composites)
              </h3>
              <p className="text-xs text-slate-500">
                Phases 1–2 represent African / Western Indian Ocean convective initiation; Phases 3–4 Eastern Indian Ocean; Phases 5–8 Maritime Continent / Pacific.
              </p>
            </div>
            <label className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                checked={mjoActiveOnly}
                onChange={(e) => setMjoActiveOnly(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-300 text-blue-600"
              />
              <span>Active MJO Events Only (Amplitude ≥ 1.0)</span>
            </label>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* MJO Phase Wheel (PC1 vs PC2) */}
            <div className="lg:col-span-5 border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1523] rounded-lg p-4">
              <div className="text-xs font-semibold uppercase tracking-wider text-slate-500 mb-2">
                OMI Phase Space (PC1 vs PC2) · n={mjoItems.length}
              </div>
              <svg viewBox="0 0 320 320" className="w-full max-w-[300px] mx-auto block">
                <rect width={320} height={320} fill="transparent" />
                <line x1={20} y1={160} x2={300} y2={160} stroke="currentColor" className="text-slate-300 dark:text-slate-700" />
                <line x1={160} y1={20} x2={160} y2={300} stroke="currentColor" className="text-slate-300 dark:text-slate-700" />
                <line x1={61} y1={61} x2={259} y2={259} stroke="currentColor" className="text-slate-200 dark:text-slate-800" strokeDasharray="3 3" />
                <line x1={61} y1={259} x2={259} y2={61} stroke="currentColor" className="text-slate-200 dark:text-slate-800" strokeDasharray="3 3" />
                {/* Unit circle Amp = 1.0 (scale 40px per unit, max +-3.5) */}
                <circle cx={160} cy={160} r={40} fill="none" stroke="#64748B" strokeWidth={1.2} />
                <circle cx={160} cy={160} r={80} fill="none" stroke="currentColor" className="text-slate-200 dark:text-slate-800" strokeDasharray="2 3" />
                <circle cx={160} cy={160} r={120} fill="none" stroke="currentColor" className="text-slate-200 dark:text-slate-800" strokeDasharray="2 3" />

                {[1, 2, 3, 4, 5, 6, 7, 8].map((ph) => {
                  const angle = ((ph - 0.5) * 45 * Math.PI) / 180;
                  const lx = 160 + Math.cos(angle) * 136;
                  const ly = 160 - Math.sin(angle) * 136;
                  return (
                    <text
                      key={ph}
                      x={lx}
                      y={ly + 4}
                      textAnchor="middle"
                      fontSize={10}
                      fontFamily="IBM Plex Mono, monospace"
                      className="fill-slate-500"
                    >
                      P{ph}
                    </text>
                  );
                })}

                {mjoItems.map((item) => {
                  const cx = 160 + Math.max(-3.3, Math.min(3.3, item.mjoPc1!)) * 40;
                  const cy = 160 - Math.max(-3.3, Math.min(3.3, item.mjoPc2!)) * 40;
                  const highCape = item.profile.indices.cape >= 1000;
                  return (
                    <circle
                      key={item.profile.id}
                      cx={cx}
                      cy={cy}
                      r={3.2}
                      fill={highCape ? '#D97706' : '#0284C7'}
                      opacity={0.75}
                      className="cursor-pointer"
                      onClick={() => onSelectProfile(item.profile.id)}
                    >
                      <title>{`${item.dateStr} (Phase ${item.mjoPhase}, Amp ${item.mjoAmp?.toFixed(2)}): CAPE ${item.profile.indices.cape} J/kg, PWAT ${item.profile.indices.pwatMm} mm`}</title>
                    </circle>
                  );
                })}
              </svg>
              <div className="mt-2 flex items-center justify-center gap-4 text-[11px] font-mono text-slate-500">
                <span className="inline-flex items-center gap-1">
                  <span className="w-2 h-2 rounded-full bg-amber-600 inline-block" /> CAPE ≥ 1000
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="w-2 h-2 rounded-full bg-sky-600 inline-block" /> CAPE &lt; 1000
                </span>
              </div>
            </div>

            {/* 8-Phase Composite Table */}
            <div className="lg:col-span-7 border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1523] rounded-lg overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 text-xs font-semibold uppercase tracking-wider text-slate-500">
                MJO Phases 1–8 Thermodynamic Modulation
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs font-mono tabular-nums">
                  <thead className="bg-slate-50 dark:bg-slate-900/70 text-slate-500 border-b border-slate-200 dark:border-slate-800">
                    <tr>
                      <th className="px-3 py-2 font-sans font-medium">MJO Phase</th>
                      <th className="px-3 py-2 font-medium">Days</th>
                      <th className="px-3 py-2 font-medium">Mean CAPE</th>
                      <th className="px-3 py-2 font-medium">Mean PWAT</th>
                      <th className="px-3 py-2 font-medium">700 hPa RH</th>
                      <th className="px-3 py-2 font-medium">K-Index</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                    {mjoPhaseBuckets.map((b) => (
                      <tr key={b.label} className="hover:bg-slate-50/70 dark:hover:bg-slate-900/40">
                        <td className="px-3 py-2 font-sans font-medium">{b.label}</td>
                        <td className="px-3 py-2">{b.count}</td>
                        <td className="px-3 py-2 text-amber-600 dark:text-amber-400">{b.meanCape} J/kg</td>
                        <td className="px-3 py-2 text-sky-600 dark:text-sky-400">{b.meanPwat} mm</td>
                        <td className="px-3 py-2">{b.meanRh700 ?? '—'}%</td>
                        <td className="px-3 py-2">{b.meanKIndex ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
