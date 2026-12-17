import type {
  CleanedSoundingLevel,
  CompositeProfile,
  DataSourceType,
  ParcelType,
  QCAuditEntry,
  QCOptions,
  QCSummary,
  RawSoundingRow,
  SoundingProfile,
} from '../types/sounding';
import {
  analyzeThermodynamics,
  cToK,
  equivalentPotentialTempK,
  G,
  mixingRatioFromDewpoint,
  potentialTemperatureK,
  RD,
  relativeHumidity,
  virtualTemperatureK,
} from './thermodynamics';
import { findStationMeta } from './stations';

export const DEFAULT_QC_OPTIONS: QCOptions = {
  clipSupersaturation: true,
  enforceMonotonicPressure: true,
  removeDuplicateLevels: true,
  checkPhysicalBounds: true,
  flagSuperadiabatic: true,
  checkHydrostatic: true,
  interpolateMissingFields: true,
  maxInterpolateGapHpa: 120,
};

function isFiniteNum(v: number | null | undefined): v is number {
  return typeof v === 'number' && Number.isFinite(v) && Math.abs(v) < 9000;
}

/** Convert meteorological wind direction (deg from N) + speed (kt) -> u, v (kt) */
export function windToUV(dirDeg: number, speedKt: number): { u: number; v: number } {
  const rad = (dirDeg * Math.PI) / 180.0;
  return {
    u: -speedKt * Math.sin(rad),
    v: -speedKt * Math.cos(rad),
  };
}

/** Convert u, v (kt) -> meteorological direction (deg) + speed (kt) */
export function uvToWind(u: number, v: number): { dir: number; speed: number } {
  const speed = Math.hypot(u, v);
  if (speed < 0.05) return { dir: 0, speed: 0 };
  let dir = (Math.atan2(-u, -v) * 180.0) / Math.PI;
  if (dir < 0) dir += 360;
  return { dir: Math.round(dir), speed: Math.round(speed * 10) / 10 };
}

/**
 * Automated Quality Control & Cleaning Pipeline for Upper-Air Soundings.
 * Mirrors standard WMO / NCEI IGRA v2 hydrostatic & thermodynamic checks.
 */
export function cleanSoundingRows(
  rawRows: RawSoundingRow[],
  options: QCOptions = DEFAULT_QC_OPTIONS,
  elevationFallbackM = 0
): {
  cleanedLevels: CleanedSoundingLevel[];
  auditLog: QCAuditEntry[];
  qcSummary: QCSummary;
} {
  const auditLog: QCAuditEntry[] = [];
  let droppedCount = 0;
  let clippedCount = 0;
  let interpolatedCount = 0;
  let flaggedCount = 0;
  let auditSeq = 1;

  const pushAudit = (
    rowIndex: number,
    pressure: number | null,
    field: string,
    originalValue: string,
    cleanedValue: string,
    rule: string,
    action: QCAuditEntry['action']
  ) => {
    auditLog.push({
      id: `qc-${auditSeq++}`,
      rowIndex,
      pressure,
      field,
      originalValue,
      cleanedValue,
      rule,
      action,
    });
  };

  interface WorkingRow {
    rawIdx: number;
    pressure: number;
    height: number | null;
    temperature: number;
    dewpoint: number | null;
    direction: number | null;
    speed: number | null;
    qcStatus: CleanedSoundingLevel['qcStatus'];
    qcNotes: string[];
  }

  const stage1: WorkingRow[] = [];

  for (let i = 0; i < rawRows.length; i++) {
    const r = rawRows[i];
    if (!isFiniteNum(r.pressure) || !isFiniteNum(r.temperature)) {
      droppedCount++;
      pushAudit(
        i,
        isFiniteNum(r.pressure) ? r.pressure : null,
        'pressure/temperature',
        `P=${r.pressure ?? 'null'}, T=${r.temperature ?? 'null'}`,
        'dropped',
        'Missing mandatory pressure or temperature',
        'dropped'
      );
      continue;
    }

    if (options.checkPhysicalBounds) {
      if (r.pressure < 5 || r.pressure > 1065) {
        droppedCount++;
        pushAudit(i, r.pressure, 'pressure', `${r.pressure}`, 'dropped', 'Pressure out of [5, 1065] hPa bounds', 'dropped');
        continue;
      }
      if (r.temperature < -95 || r.temperature > 55) {
        droppedCount++;
        pushAudit(i, r.pressure, 'temperature', `${r.temperature}`, 'dropped', 'Temperature out of [-95, 55] °C bounds', 'dropped');
        continue;
      }
    }

    let td = isFiniteNum(r.dewpoint) ? r.dewpoint : null;
    let qcStatus: CleanedSoundingLevel['qcStatus'] = 'VALID';
    const qcNotes: string[] = [];

    if (td !== null && options.checkPhysicalBounds && (td < -110 || td > 45)) {
      pushAudit(i, r.pressure, 'dewpoint', `${td}`, 'null', 'Dewpoint out of [-110, 45] °C bounds', 'repaired');
      td = null;
      qcNotes.push('Out-of-bounds Td cleared');
    }

    if (td !== null && options.clipSupersaturation && td > r.temperature) {
      pushAudit(
        i,
        r.pressure,
        'dewpoint',
        `${td.toFixed(1)} °C`,
        `${r.temperature.toFixed(1)} °C`,
        'Supersaturation check (Td > T)',
        'clipped'
      );
      td = r.temperature;
      qcStatus = 'CLIPPED_SUPERSAT';
      clippedCount++;
      qcNotes.push('Clipped Td to T');
    }

    let dir = isFiniteNum(r.direction) ? ((r.direction % 360) + 360) % 360 : null;
    let spd = isFiniteNum(r.speed) ? r.speed : null;
    if (dir === null && spd === null && isFiniteNum(r.u_wind) && isFiniteNum(r.v_wind)) {
      const w = uvToWind(r.u_wind, r.v_wind);
      dir = w.dir;
      spd = w.speed;
    }
    if (spd !== null && options.checkPhysicalBounds && (spd < 0 || spd > 260)) {
      pushAudit(i, r.pressure, 'speed', `${spd} kt`, 'null', 'Wind speed out of [0, 260] kt bounds', 'repaired');
      spd = null;
      dir = null;
      qcNotes.push('Out-of-bounds wind cleared');
    }

    stage1.push({
      rawIdx: i,
      pressure: r.pressure,
      height: isFiniteNum(r.height) ? r.height : null,
      temperature: r.temperature,
      dewpoint: td,
      direction: dir,
      speed: spd,
      qcStatus,
      qcNotes,
    });
  }

  // Sort high-pressure (surface) to low-pressure (aloft) if needed, or enforce monotonic decreasing pressure
  const stage2: WorkingRow[] = [];
  let minPressureSoFar = Infinity;

  // Check if file is inverted (ascending pressure instead of descending)
  if (stage1.length >= 2 && stage1[0].pressure < stage1[stage1.length - 1].pressure) {
    stage1.reverse();
    pushAudit(0, stage1[0].pressure, 'order', 'ascending P', 'descending P', 'Reversed inverted sounding profile order', 'repaired');
  }

  for (const row of stage1) {
    if (options.removeDuplicateLevels && Math.abs(row.pressure - minPressureSoFar) < 0.05) {
      droppedCount++;
      pushAudit(
        row.rawIdx,
        row.pressure,
        'pressure',
        `${row.pressure} hPa`,
        'dropped',
        'Duplicate pressure level',
        'dropped'
      );
      continue;
    }

    if (options.enforceMonotonicPressure && row.pressure > minPressureSoFar) {
      droppedCount++;
      pushAudit(
        row.rawIdx,
        row.pressure,
        'pressure',
        `${row.pressure} hPa (prev ${minPressureSoFar.toFixed(1)})`,
        'dropped',
        'Non-monotonic pressure reversal (descent/telemetry artifact)',
        'dropped'
      );
      continue;
    }

    minPressureSoFar = Math.min(minPressureSoFar, row.pressure);
    stage2.push(row);
  }

  // Interpolate missing heights hydrostatically & interpolate small Td / Wind gaps
  if (stage2.length > 0 && stage2[0].height === null) {
    stage2[0].height = elevationFallbackM;
    stage2[0].qcNotes.push('Surface height anchored to station elevation');
  }

  for (let i = 1; i < stage2.length; i++) {
    const prev = stage2[i - 1];
    const curr = stage2[i];
    if (curr.height === null && prev.height !== null) {
      const tvMean = 0.5 * (
        virtualTemperatureK(prev.pressure, prev.temperature, prev.dewpoint) +
        virtualTemperatureK(curr.pressure, curr.temperature, curr.dewpoint)
      );
      const dz = (RD * tvMean / G) * Math.log(prev.pressure / curr.pressure);
      curr.height = Math.round(prev.height + dz);
      if (curr.qcStatus === 'VALID') curr.qcStatus = 'INTERPOLATED';
      interpolatedCount++;
      curr.qcNotes.push('Height computed via hypsometric integration');
      pushAudit(curr.rawIdx, curr.pressure, 'height', 'missing', `${curr.height} m`, 'Hypsometric gap fill', 'interpolated');
    }
  }

  if (options.interpolateMissingFields && stage2.length >= 3) {
    // Interpolate missing dewpoints in log-P
    for (let i = 1; i < stage2.length - 1; i++) {
      const curr = stage2[i];
      if (curr.dewpoint === null) {
        // Search nearest below & above
        let lo = i - 1;
        while (lo >= 0 && stage2[lo].dewpoint === null) lo--;
        let hi = i + 1;
        while (hi < stage2.length && stage2[hi].dewpoint === null) hi++;
        if (lo >= 0 && hi < stage2.length) {
          const pGap = stage2[lo].pressure - stage2[hi].pressure;
          if (pGap <= options.maxInterpolateGapHpa) {
            const frac = Math.log(stage2[lo].pressure / curr.pressure) / Math.log(stage2[lo].pressure / stage2[hi].pressure);
            const tdInterp = stage2[lo].dewpoint! + frac * (stage2[hi].dewpoint! - stage2[lo].dewpoint!);
            curr.dewpoint = Math.round(Math.min(curr.temperature, tdInterp) * 10) / 10;
            if (curr.qcStatus === 'VALID') curr.qcStatus = 'INTERPOLATED';
            interpolatedCount++;
            curr.qcNotes.push('Td interpolated in log-P');
            pushAudit(curr.rawIdx, curr.pressure, 'dewpoint', 'missing', `${curr.dewpoint} °C`, 'Log-pressure gap interpolation', 'interpolated');
          }
        }
      }
    }
  }

  // Superadiabatic & Hydrostatic consistency flags
  for (let i = 0; i < stage2.length - 1; i++) {
    const a = stage2[i];
    const b = stage2[i + 1];
    if (a.height === null || b.height === null) continue;
    const dz = b.height - a.height;
    if (dz <= 20) continue;

    // Superadiabatic check above lowest 300 m AGL
    const agl = a.height - (stage2[0].height ?? elevationFallbackM);
    if (options.flagSuperadiabatic && agl > 300) {
      const lapseCPerKm = ((a.temperature - b.temperature) / dz) * 1000.0;
      if (lapseCPerKm > 11.5) {
        if (b.qcStatus === 'VALID') b.qcStatus = 'FLAGGED_SUPERADIABATIC';
        flaggedCount++;
        b.qcNotes.push(`Superadiabatic lapse (${lapseCPerKm.toFixed(1)} °C/km)`);
        pushAudit(
          b.rawIdx,
          b.pressure,
          'temperature',
          `${b.temperature.toFixed(1)} °C`,
          `${b.temperature.toFixed(1)} °C (flagged)`,
          `Lapse rate ${lapseCPerKm.toFixed(1)} °C/km > 11.5 °C/km threshold`,
          'flagged'
        );
      }
    }

    // Hydrostatic thickness check
    if (options.checkHydrostatic && dz > 100) {
      const tvMean = 0.5 * (
        virtualTemperatureK(a.pressure, a.temperature, a.dewpoint) +
        virtualTemperatureK(b.pressure, b.temperature, b.dewpoint)
      );
      const dzHydro = (RD * tvMean / G) * Math.log(a.pressure / b.pressure);
      const residual = Math.abs(dz - dzHydro);
      if (residual > Math.max(60, 0.04 * dzHydro)) {
        if (b.qcStatus === 'VALID') b.qcStatus = 'FLAGGED_HYDROSTATIC';
        flaggedCount++;
        b.qcNotes.push(`Hydrostatic residual ${residual.toFixed(0)} m`);
        pushAudit(
          b.rawIdx,
          b.pressure,
          'height',
          `${b.height} m`,
          `${b.height} m (flagged Δ=${residual.toFixed(0)} m)`,
          'Hypsometric thickness discrepancy > 60 m',
          'flagged'
        );
      }
    }
  }

  // Final derived quantities assembly
  const cleanedLevels: CleanedSoundingLevel[] = stage2.map((r, idx) => {
    const td = r.dewpoint;
    const rh = td !== null ? Math.round(relativeHumidity(r.temperature, td) * 10) / 10 : null;
    const mix = td !== null ? Math.round(mixingRatioFromDewpoint(r.pressure, td) * 100) / 100 : null;
    const theta = Math.round(potentialTemperatureK(r.pressure, r.temperature) * 10) / 10;
    const thetaE = td !== null ? Math.round(equivalentPotentialTempK(r.pressure, r.temperature, td) * 10) / 10 : null;
    const thetaV = Math.round(
      virtualTemperatureK(r.pressure, r.temperature, td) * Math.pow(1000.0 / r.pressure, 0.285714) * 10
    ) / 10;
    let uKt: number | null = null;
    let vKt: number | null = null;
    if (r.direction !== null && r.speed !== null) {
      const uv = windToUV(r.direction, r.speed);
      uKt = Math.round(uv.u * 10) / 10;
      vKt = Math.round(uv.v * 10) / 10;
    }

    return {
      index: idx,
      pressure: Math.round(r.pressure * 10) / 10,
      height: Math.round(r.height ?? 0),
      temperature: Math.round(r.temperature * 10) / 10,
      dewpoint: td !== null ? Math.round(td * 10) / 10 : null,
      rh,
      mixingRatio: mix,
      theta,
      thetaE,
      thetaV,
      direction: r.direction !== null ? Math.round(r.direction) : null,
      speedKt: r.speed !== null ? Math.round(r.speed * 10) / 10 : null,
      uKt,
      vKt,
      qcStatus: r.qcStatus,
      qcNote: r.qcNotes.length > 0 ? r.qcNotes.join('; ') : undefined,
    };
  });

  const rawCount = rawRows.length;
  const cleanCount = cleanedLevels.length;
  const passRatePct = rawCount > 0 ? Math.round(((cleanCount - flaggedCount) / rawCount) * 1000) / 10 : 100;

  return {
    cleanedLevels,
    auditLog,
    qcSummary: {
      rawCount,
      cleanCount,
      droppedCount,
      clippedCount,
      interpolatedCount,
      flaggedCount,
      passRatePct: Math.max(0, Math.min(100, passRatePct)),
    },
  };
}

export function buildSoundingProfile(params: {
  id?: string;
  station: string;
  timestampUtc: string;
  source: DataSourceType;
  rawRows: RawSoundingRow[];
  qcOptions?: QCOptions;
  parcelType?: ParcelType;
  latitude?: number;
  longitude?: number;
  elevationM?: number;
}): SoundingProfile {
  const meta = findStationMeta(params.station);
  const dt = new Date(params.timestampUtc);
  const year = Number.isNaN(dt.getTime()) ? 2024 : dt.getUTCFullYear();
  const month = Number.isNaN(dt.getTime()) ? 1 : dt.getUTCMonth() + 1;
  const hour = Number.isNaN(dt.getTime()) ? 12 : dt.getUTCHours();

  const elevationM = params.elevationM ?? meta.elevationM;
  const { cleanedLevels, auditLog, qcSummary } = cleanSoundingRows(
    params.rawRows,
    params.qcOptions ?? DEFAULT_QC_OPTIONS,
    elevationM
  );
  const { indices, parcelTrace } = analyzeThermodynamics(
    cleanedLevels,
    params.parcelType ?? 'SB'
  );

  return {
    id: params.id ?? `${meta.id}_${params.timestampUtc}_${params.source}`,
    station: meta.id,
    stationName: meta.name,
    latitude: params.latitude ?? meta.latitude,
    longitude: params.longitude ?? meta.longitude,
    elevationM,
    timestampUtc: params.timestampUtc,
    year,
    month,
    hour,
    source: params.source,
    rawRows: params.rawRows,
    cleanedLevels,
    auditLog,
    qcSummary,
    indices,
    parcelTrace,
  };
}

export function recomputeProfileWithOptions(
  profile: SoundingProfile,
  qcOptions: QCOptions,
  parcelType: ParcelType
): SoundingProfile {
  return buildSoundingProfile({
    id: profile.id,
    station: profile.station,
    timestampUtc: profile.timestampUtc,
    source: profile.source,
    rawRows: profile.rawRows,
    qcOptions,
    parcelType,
    latitude: profile.latitude,
    longitude: profile.longitude,
    elevationM: profile.elevationM,
  });
}

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return 0;
  const pos = (sorted.length - 1) * q;
  const base = Math.floor(pos);
  const rest = pos - base;
  if (sorted[base + 1] !== undefined) {
    return sorted[base] + rest * (sorted[base + 1] - sorted[base]);
  }
  return sorted[base];
}

const STANDARD_COMPOSITE_PRESSURES = [
  925, 850, 820, 775, 700, 650, 600, 550, 500, 450, 400, 350, 300, 250, 200, 150, 100,
];

/** Generate composite mean + P10/P90 atmospheric sounding profile from multiple soundings */
export function buildCompositeProfile(profiles: SoundingProfile[], label: string): CompositeProfile | null {
  if (profiles.length === 0) return null;

  const meanT: (number | null)[] = [];
  const p10T: (number | null)[] = [];
  const p90T: (number | null)[] = [];
  const meanTd: (number | null)[] = [];
  const p10Td: (number | null)[] = [];
  const p90Td: (number | null)[] = [];
  const meanUKt: (number | null)[] = [];
  const meanVKt: (number | null)[] = [];

  for (const targetP of STANDARD_COMPOSITE_PRESSURES) {
    const tVals: number[] = [];
    const tdVals: number[] = [];
    const uVals: number[] = [];
    const vVals: number[] = [];

    for (const prof of profiles) {
      const lvls = prof.cleanedLevels;
      if (lvls.length < 2) continue;
      if (targetP > lvls[0].pressure + 2 || targetP < lvls[lvls.length - 1].pressure - 2) continue;
      // Find bracketing levels
      for (let i = 0; i < lvls.length - 1; i++) {
        const a = lvls[i];
        const b = lvls[i + 1];
        if (a.pressure >= targetP && b.pressure <= targetP) {
          const frac = a.pressure === b.pressure ? 0 : Math.log(a.pressure / targetP) / Math.log(a.pressure / b.pressure);
          tVals.push(a.temperature + frac * (b.temperature - a.temperature));
          if (a.dewpoint !== null && b.dewpoint !== null) {
            tdVals.push(a.dewpoint + frac * (b.dewpoint - a.dewpoint));
          }
          if (a.uKt !== null && b.uKt !== null && a.vKt !== null && b.vKt !== null) {
            uVals.push(a.uKt + frac * (b.uKt - a.uKt));
            vVals.push(a.vKt + frac * (b.vKt - a.vKt));
          }
          break;
        }
      }
    }

    if (tVals.length > 0) {
      tVals.sort((x, y) => x - y);
      meanT.push(Math.round((tVals.reduce((s, v) => s + v, 0) / tVals.length) * 10) / 10);
      p10T.push(Math.round(quantile(tVals, 0.1) * 10) / 10);
      p90T.push(Math.round(quantile(tVals, 0.9) * 10) / 10);
    } else {
      meanT.push(null);
      p10T.push(null);
      p90T.push(null);
    }

    if (tdVals.length > 0) {
      tdVals.sort((x, y) => x - y);
      meanTd.push(Math.round((tdVals.reduce((s, v) => s + v, 0) / tdVals.length) * 10) / 10);
      p10Td.push(Math.round(quantile(tdVals, 0.1) * 10) / 10);
      p90Td.push(Math.round(quantile(tdVals, 0.9) * 10) / 10);
    } else {
      meanTd.push(null);
      p10Td.push(null);
      p90Td.push(null);
    }

    meanUKt.push(uVals.length > 0 ? Math.round((uVals.reduce((s, v) => s + v, 0) / uVals.length) * 10) / 10 : null);
    meanVKt.push(vVals.length > 0 ? Math.round((vVals.reduce((s, v) => s + v, 0) / vVals.length) * 10) / 10 : null);
  }

  const meanCape = Math.round(profiles.reduce((s, p) => s + p.indices.cape, 0) / profiles.length);
  const meanPwat = Math.round((profiles.reduce((s, p) => s + p.indices.pwatMm, 0) / profiles.length) * 10) / 10;
  const frzList = profiles.map((p) => p.indices.freezingLevelM).filter((v): v is number => v !== null);
  const meanFreezingM = frzList.length > 0 ? Math.round(frzList.reduce((s, v) => s + v, 0) / frzList.length) : null;

  return {
    label,
    count: profiles.length,
    pressures: STANDARD_COMPOSITE_PRESSURES,
    meanT,
    p10T,
    p90T,
    meanTd,
    p10Td,
    p90Td,
    meanUKt,
    meanVKt,
    meanCape,
    meanPwat,
    meanFreezingM,
  };
}
