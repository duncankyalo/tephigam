import React from 'react';
import { Download, RotateCcw } from 'lucide-react';
import type { QCOptions, SoundingProfile } from '../types/sounding';
import { DEFAULT_QC_OPTIONS } from '../lib/cleaning';
import { exportCleanedProfileCSV } from '../lib/parsers';

interface CleaningWorkspaceProps {
  profile: SoundingProfile | null;
  qcOptions: QCOptions;
  onUpdateQcOptions: (opts: QCOptions) => void;
}

export const CleaningWorkspace: React.FC<CleaningWorkspaceProps> = ({
  profile,
  qcOptions,
  onUpdateQcOptions,
}) => {
  const toggle = (key: keyof QCOptions) => {
    if (typeof qcOptions[key] !== 'boolean') return;
    onUpdateQcOptions({
      ...qcOptions,
      [key]: !qcOptions[key],
    });
  };

  const downloadCleaned = () => {
    if (!profile) return;
    const csv = exportCleanedProfileCSV(profile);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `cleaned_${profile.station}_${profile.timestampUtc.slice(0, 13)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (!profile) {
    return (
      <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1523] rounded-lg p-12 text-center text-sm text-slate-500">
        Select or fetch a sounding profile to inspect quality control and cleaning diagnostics.
      </div>
    );
  }

  const { qcSummary, auditLog, cleanedLevels } = profile;

  const rules: { key: keyof QCOptions; label: string; desc: string }[] = [
    {
      key: 'clipSupersaturation',
      label: 'Clip Supersaturation (Td > T)',
      desc: 'Caps sensor-wetting dewpoints to ambient temperature.',
    },
    {
      key: 'enforceMonotonicPressure',
      label: 'Monotonic Decreasing Pressure',
      desc: 'Removes descent artifacts and telemetry pressure reversals.',
    },
    {
      key: 'removeDuplicateLevels',
      label: 'Deduplicate Pressure Levels',
      desc: 'Drops repeated mandatory/significant pressure rows.',
    },
    {
      key: 'checkPhysicalBounds',
      label: 'WMO Physical Bounds Check',
      desc: 'Filters out-of-range P [5–1065 hPa], T [-95–55°C], wind.',
    },
    {
      key: 'interpolateMissingFields',
      label: 'Log-P & Hypsometric Gap Fill',
      desc: 'Computes missing geopotential heights and interpolates Td gaps.',
    },
    {
      key: 'flagSuperadiabatic',
      label: 'Flag Superadiabatic Spikes',
      desc: 'Flags lapse rates > 11.5°C/km above 300 m AGL.',
    },
    {
      key: 'checkHydrostatic',
      label: 'Hydrostatic Thickness Check',
      desc: 'Compares reported Δz against hypsometric thickness.',
    },
  ];

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      {/* Left QC Rule Pipeline Controls */}
      <div className="lg:col-span-4 border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1523] rounded-lg p-4 space-y-4">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Automated QC Pipeline
          </h2>
          <button
            type="button"
            onClick={() => onUpdateQcOptions(DEFAULT_QC_OPTIONS)}
            className="text-xs text-slate-500 hover:text-slate-900 dark:hover:text-slate-200 flex items-center gap-1"
          >
            <RotateCcw className="w-3 h-3" />
            <span>Defaults</span>
          </button>
        </div>

        <div className="space-y-3">
          {rules.map((r) => (
            <label
              key={r.key}
              className="flex items-start gap-3 cursor-pointer p-2 rounded hover:bg-slate-50 dark:hover:bg-slate-900/50 transition-colors"
            >
              <input
                type="checkbox"
                checked={Boolean(qcOptions[r.key])}
                onChange={() => toggle(r.key)}
                className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
              />
              <div>
                <div className="text-xs font-medium text-slate-900 dark:text-slate-100">
                  {r.label}
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400">
                  {r.desc}
                </div>
              </div>
            </label>
          ))}
        </div>

        <div className="pt-3 border-t border-slate-200 dark:border-slate-800">
          <div className="flex items-center justify-between text-xs mb-1.5">
            <span className="font-medium text-slate-700 dark:text-slate-300">
              Max Interpolation Gap
            </span>
            <span className="font-mono tabular-nums text-slate-500">
              {qcOptions.maxInterpolateGapHpa} hPa
            </span>
          </div>
          <input
            type="range"
            min={25}
            max={250}
            step={25}
            value={qcOptions.maxInterpolateGapHpa}
            onChange={(e) =>
              onUpdateQcOptions({
                ...qcOptions,
                maxInterpolateGapHpa: Number(e.target.value),
              })
            }
            className="w-full accent-blue-600"
          />
        </div>

        <button
          type="button"
          onClick={downloadCleaned}
          className="w-full py-2 px-4 rounded-md bg-blue-600 text-white text-xs font-medium hover:bg-blue-700 transition-colors flex items-center justify-center gap-2"
        >
          <Download className="w-3.5 h-3.5" />
          <span>Export Cleaned Sounding CSV</span>
        </button>
      </div>

      {/* Right Summary + Audit Trail + Cleaned Data Table */}
      <div className="lg:col-span-8 space-y-6">
        {/* QC Summary Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
          <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1523] rounded-lg p-3">
            <div className="text-[11px] uppercase tracking-wider text-slate-500">Raw Rows</div>
            <div className="text-xl font-mono font-semibold tabular-nums mt-0.5">
              {qcSummary.rawCount}
            </div>
          </div>
          <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1523] rounded-lg p-3">
            <div className="text-[11px] uppercase tracking-wider text-slate-500">Clean Levels</div>
            <div className="text-xl font-mono font-semibold tabular-nums mt-0.5 text-emerald-600 dark:text-emerald-400">
              {qcSummary.cleanCount}
            </div>
          </div>
          <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1523] rounded-lg p-3">
            <div className="text-[11px] uppercase tracking-wider text-slate-500">Dropped</div>
            <div className="text-xl font-mono font-semibold tabular-nums mt-0.5 text-rose-600 dark:text-rose-400">
              {qcSummary.droppedCount}
            </div>
          </div>
          <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1523] rounded-lg p-3">
            <div className="text-[11px] uppercase tracking-wider text-slate-500">Clipped / Fill</div>
            <div className="text-xl font-mono font-semibold tabular-nums mt-0.5 text-amber-600 dark:text-amber-400">
              {qcSummary.clippedCount + qcSummary.interpolatedCount}
            </div>
          </div>
          <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1523] rounded-lg p-3">
            <div className="text-[11px] uppercase tracking-wider text-slate-500">Pass Rate</div>
            <div className="text-xl font-mono font-semibold tabular-nums mt-0.5">
              {qcSummary.passRatePct.toFixed(1)}%
            </div>
          </div>
        </div>

        {/* QC Audit Trail */}
        <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1523] rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Cleaning &amp; Quality Control Audit Log
            </h3>
            <span className="text-xs font-mono text-slate-500">
              {auditLog.length} action{auditLog.length === 1 ? '' : 's'}
            </span>
          </div>
          {auditLog.length === 0 ? (
            <div className="px-4 py-6 text-xs text-slate-500">
              No anomalies detected — all levels passed WMO thermodynamic and hydrostatic checks.
            </div>
          ) : (
            <div className="overflow-x-auto max-h-60">
              <table className="w-full text-left text-xs font-mono tabular-nums">
                <thead className="bg-slate-50 dark:bg-slate-900/70 text-slate-500 border-b border-slate-200 dark:border-slate-800 sticky top-0">
                  <tr>
                    <th className="px-3 py-2 font-medium">Row</th>
                    <th className="px-3 py-2 font-medium">P (hPa)</th>
                    <th className="px-3 py-2 font-medium">Field</th>
                    <th className="px-3 py-2 font-medium">Original → Cleaned</th>
                    <th className="px-3 py-2 font-medium">Rule Applied</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                  {auditLog.map((entry) => (
                    <tr key={entry.id}>
                      <td className="px-3 py-2 text-slate-500">#{entry.rowIndex + 1}</td>
                      <td className="px-3 py-2 font-medium">{entry.pressure ?? '—'}</td>
                      <td className="px-3 py-2 text-slate-600 dark:text-slate-300">{entry.field}</td>
                      <td className="px-3 py-2">
                        <span className="text-rose-600 dark:text-rose-400">{entry.originalValue}</span>
                        <span className="mx-1.5 text-slate-400">→</span>
                        <span className="text-emerald-600 dark:text-emerald-400">{entry.cleanedValue}</span>
                      </td>
                      <td className="px-3 py-2 font-sans text-slate-600 dark:text-slate-300">
                        {entry.rule}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Cleaned Sounding Levels Table */}
        <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1523] rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Cleaned Sounding Profile Levels
            </h3>
            <span className="text-xs font-mono text-slate-500">
              {profile.timestampUtc.replace('T', ' ').slice(0, 16)} UTC
            </span>
          </div>
          <div className="overflow-x-auto max-h-96">
            <table className="w-full text-left text-xs font-mono tabular-nums">
              <thead className="bg-slate-50 dark:bg-slate-900/70 text-slate-500 border-b border-slate-200 dark:border-slate-800 sticky top-0">
                <tr>
                  <th className="px-3 py-2 font-medium">P (hPa)</th>
                  <th className="px-3 py-2 font-medium">Z (m)</th>
                  <th className="px-3 py-2 font-medium">T (°C)</th>
                  <th className="px-3 py-2 font-medium">Td (°C)</th>
                  <th className="px-3 py-2 font-medium">RH (%)</th>
                  <th className="px-3 py-2 font-medium">w (g/kg)</th>
                  <th className="px-3 py-2 font-medium">θ (K)</th>
                  <th className="px-3 py-2 font-medium">θe (K)</th>
                  <th className="px-3 py-2 font-medium">Wind</th>
                  <th className="px-3 py-2 font-medium">QC Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                {cleanedLevels.map((l) => (
                  <tr key={l.index} className="hover:bg-slate-50/70 dark:hover:bg-slate-900/40">
                    <td className="px-3 py-1.5 font-semibold">{l.pressure.toFixed(1)}</td>
                    <td className="px-3 py-1.5">{l.height}</td>
                    <td className="px-3 py-1.5 text-red-600 dark:text-red-400">{l.temperature.toFixed(1)}</td>
                    <td className="px-3 py-1.5 text-sky-600 dark:text-sky-400">
                      {l.dewpoint !== null ? l.dewpoint.toFixed(1) : '—'}
                    </td>
                    <td className="px-3 py-1.5">{l.rh !== null ? l.rh.toFixed(0) : '—'}</td>
                    <td className="px-3 py-1.5">{l.mixingRatio !== null ? l.mixingRatio.toFixed(2) : '—'}</td>
                    <td className="px-3 py-1.5">{l.theta.toFixed(1)}</td>
                    <td className="px-3 py-1.5">{l.thetaE !== null ? l.thetaE.toFixed(1) : '—'}</td>
                    <td className="px-3 py-1.5">
                      {l.direction !== null && l.speedKt !== null ? `${l.direction}°/${l.speedKt}kt` : '—'}
                    </td>
                    <td className="px-3 py-1.5 font-sans">
                      {l.qcStatus === 'VALID' ? (
                        <span className="text-emerald-600 dark:text-emerald-400">● Valid</span>
                      ) : (
                        <span className="text-amber-600 dark:text-amber-400" title={l.qcNote}>
                          ▲ {l.qcStatus.replace(/_/g, ' ')}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
};
