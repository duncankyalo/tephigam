import React, { useMemo, useRef, useState } from 'react';
import { Download, RotateCcw, ZoomIn, ZoomOut } from 'lucide-react';
import type {
  CompositeProfile,
  SoundingProfile,
} from '../types/sounding';
import {
  cToK,
  dewpointFromMixingRatio,
  KAPPA,
  potentialTemperatureK,
  saturationMixingRatioGkg,
  tempCFromTheta,
  traceMoistAdiabatCurve,
} from '../lib/thermodynamics';

interface TephigramChartProps {
  profile: SoundingProfile | null;
  composite?: CompositeProfile | null;
  showDryAdiabats: boolean;
  showMoistAdiabats: boolean;
  showMixingRatio: boolean;
  showParcel: boolean;
  showRawComparison: boolean;
  showWindBarbs: boolean;
  showCompositeEnvelope: boolean;
  isDark: boolean;
}

const T_REF = -10;
const THETA_REF = 310;
const S_SCALE = 270;

const RX_MIN = -68;
const RX_MAX = 64;
const RY_MIN = -52;
const RY_MAX = 132;

const SVG_W = 920;
const SVG_H = 660;
const PAD_L = 56;
const PAD_R = 96; // extra room for wind barb staff
const PAD_T = 26;
const PAD_B = 42;
const PLOT_W = SVG_W - PAD_L - PAD_R;
const PLOT_H = SVG_H - PAD_T - PAD_B;

function tpToRxRy(tC: number, pHpa: number): { rx: number; ry: number } {
  const u = tC - T_REF;
  const theta = potentialTemperatureK(pHpa, tC);
  const v = S_SCALE * Math.log(theta / THETA_REF);
  return { rx: u + v, ry: v - u };
}

function rxRyToTP(rx: number, ry: number): { tC: number; pHpa: number; thetaK: number } {
  const u = (rx - ry) / 2;
  const v = (rx + ry) / 2;
  const tC = u + T_REF;
  const thetaK = THETA_REF * Math.exp(v / S_SCALE);
  const tK = cToK(tC);
  const pHpa = 1000 * Math.pow(tK / thetaK, 1 / KAPPA);
  return { tC, pHpa, thetaK };
}

function rxRyToSvg(rx: number, ry: number): { x: number; y: number } {
  const x = PAD_L + ((rx - RX_MIN) / (RX_MAX - RX_MIN)) * PLOT_W;
  const y = PAD_T + ((RY_MAX - ry) / (RY_MAX - RY_MIN)) * PLOT_H;
  return { x, y };
}

function svgToRxRy(x: number, y: number): { rx: number; ry: number } {
  const rx = RX_MIN + ((x - PAD_L) / PLOT_W) * (RX_MAX - RX_MIN);
  const ry = RY_MAX - ((y - PAD_T) / PLOT_H) * (RY_MAX - RY_MIN);
  return { rx, ry };
}

function tpToSvg(tC: number, pHpa: number): { x: number; y: number } {
  const { rx, ry } = tpToRxRy(tC, pHpa);
  return rxRyToSvg(rx, ry);
}

function buildPath(pts: { x: number; y: number }[]): string {
  if (pts.length === 0) return '';
  return pts
    .map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`)
    .join(' ');
}

/** Render a standard meteorological wind barb centered at (cx, cy) */
function WindBarb({
  cx,
  cy,
  dirDeg,
  speedKt,
  stroke,
}: {
  cx: number;
  cy: number;
  dirDeg: number;
  speedKt: number;
  stroke: string;
}) {
  if (speedKt < 2.5) {
    return (
      <g transform={`translate(${cx},${cy})`}>
        <circle r={3.5} fill="none" stroke={stroke} strokeWidth={1.2} />
      </g>
    );
  }
  const len = 24;
  const rounded = Math.round(speedKt / 5) * 5;
  let rem = rounded;
  const pennants = Math.floor(rem / 50);
  rem %= 50;
  const fullBarbs = Math.floor(rem / 10);
  rem %= 10;
  const halfBarbs = Math.floor(rem / 5);

  const elements: React.ReactNode[] = [];
  // Staff points toward wind direction (from center outward along 0 = North / up)
  elements.push(
    <line key="staff" x1={0} y1={0} x2={0} y2={-len} stroke={stroke} strokeWidth={1.3} />
  );

  let pos = -len;
  const step = 3.6;

  for (let i = 0; i < pennants; i++) {
    elements.push(
      <polygon
        key={`p-${i}`}
        points={`0,${pos} 8,${pos + 2.2} 0,${pos + 4.4}`}
        fill={stroke}
      />
    );
    pos += 5.4;
  }

  for (let i = 0; i < fullBarbs; i++) {
    elements.push(
      <line
        key={`f-${i}`}
        x1={0}
        y1={pos}
        x2={8.5}
        y2={pos - 2.6}
        stroke={stroke}
        strokeWidth={1.3}
      />
    );
    pos += step;
  }

  for (let i = 0; i < halfBarbs; i++) {
    const startPos = pos === -len ? pos + 2.5 : pos;
    elements.push(
      <line
        key={`h-${i}`}
        x1={0}
        y1={startPos}
        x2={4.6}
        y2={startPos - 1.4}
        stroke={stroke}
        strokeWidth={1.3}
      />
    );
    pos += step;
  }

  return (
    <g transform={`translate(${cx},${cy}) rotate(${dirDeg})`}>
      <circle r={1.8} fill={stroke} />
      {elements}
    </g>
  );
}

const ISOBARS = [1050, 1000, 925, 850, 800, 700, 600, 500, 400, 300, 250, 200, 150, 100];
const ISOTHERMS = [-80, -70, -60, -50, -40, -30, -20, -10, 0, 10, 20, 30, 40];
const DRY_ADIABATS_K = [250, 260, 270, 280, 290, 300, 310, 320, 330, 340, 350, 360, 380, 400, 420];
const MOIST_ADIABATS_C = [0, 4, 8, 12, 16, 20, 24, 28, 32];
const MIXING_RATIOS = [0.4, 1, 2, 4, 7, 10, 15, 20, 30];

export const TephigramChart: React.FC<TephigramChartProps> = ({
  profile,
  composite,
  showDryAdiabats,
  showMoistAdiabats,
  showMixingRatio,
  showParcel,
  showRawComparison,
  showWindBarbs,
  showCompositeEnvelope,
  isDark,
}) => {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState<{ x: number; y: number; panX: number; panY: number } | null>(null);
  const [probe, setProbe] = useState<{
    svgX: number;
    svgY: number;
    pHpa: number;
    tC: number;
    thetaK: number;
    wsGkg: number;
    nearestLevel?: NonNullable<SoundingProfile['cleanedLevels']>[number];
  } | null>(null);

  // Precompute background thermodynamic grid paths
  const grid = useMemo(() => {
    const isobarPaths = ISOBARS.map((p) => {
      const pts: { x: number; y: number }[] = [];
      for (let t = -85; t <= 45; t += 5) {
        pts.push(tpToSvg(t, p));
      }
      // Label on left edge of plot
      const leftPt = tpToSvg(-85, p);
      // Find intersection near PAD_L for clean label placement
      let labelPt = pts[0];
      for (const pt of pts) {
        if (pt.x >= PAD_L + 4) {
          labelPt = pt;
          break;
        }
      }
      return { p, d: buildPath(pts), labelPt: labelPt || leftPt };
    });

    const isothermPaths = ISOTHERMS.map((t) => {
      const pts: { x: number; y: number }[] = [];
      for (let p = 1050; p >= 100; p -= 50) {
        pts.push(tpToSvg(t, p));
      }
      const bottomPt = tpToSvg(t, 1000);
      return { t, d: buildPath(pts), bottomPt };
    });

    const dryAdiabatPaths = DRY_ADIABATS_K.map((th) => {
      const pts: { x: number; y: number }[] = [];
      for (let p = 1050; p >= 100; p -= 50) {
        const t = tempCFromTheta(p, th);
        pts.push(tpToSvg(t, p));
      }
      return { th, d: buildPath(pts) };
    });

    const moistAdiabatPaths = MOIST_ADIABATS_C.map((tw) => {
      const trace = traceMoistAdiabatCurve(tw, 125, 1050);
      const pts = trace.map((pt) => tpToSvg(pt.t, pt.p));
      return { tw, d: buildPath(pts) };
    });

    const mixingPaths = MIXING_RATIOS.map((w) => {
      const pts: { x: number; y: number }[] = [];
      const ps = [1050, 1000, 925, 850, 700, 600, 500, 400, 300];
      for (const p of ps) {
        const td = dewpointFromMixingRatio(p, w);
        pts.push(tpToSvg(td, p));
      }
      const labelPt = tpToSvg(dewpointFromMixingRatio(925, w), 925);
      return { w, d: buildPath(pts), labelPt };
    });

    return {
      isobarPaths,
      isothermPaths,
      dryAdiabatPaths,
      moistAdiabatPaths,
      mixingPaths,
    };
  }, []);

  // Sounding traces
  const traces = useMemo(() => {
    if (!profile) return null;

    const cleanTempPts = profile.cleanedLevels
      .filter((l) => l.pressure >= 100 && l.pressure <= 1050)
      .map((l) => tpToSvg(l.temperature, l.pressure));

    const cleanDewPts = profile.cleanedLevels
      .filter((l) => l.dewpoint !== null && l.pressure >= 100 && l.pressure <= 1050)
      .map((l) => tpToSvg(l.dewpoint!, l.pressure));

    const rawTempPts = profile.rawRows
      .filter((r) => r.pressure !== null && r.temperature !== null && r.pressure >= 100 && r.pressure <= 1050)
      .map((r) => tpToSvg(r.temperature!, r.pressure!));

    const rawDewPts = profile.rawRows
      .filter((r) => r.pressure !== null && r.dewpoint !== null && r.pressure >= 100 && r.pressure <= 1050)
      .map((r) => tpToSvg(r.dewpoint!, r.pressure!));

    const parcelPts = profile.parcelTrace
      .filter((pt) => pt.pressure >= 100 && pt.pressure <= 1050)
      .map((pt) => tpToSvg(pt.tParcel, pt.pressure));

    // CAPE and CIN polygons
    const capePolys: string[] = [];
    const cinPolys: string[] = [];
    let currentCape: { x: number; y: number }[] = [];
    let currentCin: { x: number; y: number }[] = [];

    for (let i = 0; i < profile.parcelTrace.length; i++) {
      const pt = profile.parcelTrace[i];
      if (pt.pressure < 100 || pt.pressure > 1050) continue;
      const pEnv = tpToSvg(pt.tEnv, pt.pressure);
      const pPar = tpToSvg(pt.tParcel, pt.pressure);
      const isPos = pt.tvParcel > pt.tvEnv;

      if (isPos) {
        if (currentCin.length > 1) {
          cinPolys.push(buildPath(currentCin) + ' Z');
        }
        currentCin = [];
        currentCape.unshift(pEnv);
        currentCape.push(pPar);
      } else {
        if (currentCape.length > 1) {
          capePolys.push(buildPath(currentCape) + ' Z');
        }
        currentCape = [];
        if (pt.pressure >= (profile.indices.lfcP ?? 100)) {
          currentCin.unshift(pEnv);
          currentCin.push(pPar);
        }
      }
    }
    if (currentCape.length > 1) capePolys.push(buildPath(currentCape) + ' Z');
    if (currentCin.length > 1) cinPolys.push(buildPath(currentCin) + ' Z');

    // Select sparse wind barb levels (~every 40 hPa so barbs never overlap)
    const barbLevels: typeof profile.cleanedLevels = [];
    let lastBarbY = Infinity;
    for (const l of profile.cleanedLevels) {
      if (l.direction === null || l.speedKt === null || l.pressure < 100) continue;
      const y = tpToSvg(l.temperature, l.pressure).y;
      if (Math.abs(lastBarbY - y) >= 24) {
        barbLevels.push(l);
        lastBarbY = y;
      }
    }

    return {
      cleanTempD: buildPath(cleanTempPts),
      cleanDewD: buildPath(cleanDewPts),
      rawTempD: buildPath(rawTempPts),
      rawDewD: buildPath(rawDewPts),
      parcelD: buildPath(parcelPts),
      capePolys,
      cinPolys,
      barbLevels,
    };
  }, [profile]);

  // Composite envelope & mean trace
  const compositeTraces = useMemo(() => {
    if (!composite) return null;
    const meanTPts: { x: number; y: number }[] = [];
    const meanTdPts: { x: number; y: number }[] = [];
    const tLowPts: { x: number; y: number }[] = [];
    const tHighPts: { x: number; y: number }[] = [];

    for (let i = 0; i < composite.pressures.length; i++) {
      const p = composite.pressures[i];
      const mt = composite.meanT[i];
      const mtd = composite.meanTd[i];
      const p10 = composite.p10T[i];
      const p90 = composite.p90T[i];
      if (mt !== null) meanTPts.push(tpToSvg(mt, p));
      if (mtd !== null) meanTdPts.push(tpToSvg(mtd, p));
      if (p10 !== null && p90 !== null) {
        tLowPts.push(tpToSvg(p10, p));
        tHighPts.unshift(tpToSvg(p90, p));
      }
    }

    const envelopeD =
      tLowPts.length > 1 && tHighPts.length > 1
        ? buildPath([...tLowPts, ...tHighPts]) + ' Z'
        : '';

    return {
      meanTD: buildPath(meanTPts),
      meanTdD: buildPath(meanTdPts),
      envelopeD,
    };
  }, [composite]);

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const svg = svgRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const rawX = ((e.clientX - rect.left) / rect.width) * SVG_W;
    const rawY = ((e.clientY - rect.top) / rect.height) * SVG_H;

    if (dragging) {
      const dx = rawX - dragging.x;
      const dy = rawY - dragging.y;
      setPan({ x: dragging.panX + dx, y: dragging.panY + dy });
      return;
    }

    // Invert zoom/pan transform around plot center
    const cx = PAD_L + PLOT_W / 2;
    const cy = PAD_T + PLOT_H / 2;
    const plotX = (rawX - pan.x - cx) / zoom + cx;
    const plotY = (rawY - pan.y - cy) / zoom + cy;

    if (plotX < PAD_L || plotX > PAD_L + PLOT_W || plotY < PAD_T || plotY > PAD_T + PLOT_H) {
      setProbe(null);
      return;
    }

    const { rx, ry } = svgToRxRy(plotX, plotY);
    const { tC, pHpa, thetaK } = rxRyToTP(rx, ry);
    if (pHpa < 60 || pHpa > 1150) {
      setProbe(null);
      return;
    }

    const wsGkg = saturationMixingRatioGkg(pHpa, tC);

    let nearestLevel: NonNullable<SoundingProfile['cleanedLevels']>[number] | undefined;
    if (profile && profile.cleanedLevels.length > 0) {
      let bestDist = Infinity;
      for (const lvl of profile.cleanedLevels) {
        const d = Math.abs(Math.log(lvl.pressure) - Math.log(pHpa));
        if (d < bestDist) {
          bestDist = d;
          nearestLevel = lvl;
        }
      }
      if (bestDist > 0.12) nearestLevel = undefined;
    }

    setProbe({
      svgX: plotX,
      svgY: plotY,
      pHpa,
      tC,
      thetaK,
      wsGkg,
      nearestLevel,
    });
  };

  const handleWheel = (e: React.WheelEvent<SVGSVGElement>) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.12 : 0.89;
    setZoom((z) => Math.max(1, Math.min(3.5, Math.round(z * factor * 100) / 100)));
  };

  const exportSVG = () => {
    if (!svgRef.current) return;
    const serializer = new XMLSerializer();
    const svgStr = serializer.serializeToString(svgRef.current);
    const blob = new Blob([svgStr], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `tephigram_${profile?.station ?? 'sounding'}_${profile?.timestampUtc.slice(0, 13) ?? 'profile'}.svg`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const exportPNG = () => {
    if (!svgRef.current) return;
    const serializer = new XMLSerializer();
    const svgStr = serializer.serializeToString(svgRef.current);
    const img = new Image();
    const svgBlob = new Blob([svgStr], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(svgBlob);
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = SVG_W * 2;
      canvas.height = SVG_H * 2;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.fillStyle = isDark ? '#0B0E17' : '#FFFFFF';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const pngUrl = canvas.toDataURL('image/png');
        const a = document.createElement('a');
        a.href = pngUrl;
        a.download = `tephigram_${profile?.station ?? 'sounding'}_${profile?.timestampUtc.slice(0, 13) ?? 'profile'}.png`;
        a.click();
      }
      URL.revokeObjectURL(url);
    };
    img.src = url;
  };

  const cx = PAD_L + PLOT_W / 2;
  const cy = PAD_T + PLOT_H / 2;
  const transformGroup = `translate(${pan.x}, ${pan.y}) translate(${cx}, ${cy}) scale(${zoom}) translate(${-cx}, ${-cy})`;

  const colors = {
    bg: isDark ? '#0F1523' : '#FFFFFF',
    plotBg: isDark ? '#0B0E17' : '#F8FAFC',
    border: isDark ? '#1E293B' : '#CBD5E1',
    isobar: isDark ? '#334155' : '#CBD5E1',
    isotherm: isDark ? '#1E293B' : '#E2E8F0',
    zeroIso: isDark ? '#38BDF8' : '#0284C7',
    dryAdiabat: isDark ? '#78350F' : '#D97706',
    moistAdiabat: isDark ? '#065F46' : '#059669',
    mixing: isDark ? '#5B21B6' : '#7C3AED',
    label: isDark ? '#94A3B8' : '#475569',
    barb: isDark ? '#E2E8F0' : '#0F172A',
  };

  return (
    <div className="relative flex flex-col border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0F1523] rounded-lg overflow-hidden">
      {/* Top Canvas Control Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50">
        <div className="flex items-center gap-4 text-xs text-slate-600 dark:text-slate-300">
          <span className="font-semibold text-slate-900 dark:text-slate-100">
            WMO Tephigram (T–φ)
          </span>
          <span className="hidden sm:inline text-slate-400">·</span>
          <span className="hidden sm:inline font-mono tabular-nums text-slate-500 dark:text-slate-400">
            {profile
              ? `${profile.stationName} (${profile.station}) · ${profile.timestampUtc.replace('T', ' ').slice(0, 16)} UTC · ${profile.source}`
              : 'No sounding loaded'}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setZoom((z) => Math.min(3.5, Math.round((z + 0.25) * 100) / 100))}
            className="p-1.5 rounded border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            title="Zoom in"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setZoom((z) => Math.max(1, Math.round((z - 0.25) * 100) / 100))}
            className="p-1.5 rounded border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            title="Zoom out"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              setZoom(1);
              setPan({ x: 0, y: 0 });
            }}
            className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors flex items-center gap-1 whitespace-nowrap shrink-0"
            title="Reset zoom and pan"
          >
            <RotateCcw className="w-3 h-3" />
            <span>Reset</span>
          </button>
          <div className="w-px h-4 bg-slate-200 dark:bg-slate-700 mx-1" />
          <button
            type="button"
            onClick={exportSVG}
            className="px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors flex items-center gap-1 whitespace-nowrap shrink-0"
          >
            <Download className="w-3 h-3" />
            <span>SVG</span>
          </button>
          <button
            type="button"
            onClick={exportPNG}
            className="px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors flex items-center gap-1 whitespace-nowrap shrink-0"
          >
            <Download className="w-3 h-3" />
            <span>PNG</span>
          </button>
        </div>
      </div>

      {/* Main SVG Viewport */}
      <div className="relative w-full overflow-hidden select-none">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${SVG_W} ${SVG_H}`}
          className={`w-full h-auto block ${dragging ? 'cursor-grabbing' : 'cursor-crosshair'}`}
          onMouseDown={(e) => setDragging({ x: ((e.clientX - e.currentTarget.getBoundingClientRect().left) / e.currentTarget.getBoundingClientRect().width) * SVG_W, y: ((e.clientY - e.currentTarget.getBoundingClientRect().top) / e.currentTarget.getBoundingClientRect().height) * SVG_H, panX: pan.x, panY: pan.y })}
          onMouseUp={() => setDragging(null)}
          onMouseLeave={() => {
            setDragging(null);
            setProbe(null);
          }}
          onMouseMove={handleMouseMove}
          onWheel={handleWheel}
        >
          <defs>
            <clipPath id="tephigram-plot-clip">
              <rect x={PAD_L} y={PAD_T} width={PLOT_W} height={PLOT_H} />
            </clipPath>
          </defs>

          <rect x={0} y={0} width={SVG_W} height={SVG_H} fill={colors.bg} />
          <rect x={PAD_L} y={PAD_T} width={PLOT_W} height={PLOT_H} fill={colors.plotBg} />

          {/* Clipped Thermodynamic Grid & Traces */}
          <g clipPath="url(#tephigram-plot-clip)">
            <g transform={transformGroup}>
              {/* Isotherms (sloping 45 deg up-right) */}
              {grid.isothermPaths.map((iso) => (
                <path
                  key={`iso-${iso.t}`}
                  d={iso.d}
                  fill="none"
                  stroke={iso.t === 0 ? colors.zeroIso : colors.isotherm}
                  strokeWidth={iso.t === 0 ? 1.4 : 0.8}
                  strokeDasharray={iso.t === 0 ? '5 3' : undefined}
                  opacity={iso.t === 0 ? 0.75 : 0.9}
                />
              ))}

              {/* Dry Adiabats (orthogonal 45 deg up-left) */}
              {showDryAdiabats &&
                grid.dryAdiabatPaths.map((da) => (
                  <path
                    key={`da-${da.th}`}
                    d={da.d}
                    fill="none"
                    stroke={colors.dryAdiabat}
                    strokeWidth={0.75}
                    opacity={isDark ? 0.35 : 0.28}
                  />
                ))}

              {/* Moist / Saturated Adiabats */}
              {showMoistAdiabats &&
                grid.moistAdiabatPaths.map((ma) => (
                  <path
                    key={`ma-${ma.tw}`}
                    d={ma.d}
                    fill="none"
                    stroke={colors.moistAdiabat}
                    strokeWidth={0.85}
                    strokeDasharray="4 3"
                    opacity={isDark ? 0.45 : 0.35}
                  />
                ))}

              {/* Saturation Mixing Ratio Lines */}
              {showMixingRatio &&
                grid.mixingPaths.map((mr) => (
                  <path
                    key={`mr-${mr.w}`}
                    d={mr.d}
                    fill="none"
                    stroke={colors.mixing}
                    strokeWidth={0.8}
                    strokeDasharray="2 3"
                    opacity={isDark ? 0.45 : 0.35}
                  />
                ))}

              {/* Isobars (near-horizontal pressure lines) */}
              {grid.isobarPaths.map((ib) => (
                <path
                  key={`ib-${ib.p}`}
                  d={ib.d}
                  fill="none"
                  stroke={colors.isobar}
                  strokeWidth={ib.p === 500 || ib.p === 850 || ib.p === 1000 ? 1.15 : 0.75}
                  opacity={0.85}
                />
              ))}

              {/* Composite P10-P90 Climatology Envelope */}
              {showCompositeEnvelope && compositeTraces && compositeTraces.envelopeD && (
                <>
                  <path
                    d={compositeTraces.envelopeD}
                    fill="#64748B"
                    opacity={isDark ? 0.2 : 0.14}
                  />
                  <path
                    d={compositeTraces.meanTD}
                    fill="none"
                    stroke="#64748B"
                    strokeWidth={1.6}
                    strokeDasharray="6 3"
                  />
                  <path
                    d={compositeTraces.meanTdD}
                    fill="none"
                    stroke="#0EA5E9"
                    strokeWidth={1.4}
                    strokeDasharray="6 3"
                    opacity={0.75}
                  />
                </>
              )}

              {/* CAPE & CIN Shading */}
              {showParcel && traces && (
                <>
                  {traces.capePolys.map((d, i) => (
                    <path key={`cape-${i}`} d={d} fill="#F59E0B" opacity={isDark ? 0.18 : 0.15} />
                  ))}
                  {traces.cinPolys.map((d, i) => (
                    <path key={`cin-${i}`} d={d} fill="#3B82F6" opacity={isDark ? 0.16 : 0.12} />
                  ))}
                </>
              )}

              {/* Raw Uncleaned Comparison Traces */}
              {showRawComparison && traces && (
                <>
                  <path
                    d={traces.rawTempD}
                    fill="none"
                    stroke="#F87171"
                    strokeWidth={1.4}
                    strokeDasharray="3 3"
                    opacity={0.85}
                  />
                  <path
                    d={traces.rawDewD}
                    fill="none"
                    stroke="#38BDF8"
                    strokeWidth={1.4}
                    strokeDasharray="3 3"
                    opacity={0.85}
                  />
                </>
              )}

              {/* Parcel Ascent Trajectory */}
              {showParcel && traces && traces.parcelD && (
                <path
                  d={traces.parcelD}
                  fill="none"
                  stroke="#D97706"
                  strokeWidth={2}
                  strokeDasharray="6 3"
                />
              )}

              {/* Cleaned Environmental Temperature & Dewpoint */}
              {traces && (
                <>
                  <path
                    d={traces.cleanTempD}
                    fill="none"
                    stroke="#DC2626"
                    strokeWidth={2.4}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                  />
                  <path
                    d={traces.cleanDewD}
                    fill="none"
                    stroke="#0284C7"
                    strokeWidth={2.2}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                  />
                </>
              )}

              {/* Key Thermodynamic Level Markers (LCL / LFC / EL) */}
              {showParcel && profile && (
                <>
                  {profile.indices.lclP && profile.indices.lclT !== null && (() => {
                    const pt = tpToSvg(profile.indices.lclT, profile.indices.lclP);
                    return (
                      <g transform={`translate(${pt.x}, ${pt.y})`}>
                        <circle r={4} fill="#D97706" stroke="#FFFFFF" strokeWidth={1.2} />
                        <text
                          x={8}
                          y={3}
                          fontSize={10}
                          fontFamily="IBM Plex Mono, monospace"
                          fontWeight={600}
                          fill="#D97706"
                        >
                          LCL {profile.indices.lclP} hPa
                        </text>
                      </g>
                    );
                  })()}
                  {profile.indices.lfcP && (() => {
                    const pEnv = profile.parcelTrace.find((x) => Math.abs(x.pressure - profile.indices.lfcP!) <= 5);
                    if (!pEnv) return null;
                    const pt = tpToSvg(pEnv.tParcel, profile.indices.lfcP);
                    return (
                      <g transform={`translate(${pt.x}, ${pt.y})`}>
                        <circle r={3.5} fill="#059669" stroke="#FFFFFF" strokeWidth={1} />
                        <text
                          x={8}
                          y={3}
                          fontSize={10}
                          fontFamily="IBM Plex Mono, monospace"
                          fontWeight={600}
                          fill="#059669"
                        >
                          LFC {profile.indices.lfcP}
                        </text>
                      </g>
                    );
                  })()}
                  {profile.indices.elP && (() => {
                    const pEnv = profile.parcelTrace.find((x) => Math.abs(x.pressure - profile.indices.elP!) <= 5);
                    if (!pEnv) return null;
                    const pt = tpToSvg(pEnv.tParcel, profile.indices.elP);
                    return (
                      <g transform={`translate(${pt.x}, ${pt.y})`}>
                        <circle r={3.5} fill="#7C3AED" stroke="#FFFFFF" strokeWidth={1} />
                        <text
                          x={8}
                          y={3}
                          fontSize={10}
                          fontFamily="IBM Plex Mono, monospace"
                          fontWeight={600}
                          fill="#7C3AED"
                        >
                          EL {profile.indices.elP}
                        </text>
                      </g>
                    );
                  })()}
                </>
              )}

              {/* Crosshair Probe */}
              {probe && (
                <g>
                  <line
                    x1={PAD_L}
                    y1={probe.svgY}
                    x2={PAD_L + PLOT_W}
                    y2={probe.svgY}
                    stroke={isDark ? '#94A3B8' : '#475569'}
                    strokeWidth={0.8}
                    strokeDasharray="3 3"
                  />
                  <line
                    x1={probe.svgX}
                    y1={PAD_T}
                    x2={probe.svgX}
                    y2={PAD_T + PLOT_H}
                    stroke={isDark ? '#94A3B8' : '#475569'}
                    strokeWidth={0.8}
                    strokeDasharray="3 3"
                  />
                  {probe.nearestLevel && (() => {
                    const pt = tpToSvg(probe.nearestLevel.temperature, probe.nearestLevel.pressure);
                    return <circle cx={pt.x} cy={pt.y} r={4.5} fill="#DC2626" stroke="#FFFFFF" strokeWidth={1.5} />;
                  })()}
                </g>
              )}
            </g>
          </g>

          {/* Plot Border */}
          <rect
            x={PAD_L}
            y={PAD_T}
            width={PLOT_W}
            height={PLOT_H}
            fill="none"
            stroke={colors.border}
            strokeWidth={1.2}
          />

          {/* Left Pressure Axis Labels (unclipped, fixed to frame) */}
          {grid.isobarPaths.map((ib) => {
            const pt = tpToSvg(-62, ib.p);
            const yAdj = PAD_T + PLOT_H / 2 + (pt.y - (PAD_T + PLOT_H / 2)) * zoom + pan.y;
            if (yAdj < PAD_T + 8 || yAdj > PAD_T + PLOT_H - 6) return null;
            return (
              <text
                key={`lbl-p-${ib.p}`}
                x={PAD_L - 8}
                y={yAdj + 3.5}
                textAnchor="end"
                fontSize={10.5}
                fontFamily="IBM Plex Mono, monospace"
                fill={colors.label}
              >
                {ib.p}
              </text>
            );
          })}
          <text
            x={16}
            y={PAD_T + PLOT_H / 2}
            textAnchor="middle"
            transform={`rotate(-90, 16, ${PAD_T + PLOT_H / 2})`}
            fontSize={11}
            fontFamily="IBM Plex Sans, sans-serif"
            fontWeight={600}
            fill={colors.label}
          >
            Pressure (hPa)
          </text>

          {/* Bottom Temperature Axis Labels */}
          {[-40, -30, -20, -10, 0, 10, 20, 30, 40].map((t) => {
            const pt = tpToSvg(t, 1000);
            const xAdj = PAD_L + PLOT_W / 2 + (pt.x - (PAD_L + PLOT_W / 2)) * zoom + pan.x;
            if (xAdj < PAD_L + 10 || xAdj > PAD_L + PLOT_W - 10) return null;
            return (
              <text
                key={`lbl-t-${t}`}
                x={xAdj}
                y={PAD_T + PLOT_H + 18}
                textAnchor="middle"
                fontSize={10.5}
                fontFamily="IBM Plex Mono, monospace"
                fill={t === 0 ? colors.zeroIso : colors.label}
                fontWeight={t === 0 ? 600 : 400}
              >
                {t}°C
              </text>
            );
          })}
          <text
            x={PAD_L + PLOT_W / 2}
            y={SVG_H - 8}
            textAnchor="middle"
            fontSize={11}
            fontFamily="IBM Plex Sans, sans-serif"
            fontWeight={600}
            fill={colors.label}
          >
            Temperature (°C) · Dry Adiabats θ (K) ↖ · Isotherms T (°C) ↗
          </text>

          {/* Right-Side Wind Barb Staff */}
          {showWindBarbs && (
            <g>
              <line
                x1={PAD_L + PLOT_W + 46}
                y1={PAD_T}
                x2={PAD_L + PLOT_W + 46}
                y2={PAD_T + PLOT_H}
                stroke={colors.border}
                strokeWidth={1}
              />
              <text
                x={PAD_L + PLOT_W + 46}
                y={PAD_T - 8}
                textAnchor="middle"
                fontSize={10}
                fontFamily="IBM Plex Mono, monospace"
                fill={colors.label}
              >
                WIND (kt)
              </text>
              {traces?.barbLevels.map((lvl) => {
                const rawY = tpToSvg(lvl.temperature, lvl.pressure).y;
                const yAdj = PAD_T + PLOT_H / 2 + (rawY - (PAD_T + PLOT_H / 2)) * zoom + pan.y;
                if (yAdj < PAD_T + 14 || yAdj > PAD_T + PLOT_H - 14) return null;
                return (
                  <WindBarb
                    key={`wb-${lvl.index}`}
                    cx={PAD_L + PLOT_W + 46}
                    cy={yAdj}
                    dirDeg={lvl.direction ?? 0}
                    speedKt={lvl.speedKt ?? 0}
                    stroke={colors.barb}
                  />
                );
              })}
            </g>
          )}
        </svg>

        {/* Floating Crosshair Readout HUD */}
        {probe && (
          <div className="pointer-events-none absolute top-3 left-16 bg-white/95 dark:bg-slate-900/95 border border-slate-200 dark:border-slate-700 rounded px-3 py-2 text-xs font-mono tabular-nums shadow-sm">
            <div className="flex items-center gap-3 text-slate-700 dark:text-slate-200">
              <span>P: {probe.pHpa.toFixed(0)} hPa</span>
              <span>T: {probe.tC.toFixed(1)}°C</span>
              <span>θ: {probe.thetaK.toFixed(0)} K</span>
              <span>ws: {probe.wsGkg.toFixed(1)} g/kg</span>
            </div>
            {probe.nearestLevel && (
              <div className="mt-1 pt-1 border-t border-slate-200 dark:border-slate-800 flex items-center gap-3 text-slate-600 dark:text-slate-300">
                <span className="text-red-600 dark:text-red-400 font-semibold">
                  Obs {probe.nearestLevel.pressure} hPa ({probe.nearestLevel.height} m)
                </span>
                <span>T: {probe.nearestLevel.temperature}°C</span>
                <span>Td: {probe.nearestLevel.dewpoint ?? '—'}°C</span>
                <span>
                  Wind: {probe.nearestLevel.direction ?? '—'}°/{probe.nearestLevel.speedKt ?? '—'} kt
                </span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Legend Footer */}
      <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-2 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/50 text-xs text-slate-600 dark:text-slate-400">
        <div className="flex flex-wrap items-center gap-4">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-4 h-0.5 bg-red-600 inline-block" />
            <span>Temperature (T)</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-4 h-0.5 bg-sky-600 inline-block" />
            <span>Dewpoint (Td)</span>
          </span>
          {showParcel && (
            <span className="inline-flex items-center gap-1.5">
              <span className="w-4 h-0.5 border-t-2 border-dashed border-amber-600 inline-block" />
              <span>Parcel Ascent</span>
            </span>
          )}
          {showRawComparison && (
            <span className="inline-flex items-center gap-1.5">
              <span className="w-4 h-0.5 border-t-2 border-dotted border-red-400 inline-block" />
              <span>Raw Pre-QC</span>
            </span>
          )}
          {showCompositeEnvelope && composite && (
            <span className="inline-flex items-center gap-1.5">
              <span className="w-3 h-2.5 bg-slate-400/40 inline-block rounded-xs" />
              <span>Composite P10–P90 ({composite.count})</span>
            </span>
          )}
        </div>
        <span className="font-mono text-slate-500 dark:text-slate-400">
          Scroll to zoom · Drag to pan · Hover for probe
        </span>
      </div>
    </div>
  );
};
