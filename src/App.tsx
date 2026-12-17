import { useEffect, useMemo, useState } from 'react';
import { Moon, Sun, Trash2 } from 'lucide-react';
import type {
  CompositeProfile,
  ParcelType,
  QCOptions,
  SoundingProfile,
} from './types/sounding';
import {
  buildCompositeProfile,
  DEFAULT_QC_OPTIONS,
  recomputeProfileWithOptions,
} from './lib/cleaning';
import { loadReferenceSoundings } from './lib/referenceSoundings';
import { TephigramChart } from './components/TephigramChart';
import { HodographChart } from './components/HodographChart';
import { CleaningWorkspace } from './components/CleaningWorkspace';
import { AcquisitionWorkspace } from './components/AcquisitionWorkspace';
import { ClimatologyCharts } from './components/ClimatologyCharts';
import { TeleconnectionsWorkspace } from './components/TeleconnectionsWorkspace';

type WorkspaceTab = 'tephigram' | 'cleaning' | 'acquisition' | 'profiles' | 'teleconnections';

export default function App() {
  const [isDark, setIsDark] = useState(false);
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('tephigram');
  const [qcOptions, setQcOptions] = useState<QCOptions>(DEFAULT_QC_OPTIONS);
  const [parcelType, setParcelType] = useState<ParcelType>('SB');

  const [profiles, setProfiles] = useState<SoundingProfile[]>(() =>
    loadReferenceSoundings(DEFAULT_QC_OPTIONS, 'SB')
  );
  const [activeProfileId, setActiveProfileId] = useState<string>(() => {
    const initial = loadReferenceSoundings(DEFAULT_QC_OPTIONS, 'SB');
    return initial[0]?.id ?? '';
  });

  // Tephigram display layer toggles
  const [showDryAdiabats, setShowDryAdiabats] = useState(true);
  const [showMoistAdiabats, setShowMoistAdiabats] = useState(true);
  const [showMixingRatio, setShowMixingRatio] = useState(true);
  const [showParcel, setShowParcel] = useState(true);
  const [showRawComparison, setShowRawComparison] = useState(true);
  const [showWindBarbs, setShowWindBarbs] = useState(true);
  const [showCompositeEnvelope, setShowCompositeEnvelope] = useState(false);
  const [activeComposite, setActiveComposite] = useState<CompositeProfile | null>(null);

  // Sync dark mode class on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (isDark) root.classList.add('dark');
    else root.classList.remove('dark');
  }, [isDark]);

  // Recompute profiles whenever QC options or Parcel mode changes
  const handleUpdateQcOptions = (nextOpts: QCOptions) => {
    setQcOptions(nextOpts);
    setProfiles((prev) => prev.map((p) => recomputeProfileWithOptions(p, nextOpts, parcelType)));
  };

  const handleChangeParcelType = (nextParcel: ParcelType) => {
    setParcelType(nextParcel);
    setProfiles((prev) => prev.map((p) => recomputeProfileWithOptions(p, qcOptions, nextParcel)));
  };

  const handleAddProfiles = (newProfiles: SoundingProfile[], activateFirst = true) => {
    if (newProfiles.length === 0) return;
    setProfiles((prev) => {
      const byKey = new Map<string, SoundingProfile>();
      for (const p of prev) byKey.set(`${p.station}_${p.timestampUtc}`, p);
      for (const np of newProfiles) byKey.set(`${np.station}_${np.timestampUtc}`, np);
      return Array.from(byKey.values()).sort((a, b) =>
        b.timestampUtc.localeCompare(a.timestampUtc)
      );
    });
    if (activateFirst) {
      setActiveProfileId(newProfiles[0].id);
    }
  };

  const handleRemoveProfile = (id: string) => {
    setProfiles((prev) => {
      const next = prev.filter((p) => p.id !== id);
      if (activeProfileId === id) {
        setActiveProfileId(next[0]?.id ?? '');
      }
      return next;
    });
  };

  const activeProfile = useMemo(
    () => profiles.find((p) => p.id === activeProfileId) ?? profiles[0] ?? null,
    [profiles, activeProfileId]
  );

  // Default seasonal/archive composite if user toggles composite on directly
  const effectiveComposite = useMemo(() => {
    if (activeComposite) return activeComposite;
    if (!showCompositeEnvelope || profiles.length === 0) return null;
    return buildCompositeProfile(profiles, 'Archive Composite');
  }, [activeComposite, showCompositeEnvelope, profiles]);

  const idx = activeProfile?.indices;

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900 dark:bg-[#0B0E17] dark:text-slate-100">
      {/* Strict 3-Zone Top Navigation Bar */}
      <header className="border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1523] px-6 py-3.5">
        <div className="max-w-[1440px] mx-auto flex items-center justify-between gap-8">
          <a
            href="#top"
            onClick={(e) => {
              e.preventDefault();
              setActiveTab('tephigram');
            }}
            className="text-lg font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap shrink-0"
          >
            AeroSound
          </a>

          <nav className="flex items-center gap-6 overflow-x-auto">
            {(
              [
                { id: 'tephigram', label: 'Tephigram' },
                { id: 'cleaning', label: 'QC & Cleaning' },
                { id: 'acquisition', label: '2010–2026 Data' },
                { id: 'profiles', label: 'Profiles & Trends' },
                { id: 'teleconnections', label: 'Monsoon & Modes' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`text-sm font-medium pb-1 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                  activeTab === tab.id
                    ? 'border-blue-600 text-slate-900 dark:text-slate-100'
                    : 'border-transparent text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </nav>

          <div className="shrink-0">
            <button
              type="button"
              onClick={() => setActiveTab('acquisition')}
              className="px-4 py-2 text-xs font-medium text-white bg-blue-600 rounded-md hover:bg-blue-700 transition-colors whitespace-nowrap shrink-0"
            >
              Fetch Soundings
            </button>
          </div>
        </div>
      </header>

      {/* Workspace Telemetry & Calibration Ribbon */}
      <div className="border-b border-slate-200 dark:border-slate-800 bg-slate-100/70 dark:bg-slate-900/60 px-6 py-2">
        <div className="max-w-[1440px] mx-auto flex flex-wrap items-center justify-between gap-4 text-xs">
          <div className="flex flex-wrap items-center gap-2 font-mono tabular-nums text-slate-600 dark:text-slate-300">
            <span className="font-semibold text-slate-900 dark:text-slate-100">
              {activeProfile ? `${activeProfile.station} ${activeProfile.stationName}` : 'No Station'}
            </span>
            <span aria-hidden="true">·</span>
            <span>{activeProfile ? `${activeProfile.elevationM} m MSL` : '—'}</span>
            <span aria-hidden="true">·</span>
            <span>
              {activeProfile
                ? `${activeProfile.timestampUtc.replace('T', ' ').slice(0, 16)} UTC`
                : '—'}
            </span>
            <span aria-hidden="true">·</span>
            <span>{profiles.length} sounding{profiles.length === 1 ? '' : 's'} loaded</span>
            {activeProfile && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-emerald-700 dark:text-emerald-400">
                  ● QC Pass {activeProfile.qcSummary.passRatePct.toFixed(1)}%
                </span>
              </>
            )}
          </div>

          <div className="flex items-center gap-4">
            <div className="flex items-center gap-1 p-0.5 bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded">
              {(['SB', 'ML100', 'MU'] as ParcelType[]).map((pt) => (
                <button
                  key={pt}
                  type="button"
                  onClick={() => handleChangeParcelType(pt)}
                  className={`px-2 py-0.5 text-[11px] font-mono rounded transition-colors whitespace-nowrap shrink-0 ${
                    parcelType === pt
                      ? 'bg-blue-600 text-white'
                      : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                  }`}
                  title={
                    pt === 'SB'
                      ? 'Surface-Based Parcel'
                      : pt === 'ML100'
                        ? '100 hPa Mixed-Layer Parcel'
                        : 'Most-Unstable Parcel'
                  }
                >
                  {pt}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => setIsDark((d) => !d)}
              className="p-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white transition-colors"
              aria-label="Toggle color theme"
            >
              {isDark ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            </button>
          </div>
        </div>
      </div>

      {/* Main Content Stage */}
      <main className="flex-1 w-full max-w-[1440px] mx-auto px-6 py-6">
        {activeTab === 'tephigram' && (
          <div className="space-y-6">
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              {/* Left Control & Parameter Column */}
              <aside className="lg:col-span-3 space-y-5">
                {/* Loaded Sounding Profiles Selector */}
                <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1523] rounded-lg p-4 space-y-3">
                  <div className="flex items-center justify-between">
                    <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      Sounding Profiles
                    </h2>
                    <span className="text-xs font-mono tabular-nums text-slate-400">
                      {profiles.length}
                    </span>
                  </div>

                  <div className="space-y-1 max-h-60 overflow-y-auto pr-1">
                    {profiles.map((p) => {
                      const active = p.id === activeProfile?.id;
                      return (
                        <div
                          key={p.id}
                          className={`group flex items-center justify-between gap-2 px-2.5 py-2 rounded text-xs cursor-pointer transition-colors ${
                            active
                              ? 'bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300 font-medium'
                              : 'hover:bg-slate-50 dark:hover:bg-slate-900/60 text-slate-700 dark:text-slate-300'
                          }`}
                          onClick={() => setActiveProfileId(p.id)}
                        >
                          <div className="min-w-0">
                            <div className="font-mono tabular-nums truncate">
                              {p.timestampUtc.slice(0, 10)} {String(p.hour).padStart(2, '0')}Z
                            </div>
                            <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                              {p.station} · {p.source} · CAPE {p.indices.cape}
                            </div>
                          </div>
                          {profiles.length > 1 && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                handleRemoveProfile(p.id);
                              }}
                              className="opacity-0 group-hover:opacity-100 p-1 text-slate-400 hover:text-rose-600 transition-opacity"
                              title="Remove sounding"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* Diagram Layer Controls */}
                <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1523] rounded-lg p-4 space-y-2.5">
                  <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2">
                    Tephigram Layers
                  </h2>
                  {[
                    { label: 'Dry Adiabats (θ)', val: showDryAdiabats, set: setShowDryAdiabats },
                    { label: 'Saturated Adiabats (θw)', val: showMoistAdiabats, set: setShowMoistAdiabats },
                    { label: 'Mixing Ratio (ws)', val: showMixingRatio, set: setShowMixingRatio },
                    { label: 'Parcel & CAPE/CIN', val: showParcel, set: setShowParcel },
                    { label: 'Wind Barb Staff', val: showWindBarbs, set: setShowWindBarbs },
                    { label: 'Compare Raw Pre-QC', val: showRawComparison, set: setShowRawComparison },
                    { label: 'Composite P10–P90 Band', val: showCompositeEnvelope, set: setShowCompositeEnvelope },
                  ].map((item) => (
                    <label
                      key={item.label}
                      className="flex items-center justify-between text-xs text-slate-700 dark:text-slate-300 cursor-pointer py-0.5"
                    >
                      <span>{item.label}</span>
                      <input
                        type="checkbox"
                        checked={item.val}
                        onChange={(e) => item.set(e.target.checked)}
                        className="h-3.5 w-3.5 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                      />
                    </label>
                  ))}
                </div>

                {/* Wind Hodograph */}
                <HodographChart profile={activeProfile} isDark={isDark} />
              </aside>

              {/* Main Tephigram Viewport */}
              <section className="lg:col-span-9 space-y-4">
                <TephigramChart
                  profile={activeProfile}
                  composite={effectiveComposite}
                  showDryAdiabats={showDryAdiabats}
                  showMoistAdiabats={showMoistAdiabats}
                  showMixingRatio={showMixingRatio}
                  showParcel={showParcel}
                  showRawComparison={showRawComparison}
                  showWindBarbs={showWindBarbs}
                  showCompositeEnvelope={showCompositeEnvelope || Boolean(activeComposite)}
                  isDark={isDark}
                />

                {/* Bottom Thermodynamic Indices Telemetry Strip */}
                {idx && (
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
                    <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1523] rounded-lg p-3.5">
                      <div className="text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                        CAPE / CIN ({idx.parcelType})
                      </div>
                      <div className="mt-1 text-xl font-mono font-semibold tabular-nums text-amber-600 dark:text-amber-400">
                        {idx.cape}
                        <span className="text-xs font-normal text-slate-400 ml-1">J/kg</span>
                      </div>
                      <div className="text-[11px] font-mono tabular-nums text-slate-500 mt-0.5">
                        CIN: {idx.cin} J/kg
                      </div>
                    </div>

                    <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1523] rounded-lg p-3.5">
                      <div className="text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                        LCL / LFC
                      </div>
                      <div className="mt-1 text-xl font-mono font-semibold tabular-nums">
                        {idx.lclP ?? '—'}
                        <span className="text-xs font-normal text-slate-400 ml-1">hPa</span>
                      </div>
                      <div className="text-[11px] font-mono tabular-nums text-slate-500 mt-0.5">
                        LFC: {idx.lfcP ? `${idx.lfcP} hPa` : 'None'}
                      </div>
                    </div>

                    <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1523] rounded-lg p-3.5">
                      <div className="text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                        Precipitable Water
                      </div>
                      <div className="mt-1 text-xl font-mono font-semibold tabular-nums text-sky-600 dark:text-sky-400">
                        {idx.pwatMm}
                        <span className="text-xs font-normal text-slate-400 ml-1">mm</span>
                      </div>
                      <div className="text-[11px] font-mono tabular-nums text-slate-500 mt-0.5">
                        Sfc Td: {idx.surfaceDewpoint ?? '—'}°C
                      </div>
                    </div>

                    <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1523] rounded-lg p-3.5">
                      <div className="text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                        Lifted / K-Index
                      </div>
                      <div className="mt-1 text-xl font-mono font-semibold tabular-nums">
                        {idx.liftedIndex !== null ? idx.liftedIndex.toFixed(1) : '—'}
                        <span className="text-xs font-normal text-slate-400 ml-1">°C</span>
                      </div>
                      <div className="text-[11px] font-mono tabular-nums text-slate-500 mt-0.5">
                        K: {idx.kIndex ?? '—'} · TT: {idx.totalTotals ?? '—'}
                      </div>
                    </div>

                    <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1523] rounded-lg p-3.5">
                      <div className="text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                        0°C Freezing Level
                      </div>
                      <div className="mt-1 text-xl font-mono font-semibold tabular-nums">
                        {idx.freezingLevelM ?? '—'}
                        <span className="text-xs font-normal text-slate-400 ml-1">m</span>
                      </div>
                      <div className="text-[11px] font-mono tabular-nums text-slate-500 mt-0.5">
                        {idx.freezingLevelP ? `${idx.freezingLevelP} hPa` : '—'}
                      </div>
                    </div>

                    <div className="border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1523] rounded-lg p-3.5">
                      <div className="text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
                        Tropopause
                      </div>
                      <div className="mt-1 text-xl font-mono font-semibold tabular-nums">
                        {idx.tropopauseP ?? '—'}
                        <span className="text-xs font-normal text-slate-400 ml-1">hPa</span>
                      </div>
                      <div className="text-[11px] font-mono tabular-nums text-slate-500 mt-0.5">
                        {idx.tropopauseT !== null ? `${idx.tropopauseT}°C` : '—'} ·{' '}
                        {idx.tropopauseZ ? `${idx.tropopauseZ} m` : '—'}
                      </div>
                    </div>
                  </div>
                )}
              </section>
            </div>
          </div>
        )}

        {activeTab === 'cleaning' && (
          <CleaningWorkspace
            profile={activeProfile}
            qcOptions={qcOptions}
            onUpdateQcOptions={handleUpdateQcOptions}
          />
        )}

        {activeTab === 'acquisition' && (
          <AcquisitionWorkspace
            qcOptions={qcOptions}
            parcelType={parcelType}
            onAddProfiles={handleAddProfiles}
            onSwitchToTephigram={() => setActiveTab('tephigram')}
          />
        )}

        {activeTab === 'profiles' && (
          <ClimatologyCharts
            profiles={profiles}
            activeProfileId={activeProfile?.id ?? null}
            onSelectProfile={(id) => {
              setActiveProfileId(id);
              setActiveTab('tephigram');
            }}
            activeComposite={activeComposite}
            onApplyComposite={(comp) => {
              setActiveComposite(comp);
              if (comp) {
                setShowCompositeEnvelope(true);
                setActiveTab('tephigram');
              } else {
                setShowCompositeEnvelope(false);
              }
            }}
          />
        )}

        {activeTab === 'teleconnections' && (
          <TeleconnectionsWorkspace
            profiles={profiles}
            qcOptions={qcOptions}
            parcelType={parcelType}
            onAddProfiles={handleAddProfiles}
            onSelectProfile={(id) => {
              setActiveProfileId(id);
              setActiveTab('tephigram');
            }}
          />
        )}
      </main>
    </div>
  );
}
