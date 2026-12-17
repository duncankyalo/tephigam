import type { SoundingProfile } from '../types/sounding';
import { interpAtPressure } from './thermodynamics';

export interface ClimateIndicesData {
  fetchedAt: string;
  oni: Array<{ year: number; month: number; anom: number }>;
  dmi: Array<{ year: number; month: number; dmi: number }>;
  qbo: Array<{ year: number; month: number; u30: number }>;
  mjo: Array<{ date: string; pc1: number; pc2: number; amplitude: number; phase: number }>;
  sources: {
    oni: boolean;
    dmi: boolean;
    qbo: boolean;
    mjo: boolean;
  };
}

export type MonsoonSeasonKey = 'JF' | 'MAM' | 'JJAS' | 'OND';

export interface MonsoonRegimeStats {
  season: MonsoonSeasonKey;
  label: string;
  description: string;
  count: number;
  meanCape: number;
  meanPwat: number;
  meanKIndex: number | null;
  lowLevelU: number | null; // 850-700 hPa mean zonal wind (kt)
  lowLevelV: number | null; // 850-700 hPa mean meridional wind (kt)
  midLevelRh: number | null; // 700-500 hPa RH (%)
  upperJetU: number | null; // 200-100 hPa zonal wind (kt)
  shearU800_200: number | null; // Monsoon wind shear u800 - u200 (kt)
}

export interface MonthlyWindColumn {
  month: number;
  monthLabel: string;
  count: number;
  uByPressure: Record<number, number | null>;
}

export interface EnrichedSoundingPoint {
  profile: SoundingProfile;
  dateStr: string;
  oni: number | null;
  dmi: number | null;
  qbo30: number | null;
  mjoPc1: number | null;
  mjoPc2: number | null;
  mjoAmp: number | null;
  mjoPhase: number | null;
  u200: number | null;
  u100: number | null;
  u50: number | null;
  t100: number | null;
  rh700: number | null;
}

export interface RegressionResult {
  n: number;
  r: number;
  r2: number;
  slope: number;
  intercept: number;
  pValueApprox: number;
}

export interface PhaseBucketSummary {
  label: string;
  count: number;
  meanCape: number;
  meanPwat: number;
  meanKIndex: number | null;
  meanT100: number | null;
  meanU200: number | null;
  meanRh700: number | null;
}

const MONTH_LABELS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const CROSS_SECTION_PRESSURES = [850, 800, 700, 600, 500, 400, 300, 200, 150, 100];

export function getMonsoonSeason(month: number): MonsoonSeasonKey {
  if (month >= 3 && month <= 5) return 'MAM';
  if (month >= 6 && month <= 9) return 'JJAS';
  if (month >= 10 && month <= 12) return 'OND';
  return 'JF';
}

function mean(vals: (number | null)[]): number | null {
  const valid = vals.filter((v): v is number => v !== null && Number.isFinite(v));
  if (valid.length === 0) return null;
  return Math.round((valid.reduce((s, v) => s + v, 0) / valid.length) * 10) / 10;
}

export function computeMonsoonAnalysis(profiles: SoundingProfile[]): {
  regimes: MonsoonRegimeStats[];
  monthlyCrossSection: MonthlyWindColumn[];
} {
  const defs: Array<{ season: MonsoonSeasonKey; label: string; description: string }> = [
    {
      season: 'JF',
      label: 'JF · NE Monsoon (Kaskazi)',
      description: 'Warm dry regime driven by dry continental northeasterly flow across East Africa.',
    },
    {
      season: 'MAM',
      label: 'MAM · Long Rains Transition',
      description: 'ITCZ northward passage with deep convective instability, high CAPE, and weak wind shear.',
    },
    {
      season: 'JJAS',
      label: 'JJAS · SE Monsoon (Kusi) & TEJ',
      description: 'Cool dry cross-equatorial southeasterly Somali Jet below and strong Tropical Easterly Jet aloft.',
    },
    {
      season: 'OND',
      label: 'OND · Short Rains Transition',
      description: 'Southward ITCZ return strongly modulated by Indian Ocean Dipole (+IOD) and El Niño.',
    },
  ];

  const regimes: MonsoonRegimeStats[] = defs.map((d) => {
    const grp = profiles.filter((p) => getMonsoonSeason(p.month) === d.season);
    const lowU: (number | null)[] = [];
    const lowV: (number | null)[] = [];
    const midRh: (number | null)[] = [];
    const jetU: (number | null)[] = [];
    const shear: (number | null)[] = [];

    for (const p of grp) {
      const lvls = p.cleanedLevels;
      const lowLvls = lvls.filter((l) => l.pressure <= 850 && l.pressure >= 700 && l.uKt !== null);
      if (lowLvls.length > 0) {
        lowU.push(lowLvls.reduce((s, l) => s + (l.uKt ?? 0), 0) / lowLvls.length);
        lowV.push(lowLvls.reduce((s, l) => s + (l.vKt ?? 0), 0) / lowLvls.length);
      }
      const midLvls = lvls.filter((l) => l.pressure <= 700 && l.pressure >= 500 && l.rh !== null);
      if (midLvls.length > 0) {
        midRh.push(midLvls.reduce((s, l) => s + (l.rh ?? 0), 0) / midLvls.length);
      }
      const jetLvls = lvls.filter((l) => l.pressure <= 200 && l.pressure >= 100 && l.uKt !== null);
      if (jetLvls.length > 0) {
        jetU.push(jetLvls.reduce((s, l) => s + (l.uKt ?? 0), 0) / jetLvls.length);
      }
      const u800 = interpAtPressure(lvls, 800, (l) => l.uKt) ?? interpAtPressure(lvls, 750, (l) => l.uKt);
      const u200 = interpAtPressure(lvls, 200, (l) => l.uKt);
      if (u800 !== null && u200 !== null) {
        shear.push(u800 - u200);
      }
    }

    return {
      season: d.season,
      label: d.label,
      description: d.description,
      count: grp.length,
      meanCape: grp.length > 0 ? Math.round(grp.reduce((s, p) => s + p.indices.cape, 0) / grp.length) : 0,
      meanPwat: grp.length > 0 ? Math.round((grp.reduce((s, p) => s + p.indices.pwatMm, 0) / grp.length) * 10) / 10 : 0,
      meanKIndex: mean(grp.map((p) => p.indices.kIndex)),
      lowLevelU: mean(lowU),
      lowLevelV: mean(lowV),
      midLevelRh: mean(midRh),
      upperJetU: mean(jetU),
      shearU800_200: mean(shear),
    };
  });

  const monthlyCrossSection: MonthlyWindColumn[] = MONTH_LABELS.map((monthLabel, idx) => {
    const month = idx + 1;
    const grp = profiles.filter((p) => p.month === month);
    const uByPressure: Record<number, number | null> = {};
    for (const targetP of CROSS_SECTION_PRESSURES) {
      uByPressure[targetP] = mean(grp.map((p) => interpAtPressure(p.cleanedLevels, targetP, (l) => l.uKt)));
    }
    return {
      month,
      monthLabel,
      count: grp.length,
      uByPressure,
    };
  });

  return { regimes, monthlyCrossSection };
}

export function enrichSoundingsWithClimateModes(
  profiles: SoundingProfile[],
  indices: ClimateIndicesData | null
): EnrichedSoundingPoint[] {
  const oniMap = new Map<string, number>();
  const dmiMap = new Map<string, number>();
  const qboMap = new Map<string, number>();
  const mjoMap = new Map<string, { pc1: number; pc2: number; amplitude: number; phase: number }>();

  if (indices) {
    for (const item of indices.oni) oniMap.set(`${item.year}-${item.month}`, item.anom);
    for (const item of indices.dmi) dmiMap.set(`${item.year}-${item.month}`, item.dmi);
    for (const item of indices.qbo) qboMap.set(`${item.year}-${item.month}`, item.u30);
    for (const item of indices.mjo) mjoMap.set(item.date, item);
  }

  return profiles.map((p) => {
    const ym = `${p.year}-${p.month}`;
    const dateStr = p.timestampUtc.slice(0, 10);
    const mjo = mjoMap.get(dateStr);
    const ktToMs = 0.514444;
    const u200Kt = interpAtPressure(p.cleanedLevels, 200, (l) => l.uKt);
    const u100Kt = interpAtPressure(p.cleanedLevels, 100, (l) => l.uKt);
    const u50Kt = interpAtPressure(p.cleanedLevels, 50, (l) => l.uKt);

    return {
      profile: p,
      dateStr,
      oni: oniMap.get(ym) ?? null,
      dmi: dmiMap.get(ym) ?? null,
      qbo30: qboMap.get(ym) ?? null,
      mjoPc1: mjo?.pc1 ?? null,
      mjoPc2: mjo?.pc2 ?? null,
      mjoAmp: mjo?.amplitude ?? null,
      mjoPhase: mjo?.phase ?? null,
      u200: u200Kt !== null ? Math.round(u200Kt * ktToMs * 10) / 10 : null,
      u100: u100Kt !== null ? Math.round(u100Kt * ktToMs * 10) / 10 : null,
      u50: u50Kt !== null ? Math.round(u50Kt * ktToMs * 10) / 10 : null,
      t100: interpAtPressure(p.cleanedLevels, 100, (l) => l.temperature),
      rh700: interpAtPressure(p.cleanedLevels, 700, (l) => l.rh),
    };
  });
}

/** Regularized incomplete beta / Student-t approximation for two-tailed p-value */
function approxTwoTailedPValue(r: number, n: number): number {
  if (n <= 2 || Math.abs(r) >= 1) return Math.abs(r) >= 1 ? 0 : 1;
  const df = n - 2;
  const t = Math.abs(r) * Math.sqrt(df / (1 - r * r));
  // Rapid asymptotic approximation accurate for df >= 5
  const z = t * (1 - 1 / (4 * df)) / Math.sqrt(1 + (t * t) / (2 * df));
  // Abramowitz & Stegun erfc approximation
  const p = Math.exp(-0.5 * z * z) / (Math.sqrt(2 * Math.PI) * (0.6612 * z + 0.3388 * Math.sqrt(z * z + 2.2)));
  return Math.max(0, Math.min(1, 2 * p));
}

export function computeLinearRegression(pairs: Array<{ x: number; y: number }>): RegressionResult | null {
  const n = pairs.length;
  if (n < 3) return null;
  let sumX = 0;
  let sumY = 0;
  for (const pt of pairs) {
    sumX += pt.x;
    sumY += pt.y;
  }
  const meanX = sumX / n;
  const meanY = sumY / n;
  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (const pt of pairs) {
    const dx = pt.x - meanX;
    const dy = pt.y - meanY;
    sxx += dx * dx;
    syy += dy * dy;
    sxy += dx * dy;
  }
  if (sxx <= 1e-12 || syy <= 1e-12) return null;
  const slope = sxy / sxx;
  const intercept = meanY - slope * meanX;
  const r = Math.max(-1, Math.min(1, sxy / Math.sqrt(sxx * syy)));
  return {
    n,
    r,
    r2: r * r,
    slope,
    intercept,
    pValueApprox: approxTwoTailedPValue(r, n),
  };
}

export function summarizePhaseBucket(label: string, items: EnrichedSoundingPoint[]): PhaseBucketSummary {
  const count = items.length;
  return {
    label,
    count,
    meanCape: count > 0 ? Math.round(items.reduce((s, x) => s + x.profile.indices.cape, 0) / count) : 0,
    meanPwat: count > 0 ? Math.round((items.reduce((s, x) => s + x.profile.indices.pwatMm, 0) / count) * 10) / 10 : 0,
    meanKIndex: mean(items.map((x) => x.profile.indices.kIndex)),
    meanT100: mean(items.map((x) => x.t100)),
    meanU200: mean(items.map((x) => x.u200)),
    meanRh700: mean(items.map((x) => x.rh700)),
  };
}
