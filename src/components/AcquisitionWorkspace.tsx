import React, { useRef, useState } from 'react';
import {
  BookOpen,
  Check,
  Copy,
  Database,
  Download,
  FileUp,
  Pause,
  Play,
  Radio,
  Square,
} from 'lucide-react';
import type { ParcelType, QCOptions, RawSoundingRow, SoundingProfile } from '../types/sounding';
import { buildSoundingProfile } from '../lib/cleaning';
import {
  exportCombinedCleanedCSV,
  parseIGRAv2Text,
  parseIGRAv2ZipFile,
  parseSiphonCSV,
  parseWyomingTextTable,
} from '../lib/parsers';
import {
  generateJupyterNotebookJSON,
  generateStandalonePythonPipeline,
} from '../lib/notebookGenerator';
import { findStationMeta, STATIONS } from '../lib/stations';

interface AcquisitionWorkspaceProps {
  qcOptions: QCOptions;
  parcelType: ParcelType;
  onAddProfiles: (newProfiles: SoundingProfile[], activateFirst?: boolean) => void;
  onSwitchToTephigram: () => void;
}

export const AcquisitionWorkspace: React.FC<AcquisitionWorkspaceProps> = ({
  qcOptions,
  parcelType,
  onAddProfiles,
  onSwitchToTephigram,
}) => {
  const todayStr = new Date().toISOString().slice(0, 10);

  // Single sounding live fetch
  const [station, setStation] = useState('63741');
  const [singleDate, setSingleDate] = useState('2025-10-22');
  const [singleHour, setSingleHour] = useState<0 | 12>(0);
  const [singleLoading, setSingleLoading] = useState(false);
  const [singleStatus, setSingleStatus] = useState<string | null>(null);
  const [singleError, setSingleError] = useState<string | null>(null);

  // Batch 2010-2026 harvester
  const [batchStart, setBatchStart] = useState('2025-10-15');
  const [batchEnd, setBatchEnd] = useState('2025-10-22');
  const [batchHours, setBatchHours] = useState<number[]>([0, 12]);
  const [delayMs, setDelayMs] = useState(1000);
  const [batchState, setBatchState] = useState<'idle' | 'running' | 'paused'>('idle');
  const [batchProgress, setBatchProgress] = useState({
    done: 0,
    total: 0,
    saved: 0,
    wyomingHits: 0,
    iemHits: 0,
    missing: 0,
    currentLabel: '',
  });
  const [harvestedProfiles, setHarvestedProfiles] = useState<SoundingProfile[]>([]);
  const abortRef = useRef(false);
  const pauseRef = useRef(false);

  // NOAA IGRA v2 bulk fetch
  const [igraStartYear, setIgraStartYear] = useState(2010);
  const [igraEndYear, setIgraEndYear] = useState(2026);
  const [igraLoading, setIgraLoading] = useState(false);
  const [igraMessage, setIgraMessage] = useState<string | null>(null);

  // Upload / Paste
  const [pasteText, setPasteText] = useState('');
  const [uploadMessage, setUploadMessage] = useState<string | null>(null);
  const [copiedScript, setCopiedScript] = useState(false);

  const stationMeta = findStationMeta(station);

  const fetchSingleSounding = async () => {
    setSingleLoading(true);
    setSingleError(null);
    setSingleStatus(null);
    try {
      const resp = await fetch(
        `/api/sounding?station=${encodeURIComponent(station)}&date=${encodeURIComponent(singleDate)}&hour=${singleHour}&region=${encodeURIComponent(stationMeta.region)}`
      );
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        setSingleError(data.error || 'No sounding found.');
        return;
      }
      const profile = buildSoundingProfile({
        station: data.station,
        timestampUtc: data.timestampUtc,
        source: data.source,
        rawRows: data.rows as RawSoundingRow[],
        qcOptions,
        parcelType,
        latitude: data.latitude,
        longitude: data.longitude,
        elevationM: data.elevationM,
      });
      onAddProfiles([profile], true);
      setSingleStatus(
        `Loaded ${profile.cleanedLevels.length} cleaned levels from ${data.source} (${profile.timestampUtc.slice(0, 16)} UTC).`
      );
    } catch (err) {
      setSingleError(err instanceof Error ? err.message : 'Network error');
    } finally {
      setSingleLoading(false);
    }
  };

  const toggleBatchHour = (h: number) => {
    setBatchHours((prev) => {
      if (prev.includes(h)) {
        return prev.length > 1 ? prev.filter((x) => x !== h) : prev;
      }
      return [...prev, h].sort((a, b) => a - b);
    });
  };

  const startBatchHarvest = async () => {
    const start = new Date(`${batchStart}T00:00:00Z`);
    const now = new Date();
    const rawEnd = new Date(`${batchEnd}T00:00:00Z`);
    const end = rawEnd > now ? now : rawEnd;

    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start > end) {
      return;
    }

    const dates: { dateStr: string; hour: number }[] = [];
    const cur = new Date(start);
    while (cur <= end) {
      const ds = cur.toISOString().slice(0, 10);
      for (const h of batchHours) {
        const dt = new Date(`${ds}T${String(h).padStart(2, '0')}:00:00Z`);
        if (dt <= now) {
          dates.push({ dateStr: ds, hour: h });
        }
      }
      cur.setUTCDate(cur.getUTCDate() + 1);
    }

    abortRef.current = false;
    pauseRef.current = false;
    setBatchState('running');
    setHarvestedProfiles([]);
    setBatchProgress({
      done: 0,
      total: dates.length,
      saved: 0,
      wyomingHits: 0,
      iemHits: 0,
      missing: 0,
      currentLabel: '',
    });

    const collected: SoundingProfile[] = [];
    let wyo = 0;
    let iem = 0;
    let miss = 0;

    for (let i = 0; i < dates.length; i++) {
      if (abortRef.current) break;
      while (pauseRef.current && !abortRef.current) {
        await new Promise((r) => setTimeout(r, 250));
      }
      if (abortRef.current) break;

      const { dateStr, hour } = dates[i];
      setBatchProgress((p) => ({
        ...p,
        currentLabel: `${dateStr} ${String(hour).padStart(2, '0')}Z`,
      }));

      try {
        const resp = await fetch(
          `/api/sounding?station=${encodeURIComponent(station)}&date=${dateStr}&hour=${hour}&region=${encodeURIComponent(stationMeta.region)}`
        );
        const data = await resp.json();
        if (resp.ok && data.ok) {
          const prof = buildSoundingProfile({
            station: data.station,
            timestampUtc: data.timestampUtc,
            source: data.source,
            rawRows: data.rows,
            qcOptions,
            parcelType,
            latitude: data.latitude,
            longitude: data.longitude,
            elevationM: data.elevationM,
          });
          collected.push(prof);
          if (data.source === 'Wyoming') wyo++;
          else iem++;
          onAddProfiles([prof], collected.length === 1);
          setHarvestedProfiles([...collected]);
        } else {
          miss++;
        }
      } catch {
        miss++;
      }

      setBatchProgress({
        done: i + 1,
        total: dates.length,
        saved: collected.length,
        wyomingHits: wyo,
        iemHits: iem,
        missing: miss,
        currentLabel: `${dateStr} ${String(hour).padStart(2, '0')}Z`,
      });

      if (i < dates.length - 1 && !abortRef.current) {
        await new Promise((r) => setTimeout(r, delayMs));
      }
    }

    setBatchState('idle');
  };

  const fetchIgraBulk = async () => {
    setIgraLoading(true);
    setIgraMessage(null);
    try {
      const hoursParam = batchHours.join(',');
      const resp = await fetch(
        `/api/igra?igraId=${encodeURIComponent(stationMeta.igraId)}&startYear=${igraStartYear}&endYear=${igraEndYear}&hours=${encodeURIComponent(hoursParam)}`
      );
      const data = await resp.json();
      if (!resp.ok || !data.ok) {
        setIgraMessage(`Error: ${data.error || 'Unable to fetch NOAA IGRA v2 archive.'}`);
        return;
      }

      const built: SoundingProfile[] = (data.soundings || []).map(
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

      if (built.length > 0) {
        onAddProfiles(built, true);
      }
      setIgraMessage(
        `Imported & cleaned ${built.length} soundings (${igraStartYear}–${igraEndYear}) from NOAA IGRA v2 (${stationMeta.igraId})${data.truncated ? ' (capped at 4,500 soundings for browser responsiveness)' : ''}.`
      );
    } catch (err) {
      setIgraMessage(err instanceof Error ? err.message : 'NOAA IGRA fetch failed');
    } finally {
      setIgraLoading(false);
    }
  };

  const handleFilesUpload = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setUploadMessage(null);
    let totalImported = 0;

    try {
      const allNew: SoundingProfile[] = [];
      for (const file of Array.from(files)) {
        const lower = file.name.toLowerCase();
        if (lower.endsWith('.zip')) {
          const buf = await file.arrayBuffer();
          const profs = await parseIGRAv2ZipFile(buf, {
            stationFallback: station,
            startYear: 2010,
            endYear: 2026,
            hours: [0, 12],
            qcOptions,
            parcelType,
          });
          allNew.push(...profs);
        } else {
          const text = await file.text();
          if (text.trimStart().startsWith('#')) {
            const profs = parseIGRAv2Text(text, {
              stationFallback: station,
              startYear: 2010,
              endYear: 2026,
              hours: [0, 12],
              qcOptions,
              parcelType,
            });
            allNew.push(...profs);
          } else if (text.includes('----') && text.includes('PRES')) {
            const rows = parseWyomingTextTable(text);
            if (rows.length > 0) {
              allNew.push(
                buildSoundingProfile({
                  station,
                  timestampUtc: `${singleDate}T${String(singleHour).padStart(2, '0')}:00:00Z`,
                  source: 'Wyoming',
                  rawRows: rows,
                  qcOptions,
                  parcelType,
                })
              );
            }
          } else {
            const profs = parseSiphonCSV(text, station, qcOptions, parcelType);
            allNew.push(...profs);
          }
        }
      }

      if (allNew.length > 0) {
        onAddProfiles(allNew, true);
        totalImported = allNew.length;
      }
      setUploadMessage(`Parsed & cleaned ${totalImported} sounding profile(s) from ${files.length} file(s).`);
    } catch (err) {
      setUploadMessage(err instanceof Error ? err.message : 'Failed to parse uploaded file.');
    }
  };

  const handlePasteImport = () => {
    if (!pasteText.trim()) return;
    try {
      let profs: SoundingProfile[] = [];
      if (pasteText.includes('----') && pasteText.includes('PRES')) {
        const rows = parseWyomingTextTable(pasteText);
        if (rows.length > 0) {
          profs = [
            buildSoundingProfile({
              station,
              timestampUtc: `${singleDate}T${String(singleHour).padStart(2, '0')}:00:00Z`,
              source: 'Wyoming',
              rawRows: rows,
              qcOptions,
              parcelType,
            }),
          ];
        }
      } else {
        profs = parseSiphonCSV(pasteText, station, qcOptions, parcelType);
      }
      if (profs.length > 0) {
        onAddProfiles(profs, true);
        setUploadMessage(`Imported & cleaned ${profs.length} sounding(s) from pasted text.`);
        setPasteText('');
      } else {
        setUploadMessage('No valid sounding rows detected in pasted text.');
      }
    } catch (err) {
      setUploadMessage(err instanceof Error ? err.message : 'Parse error');
    }
  };

  const notebookConfig = {
    station,
    igraId: stationMeta.igraId,
    stationName: stationMeta.name,
    startYear: igraStartYear,
    endYear: igraEndYear,
    hours: batchHours,
    delaySeconds: delayMs / 1000,
  };

  const fullPythonCode = generateStandalonePythonPipeline(notebookConfig);

  const downloadFile = (content: string, filename: string, mime: string) => {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      {/* Station Banner */}
      <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1523] rounded-lg p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-4">
          <div>
            <label className="block text-[11px] uppercase tracking-wider text-slate-500 mb-1">
              WMO Station
            </label>
            <div className="flex items-center gap-2">
              <select
                value={STATIONS.some((s) => s.id === station) ? station : 'CUSTOM'}
                onChange={(e) => {
                  if (e.target.value !== 'CUSTOM') setStation(e.target.value);
                }}
                className="px-3 py-1.5 text-xs font-medium border border-slate-200 dark:border-slate-700 rounded-md bg-white dark:bg-slate-900"
              >
                {STATIONS.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.id} — {s.name} ({s.elevationM} m)
                  </option>
                ))}
                <option value="CUSTOM">Custom WMO ID…</option>
              </select>
              <input
                type="text"
                value={station}
                onChange={(e) => setStation(e.target.value.toUpperCase())}
                placeholder="63741"
                className="w-24 px-2.5 py-1.5 text-xs font-mono border border-slate-200 dark:border-slate-700 rounded-md bg-white dark:bg-slate-900"
              />
            </div>
          </div>
          <div className="text-xs text-slate-500 dark:text-slate-400 font-mono">
            IGRA v2 ID: <span className="text-slate-900 dark:text-slate-200">{stationMeta.igraId}</span> ·{' '}
            {stationMeta.latitude.toFixed(2)}°, {stationMeta.longitude.toFixed(2)}°
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* 1. Live Single Sounding Fetch (Wyoming -> IEM Fallback) */}
        <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1523] rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Radio className="w-4 h-4 text-blue-600" />
              <span>01. Live Sounding Fetch (2010–2026)</span>
            </h2>
            <span className="text-xs text-slate-500">Wyoming → IEM Fallback</span>
          </div>
          <p className="text-xs text-slate-600 dark:text-slate-400">
            Queries University of Wyoming Upper Air directly and falls back to Iowa State Mesonet if unavailable, then runs automated QC.
          </p>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Date (2010–2026)
              </label>
              <input
                type="date"
                min="2010-01-01"
                max={todayStr}
                value={singleDate}
                onChange={(e) => setSingleDate(e.target.value)}
                className="w-full px-3 py-1.5 text-xs font-mono border border-slate-200 dark:border-slate-700 rounded-md bg-white dark:bg-slate-900"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Sounding Hour (UTC)
              </label>
              <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-900 rounded-md">
                {([0, 12] as const).map((h) => (
                  <button
                    key={h}
                    type="button"
                    onClick={() => setSingleHour(h)}
                    className={`flex-1 py-1 text-xs font-mono rounded transition-colors ${
                      singleHour === h
                        ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100 shadow-sm'
                        : 'text-slate-500'
                    }`}
                  >
                    {String(h).padStart(2, '0')}Z
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <button
              type="button"
              disabled={singleLoading}
              onClick={fetchSingleSounding}
              className="px-4 py-2 rounded-md bg-blue-600 text-white text-xs font-medium hover:bg-blue-700 transition-colors disabled:opacity-50"
            >
              {singleLoading ? 'Fetching & Cleaning…' : 'Fetch & Analyze Sounding'}
            </button>
            {singleStatus && (
              <button
                type="button"
                onClick={onSwitchToTephigram}
                className="text-xs font-medium text-blue-600 hover:underline"
              >
                View Tephigram →
              </button>
            )}
          </div>

          {singleStatus && (
            <div className="text-xs text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 rounded px-3 py-2">
              ● {singleStatus}
            </div>
          )}
          {singleError && (
            <div className="text-xs text-rose-700 dark:text-rose-400 bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900 rounded px-3 py-2">
              ✖ {singleError}
            </div>
          )}
        </div>

        {/* 2. Fast NOAA IGRA v2 Bulk Archive (2010-2026 in ~5s) */}
        <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1523] rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <Database className="w-4 h-4 text-blue-600" />
              <span>02. NOAA IGRA v2 Bulk Import (2010–2026)</span>
            </h2>
            <span className="text-xs text-slate-500">Single Archive Fetch</span>
          </div>
          <p className="text-xs text-slate-600 dark:text-slate-400">
            Downloads <code className="font-mono text-slate-800 dark:text-slate-200">{stationMeta.igraId}-data.txt.zip</code> directly from NOAA NCEI, unpacks all WMO launches in seconds, and cleans every profile automatically.
          </p>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                Start Year
              </label>
              <input
                type="number"
                min={2010}
                max={2026}
                value={igraStartYear}
                onChange={(e) => setIgraStartYear(Math.max(2010, Math.min(2026, Number(e.target.value))))}
                className="w-full px-3 py-1.5 text-xs font-mono border border-slate-200 dark:border-slate-700 rounded-md bg-white dark:bg-slate-900"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300 mb-1">
                End Year
              </label>
              <input
                type="number"
                min={2010}
                max={2026}
                value={igraEndYear}
                onChange={(e) => setIgraEndYear(Math.max(2010, Math.min(2026, Number(e.target.value))))}
                className="w-full px-3 py-1.5 text-xs font-mono border border-slate-200 dark:border-slate-700 rounded-md bg-white dark:bg-slate-900"
              />
            </div>
          </div>

          <button
            type="button"
            disabled={igraLoading}
            onClick={fetchIgraBulk}
            className="px-4 py-2 rounded-md bg-slate-900 dark:bg-blue-600 text-white text-xs font-medium hover:bg-slate-800 dark:hover:bg-blue-700 transition-colors disabled:opacity-50"
          >
            {igraLoading
              ? `Downloading & Cleaning ${stationMeta.igraId}…`
              : `Fetch IGRA v2 (${igraStartYear}–${igraEndYear})`}
          </button>

          {igraMessage && (
            <div className="text-xs text-slate-700 dark:text-slate-300 bg-slate-50 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-800 rounded px-3 py-2">
              {igraMessage}
            </div>
          )}
        </div>

        {/* 3. Polite Multi-Day / Multi-Year Siphon-Style Batch Harvester */}
        <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1523] rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              03. Polite Date-Range Harvester (Wyoming + IEM)
            </h2>
            <span className="text-xs font-mono text-slate-500">Rate-limited</span>
          </div>
          <p className="text-xs text-slate-600 dark:text-slate-400">
            Replicates your Siphon loop directly in the browser with automatic UTC date clamping, Wyoming → IEM fallback, and polite request pacing.
          </p>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium mb-1">Start Date</label>
              <input
                type="date"
                min="2010-01-01"
                max={todayStr}
                value={batchStart}
                onChange={(e) => setBatchStart(e.target.value)}
                className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-200 dark:border-slate-700 rounded-md bg-white dark:bg-slate-900"
              />
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">End Date</label>
              <input
                type="date"
                min="2010-01-01"
                max={todayStr}
                value={batchEnd}
                onChange={(e) => setBatchEnd(e.target.value)}
                className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-200 dark:border-slate-700 rounded-md bg-white dark:bg-slate-900"
              />
            </div>
            <div>
              <label className="block text-xs font-medium mb-1">Hours &amp; Delay</label>
              <div className="flex items-center gap-1.5">
                {[0, 12].map((h) => (
                  <button
                    key={h}
                    type="button"
                    onClick={() => toggleBatchHour(h)}
                    className={`px-2 py-1.5 text-xs font-mono rounded border ${
                      batchHours.includes(h)
                        ? 'bg-blue-600 border-blue-600 text-white'
                        : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400'
                    }`}
                  >
                    {String(h).padStart(2, '0')}Z
                  </button>
                ))}
                <select
                  value={delayMs}
                  onChange={(e) => setDelayMs(Number(e.target.value))}
                  className="px-2 py-1.5 text-xs font-mono border border-slate-200 dark:border-slate-700 rounded bg-white dark:bg-slate-900"
                >
                  <option value={500}>0.5s</option>
                  <option value={1000}>1.0s</option>
                  <option value={2000}>2.0s</option>
                </select>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {batchState === 'idle' ? (
              <button
                type="button"
                onClick={startBatchHarvest}
                className="px-4 py-2 rounded-md bg-blue-600 text-white text-xs font-medium hover:bg-blue-700 flex items-center gap-1.5"
              >
                <Play className="w-3.5 h-3.5" />
                <span>Start Batch Fetch</span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => {
                    pauseRef.current = !pauseRef.current;
                    setBatchState(pauseRef.current ? 'paused' : 'running');
                  }}
                  className="px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 text-xs font-medium flex items-center gap-1.5"
                >
                  <Pause className="w-3.5 h-3.5" />
                  <span>{batchState === 'paused' ? 'Resume' : 'Pause'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    abortRef.current = true;
                  }}
                  className="px-3 py-2 rounded-md bg-rose-600 text-white text-xs font-medium flex items-center gap-1.5"
                >
                  <Square className="w-3.5 h-3.5" />
                  <span>Stop</span>
                </button>
              </>
            )}

            {harvestedProfiles.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  const csv = exportCombinedCleanedCSV(harvestedProfiles);
                  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement('a');
                  a.href = url;
                  a.download = `sounding_${station}_${batchStart}_to_${batchEnd}_cleaned.csv`;
                  a.click();
                  URL.revokeObjectURL(url);
                }}
                className="px-3 py-2 rounded-md border border-slate-200 dark:border-slate-700 text-xs font-medium flex items-center gap-1.5"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Download Harvested CSV ({harvestedProfiles.length})</span>
              </button>
            )}
          </div>

          {batchProgress.total > 0 && (
            <div className="space-y-1.5">
              <div className="w-full h-2 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
                <div
                  className="h-full bg-blue-600 transition-all"
                  style={{ width: `${(batchProgress.done / batchProgress.total) * 100}%` }}
                />
              </div>
              <div className="flex flex-wrap items-center justify-between text-[11px] font-mono tabular-nums text-slate-500">
                <span>
                  {batchProgress.done}/{batchProgress.total} ({batchProgress.currentLabel || 'Done'})
                </span>
                <span>
                  Saved: {batchProgress.saved} (Wyo {batchProgress.wyomingHits} / IEM {batchProgress.iemHits} / Miss {batchProgress.missing})
                </span>
              </div>
            </div>
          )}
        </div>

        {/* 4. Upload Siphon CSVs / IGRA ZIP / Paste Text */}
        <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1523] rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-2">
              <FileUp className="w-4 h-4 text-blue-600" />
              <span>04. Import Siphon CSVs / IGRA Files</span>
            </h2>
            <span className="text-xs text-slate-500">.csv · .txt · .zip</span>
          </div>
          <p className="text-xs text-slate-600 dark:text-slate-400">
            Drop one or multiple <code className="font-mono">sounding_63741_*.csv</code> files from your Python Siphon script, NOAA IGRA v2 archives, or raw Wyoming tables.
          </p>

          <label className="block border border-dashed border-slate-300 dark:border-slate-700 rounded-lg p-4 text-center cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-900/50 transition-colors">
            <input
              type="file"
              multiple
              accept=".csv,.txt,.zip"
              onChange={(e) => handleFilesUpload(e.target.files)}
              className="hidden"
            />
            <div className="text-xs font-medium text-slate-700 dark:text-slate-200">
              Click to select Siphon CSV(s) or IGRA .zip / .txt
            </div>
            <div className="text-[11px] text-slate-500 mt-1">
              Multi-year CSVs are automatically grouped by sounding_time and cleaned
            </div>
          </label>

          <div className="space-y-2">
            <textarea
              rows={3}
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              placeholder="Or paste Siphon CSV rows or Wyoming TEXT:LIST output here…"
              className="w-full p-2.5 text-xs font-mono border border-slate-200 dark:border-slate-700 rounded-md bg-slate-50 dark:bg-slate-900"
            />
            <button
              type="button"
              onClick={handlePasteImport}
              disabled={!pasteText.trim()}
              className="px-3 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-40"
            >
              Parse &amp; Clean Pasted Data
            </button>
          </div>

          {uploadMessage && (
            <div className="text-xs text-emerald-700 dark:text-emerald-400 bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 rounded px-3 py-2">
              {uploadMessage}
            </div>
          )}
        </div>
      </div>

      {/* Jupyter Notebook (.ipynb) & Full Python Pipeline Download */}
      <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1523] rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Download Reproducible Notebook &amp; Python Pipeline ({station} · {igraStartYear}–{igraEndYear})
            </h3>
            <p className="text-xs text-slate-500">
              Includes Siphon + IGRA v2 acquisition, automated QC cleaning, MetPy tephigram indices, Monsoon regimes, QBO, ENSO, IOD, and MJO correlation cells.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() =>
                downloadFile(
                  generateJupyterNotebookJSON(notebookConfig),
                  `sounding_${station}_tephigram_teleconnections_${igraStartYear}_${igraEndYear}.ipynb`,
                  'application/x-ipynb+json'
                )
              }
              className="px-3 py-1.5 rounded-md bg-blue-600 text-white text-xs font-medium flex items-center gap-1.5 hover:bg-blue-700 whitespace-nowrap shrink-0"
            >
              <BookOpen className="w-3.5 h-3.5" />
              <span>Download .ipynb Notebook</span>
            </button>
            <button
              type="button"
              onClick={() =>
                downloadFile(
                  fullPythonCode,
                  `sounding_${station}_pipeline_${igraStartYear}_${igraEndYear}.py`,
                  'text/x-python'
                )
              }
              className="px-3 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-xs font-medium flex items-center gap-1.5 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Download .py</span>
            </button>
            <button
              type="button"
              onClick={() => {
                navigator.clipboard.writeText(fullPythonCode);
                setCopiedScript(true);
                setTimeout(() => setCopiedScript(false), 2000);
              }}
              className="px-3 py-1.5 rounded-md border border-slate-200 dark:border-slate-700 text-xs font-medium flex items-center gap-1.5 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
            >
              {copiedScript ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedScript ? 'Copied' : 'Copy Code'}</span>
            </button>
          </div>
        </div>
        <pre className="p-4 text-xs font-mono overflow-x-auto bg-slate-950 text-slate-200 max-h-80">
          {fullPythonCode}
        </pre>
      </div>
    </div>
  );
};
