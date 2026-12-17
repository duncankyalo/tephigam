import type {
  CleanedSoundingLevel,
  ParcelPoint,
  ParcelType,
  ThermodynamicIndices,
} from '../types/sounding';

// Physical constants (WMO / Bolton 1980)
export const RD = 287.058; // J/(kg*K) dry air gas constant
export const RV = 461.5; // J/(kg*K) water vapor gas constant
export const CP = 1004.7; // J/(kg*K) specific heat dry air at constant pressure
export const KAPPA = RD / CP; // ~0.285714
export const G = 9.80665; // m/s^2
export const EPSILON = RD / RV; // 0.62198
export const LV0 = 2.501e6; // J/kg latent heat of vaporization at 0 C
export const KELVIN_OFFSET = 273.15;

export function cToK(tC: number): number {
  return tC + KELVIN_OFFSET;
}

export function kToC(tK: number): number {
  return tK - KELVIN_OFFSET;
}

/** Saturation vapor pressure (hPa) over liquid water (Bolton 1980) */
export function saturationVaporPressure(tC: number): number {
  return 6.112 * Math.exp((17.67 * tC) / (tC + 243.5));
}

/** Saturation mixing ratio (g/kg) */
export function saturationMixingRatioGkg(pHpa: number, tC: number): number {
  const es = saturationVaporPressure(tC);
  if (pHpa <= es + 0.1) return 100.0;
  return (EPSILON * es) / (pHpa - es) * 1000.0;
}

/** Mixing ratio (g/kg) from pressure (hPa) and dewpoint (C) */
export function mixingRatioFromDewpoint(pHpa: number, tdC: number): number {
  return saturationMixingRatioGkg(pHpa, tdC);
}

/** Dewpoint (C) from pressure (hPa) and mixing ratio (g/kg) */
export function dewpointFromMixingRatio(pHpa: number, wGkg: number): number {
  const w = Math.max(wGkg / 1000.0, 1e-7);
  const e = (w * pHpa) / (EPSILON + w);
  const lnRatio = Math.log(Math.max(e, 1e-5) / 6.112);
  return (243.5 * lnRatio) / (17.67 - lnRatio);
}

/** Relative humidity (%) from T (C) and Td (C) */
export function relativeHumidity(tC: number, tdC: number): number {
  const es = saturationVaporPressure(tC);
  const e = saturationVaporPressure(tdC);
  return Math.max(0, Math.min(100, (e / es) * 100));
}

/** Potential temperature theta (K) */
export function potentialTemperatureK(pHpa: number, tC: number): number {
  return cToK(tC) * Math.pow(1000.0 / pHpa, KAPPA);
}

/** Temperature (C) from pressure (hPa) and potential temperature (K) */
export function tempCFromTheta(pHpa: number, thetaK: number): number {
  return kToC(thetaK * Math.pow(pHpa / 1000.0, KAPPA));
}

/** Virtual temperature (K) given T (C), p (hPa), and optional Td (C) */
export function virtualTemperatureK(pHpa: number, tC: number, tdC: number | null): number {
  const tK = cToK(tC);
  if (tdC === null) return tK;
  const w = mixingRatioFromDewpoint(pHpa, tdC) / 1000.0;
  return tK * ((1 + w / EPSILON) / (1 + w));
}

/** LCL temperature (K) via Bolton (1980) eq. 15 */
export function lclTemperatureK(tC: number, tdC: number): number {
  const tK = cToK(tC);
  const tdK = cToK(tdC);
  return 1.0 / (1.0 / (tdK - 56.0) + Math.log(tK / tdK) / 800.0) + 56.0;
}

/** Equivalent potential temperature (K) via Bolton (1980) eq. 39 */
export function equivalentPotentialTempK(pHpa: number, tC: number, tdC: number): number {
  const tK = cToK(tC);
  const w = mixingRatioFromDewpoint(pHpa, tdC) / 1000.0; // kg/kg
  const tl = lclTemperatureK(tC, tdC);
  const thetaDl = tK * Math.pow(1000.0 / (pHpa - saturationVaporPressure(tdC)), KAPPA) * Math.pow(tK / tl, 0.28 * w);
  return thetaDl * Math.exp((3036.0 / tl - 1.78) * w * (1.0 + 0.448 * w));
}

/**
 * Pseudo-adiabatic lapse rate dT/dP (K / hPa) along a saturated adiabat.
 * Positive as pressure decreases? dT/dP > 0 because T decreases as P decreases.
 */
export function moistAdiabaticDtDp(pHpa: number, tC: number): number {
  const tK = cToK(tC);
  const es = saturationVaporPressure(tC);
  const pSafe = Math.max(pHpa, es + 5.0);
  const ws = (EPSILON * es) / (pSafe - es);
  const lv = LV0 - 2370.0 * tC;
  const numerator = (RD * tK + lv * ws) / pSafe;
  const denominator = CP + (lv * lv * ws * EPSILON) / (RD * tK * tK);
  return numerator / denominator;
}

/** Integrate saturated adiabat from (pStart, tStartC) to pEnd using RK4 */
export function stepMoistAdiabat(pStart: number, tStartC: number, pEnd: number, stepSizeHpa = 2.5): number {
  let p = pStart;
  let t = tStartC;
  const dir = pEnd < pStart ? -1 : 1;
  const total = Math.abs(pEnd - pStart);
  const steps = Math.max(1, Math.ceil(total / stepSizeHpa));
  const dp = (dir * total) / steps;

  for (let i = 0; i < steps; i++) {
    const k1 = moistAdiabaticDtDp(p, t);
    const k2 = moistAdiabaticDtDp(p + 0.5 * dp, t + 0.5 * dp * k1);
    const k3 = moistAdiabaticDtDp(p + 0.5 * dp, t + 0.5 * dp * k2);
    const k4 = moistAdiabaticDtDp(p + dp, t + dp * k3);
    t += (dp / 6.0) * (k1 + 2 * k2 + 2 * k3 + k4);
    p += dp;
  }
  return t;
}

/** Trace a saturated adiabat curve from 1050 hPa (or startP) up to topP */
export function traceMoistAdiabatCurve(thetaWC: number, topP = 150, bottomP = 1050): { p: number; t: number }[] {
  const pts: { p: number; t: number }[] = [];
  // At 1000 hPa, wet-bulb potential temperature equals temperature on the moist adiabat
  const t1000 = thetaWC;
  // Integrate down from 1000 to bottomP if needed
  const tBottom = bottomP > 1000 ? stepMoistAdiabat(1000, t1000, bottomP, 2) : t1000;
  let p = bottomP > 1000 ? bottomP : 1000;
  let t = bottomP > 1000 ? tBottom : t1000;
  pts.push({ p, t });

  const pressures = [1025, 1000, 975, 950, 925, 900, 850, 800, 750, 700, 650, 600, 550, 500, 450, 400, 350, 300, 250, 200, 175, 150, 125, 100];
  for (const targetP of pressures) {
    if (targetP >= p || targetP < topP) continue;
    t = stepMoistAdiabat(p, t, targetP, 2.5);
    p = targetP;
    pts.push({ p, t });
  }
  return pts;
}

/** Interpolate value in log-pressure space from cleaned sounding levels */
export function interpAtPressure(
  levels: CleanedSoundingLevel[],
  targetP: number,
  getter: (lvl: CleanedSoundingLevel) => number | null
): number | null {
  if (levels.length === 0) return null;
  if (targetP > levels[0].pressure || targetP < levels[levels.length - 1].pressure) {
    return null;
  }
  for (let i = 0; i < levels.length - 1; i++) {
    const l1 = levels[i];
    const l2 = levels[i + 1];
    if (l1.pressure >= targetP && l2.pressure <= targetP) {
      const v1 = getter(l1);
      const v2 = getter(l2);
      if (v1 === null && v2 === null) return null;
      if (v1 === null) return v2;
      if (v2 === null) return v1;
      if (Math.abs(l1.pressure - l2.pressure) < 1e-6) return v1;
      const frac = Math.log(l1.pressure / targetP) / Math.log(l1.pressure / l2.pressure);
      return v1 + frac * (v2 - v1);
    }
  }
  return null;
}

/** Interpolate value by altitude (m MSL) */
export function interpAtHeight(
  levels: CleanedSoundingLevel[],
  targetZ: number,
  getter: (lvl: CleanedSoundingLevel) => number | null
): number | null {
  if (levels.length === 0) return null;
  if (targetZ < levels[0].height || targetZ > levels[levels.length - 1].height) {
    return null;
  }
  for (let i = 0; i < levels.length - 1; i++) {
    const l1 = levels[i];
    const l2 = levels[i + 1];
    if (l1.height <= targetZ && l2.height >= targetZ) {
      const v1 = getter(l1);
      const v2 = getter(l2);
      if (v1 === null || v2 === null) return v1 ?? v2;
      const dz = l2.height - l1.height;
      if (dz <= 0) return v1;
      const frac = (targetZ - l1.height) / dz;
      return v1 + frac * (v2 - v1);
    }
  }
  return null;
}

/** Find LCL pressure & temp for a starting parcel (p0, t0C, td0C) */
export function computeParcelLCL(p0: number, t0C: number, td0C: number): { pLcl: number; tLclC: number } {
  if (td0C >= t0C) {
    return { pLcl: p0, tLclC: t0C };
  }
  const tlK = lclTemperatureK(t0C, td0C);
  const t0K = cToK(t0C);
  const pLcl = p0 * Math.pow(tlK / t0K, 1.0 / KAPPA);
  return { pLcl, tLclC: kToC(tlK) };
}

/** Compute full parcel trajectory and thermodynamic indices */
export function analyzeThermodynamics(
  levels: CleanedSoundingLevel[],
  parcelType: ParcelType = 'SB'
): { indices: ThermodynamicIndices; parcelTrace: ParcelPoint[] } {
  if (levels.length < 3) {
    return {
      indices: {
        parcelType,
        surfacePressure: levels[0]?.pressure ?? 0,
        surfaceHeight: levels[0]?.height ?? 0,
        surfaceTemp: levels[0]?.temperature ?? 0,
        surfaceDewpoint: levels[0]?.dewpoint ?? null,
        lclP: null,
        lclZ: null,
        lclT: null,
        lfcP: null,
        lfcZ: null,
        elP: null,
        elZ: null,
        cape: 0,
        cin: 0,
        liftedIndex: null,
        kIndex: null,
        totalTotals: null,
        showalterIndex: null,
        pwatMm: 0,
        freezingLevelM: null,
        freezingLevelP: null,
        tropopauseP: null,
        tropopauseT: null,
        tropopauseZ: null,
        bulkShear06Kt: null,
        srh03: null,
      },
      parcelTrace: [],
    };
  }

  const sfc = levels[0];
  let pStart = sfc.pressure;
  let tStart = sfc.temperature;
  let tdStart = sfc.dewpoint ?? sfc.temperature - 5;

  if (parcelType === 'ML100') {
    const topMlP = Math.max(sfc.pressure - 100, levels[levels.length - 1].pressure);
    const mlLevels = levels.filter((l) => l.pressure >= topMlP);
    if (mlLevels.length >= 2) {
      let sumT = 0;
      let sumTd = 0;
      let tdCnt = 0;
      for (const l of mlLevels) {
        sumT += potentialTemperatureK(l.pressure, l.temperature);
        if (l.dewpoint !== null) {
          sumTd += mixingRatioFromDewpoint(l.pressure, l.dewpoint);
          tdCnt++;
        }
      }
      const meanTheta = sumT / mlLevels.length;
      const meanW = tdCnt > 0 ? sumTd / tdCnt : mixingRatioFromDewpoint(pStart, tdStart);
      tStart = tempCFromTheta(pStart, meanTheta);
      tdStart = Math.min(tStart, dewpointFromMixingRatio(pStart, meanW));
    }
  } else if (parcelType === 'MU') {
    // Most unstable parcel in lowest 300 hPa
    const minMuP = sfc.pressure - 300;
    let bestThetaE = -Infinity;
    for (const l of levels) {
      if (l.pressure < minMuP) break;
      if (l.dewpoint !== null) {
        const te = equivalentPotentialTempK(l.pressure, l.temperature, l.dewpoint);
        if (te > bestThetaE) {
          bestThetaE = te;
          pStart = l.pressure;
          tStart = l.temperature;
          tdStart = l.dewpoint;
        }
      }
    }
  }

  const { pLcl, tLclC } = computeParcelLCL(pStart, tStart, tdStart);
  const thetaStart = potentialTemperatureK(pStart, tStart);
  const wStart = mixingRatioFromDewpoint(pStart, tdStart);

  // Build dense parcel profile from pStart to top of sounding (or 100 hPa)
  const pTop = Math.max(100, levels[levels.length - 1].pressure);
  const densePressures: number[] = [];
  for (let p = pStart; p >= pTop; p -= 5) {
    densePressures.push(p);
  }
  if (densePressures[densePressures.length - 1] !== pTop) {
    densePressures.push(pTop);
  }
  // Ensure pLcl is included cleanly
  if (pLcl < pStart && pLcl > pTop) {
    densePressures.push(pLcl);
    densePressures.sort((a, b) => b - a);
  }

  const parcelTrace: ParcelPoint[] = [];
  let prevMoistP = pLcl;
  let prevMoistT = tLclC;

  for (const p of densePressures) {
    const tEnv = interpAtPressure(levels, p, (l) => l.temperature);
    if (tEnv === null) continue;
    const tdEnv = interpAtPressure(levels, p, (l) => l.dewpoint);

    let tParcel: number;
    let tdParcel: number;
    if (p >= pLcl) {
      // Dry adiabatic ascent
      tParcel = tempCFromTheta(p, thetaStart);
      tdParcel = Math.min(tParcel, dewpointFromMixingRatio(p, wStart));
    } else {
      // Moist adiabatic ascent
      tParcel = stepMoistAdiabat(prevMoistP, prevMoistT, p, 2.5);
      prevMoistP = p;
      prevMoistT = tParcel;
      tdParcel = tParcel;
    }

    const tvEnv = virtualTemperatureK(p, tEnv, tdEnv);
    const tvParcel = virtualTemperatureK(p, tParcel, tdParcel);

    parcelTrace.push({
      pressure: p,
      tEnv,
      tdEnv,
      tParcel,
      tvEnv,
      tvParcel,
    });
  }

  // Integrate CAPE / CIN, find LFC and EL
  let cape = 0;
  let cin = 0;
  let lfcP: number | null = null;
  let elP: number | null = null;
  let foundPositive = false;

  for (let i = 0; i < parcelTrace.length - 1; i++) {
    const a = parcelTrace[i];
    const b = parcelTrace[i + 1];
    const dTvA = a.tvParcel - a.tvEnv;
    const dTvB = b.tvParcel - b.tvEnv;
    const meanDTv = 0.5 * (dTvA + dTvB);
    const dLnP = Math.log(a.pressure / b.pressure);
    const energy = RD * meanDTv * dLnP;

    // Track LFC crossing (negative -> positive above LCL)
    if (a.pressure <= pLcl + 10) {
      if (dTvA <= 0 && dTvB > 0 && lfcP === null) {
        const frac = -dTvA / (dTvB - dTvA);
        lfcP = a.pressure * Math.pow(b.pressure / a.pressure, frac);
      } else if (dTvA > 0 && lfcP === null) {
        lfcP = a.pressure;
      }
      if (dTvA > 0 && dTvB <= 0 && foundPositive) {
        const frac = dTvA / (dTvA - dTvB);
        elP = a.pressure * Math.pow(b.pressure / a.pressure, frac);
      }
    }

    if (energy > 0) {
      cape += energy;
      foundPositive = true;
    } else if (!foundPositive || a.pressure > (lfcP ?? 0)) {
      cin += energy; // negative
    }
  }

  if (foundPositive && elP === null) {
    elP = parcelTrace[parcelTrace.length - 1].pressure;
  }

  const lclZ = interpAtPressure(levels, pLcl, (l) => l.height);
  const lfcZ = lfcP !== null ? interpAtPressure(levels, lfcP, (l) => l.height) : null;
  const elZ = elP !== null ? interpAtPressure(levels, elP, (l) => l.height) : null;

  // Lifted Index (500 hPa)
  const pt500 = parcelTrace.find((pt) => Math.abs(pt.pressure - 500) <= 2.6);
  const tEnv500 = interpAtPressure(levels, 500, (l) => l.temperature);
  const liftedIndex = pt500 && tEnv500 !== null ? tEnv500 - pt500.tParcel : null;

  // Note for high-altitude stations like Nairobi (~820 hPa surface):
  // If 850 hPa is below surface, use the surface (or lowest level >= 800 hPa) for K-Index / TT base
  const baseP = sfc.pressure >= 850 ? 850 : sfc.pressure;
  const tBase = interpAtPressure(levels, baseP, (l) => l.temperature) ?? sfc.temperature;
  const tdBase = interpAtPressure(levels, baseP, (l) => l.dewpoint) ?? sfc.dewpoint;
  const t700 = interpAtPressure(levels, 700, (l) => l.temperature);
  const td700 = interpAtPressure(levels, 700, (l) => l.dewpoint);
  const t500 = tEnv500;

  let kIndex: number | null = null;
  if (tdBase !== null && t700 !== null && td700 !== null && t500 !== null) {
    kIndex = tBase - t500 + tdBase - (t700 - td700);
  }

  let totalTotals: number | null = null;
  if (tdBase !== null && t500 !== null) {
    totalTotals = tBase + tdBase - 2 * t500;
  }

  // Showalter Index (lift 850 or base parcel to 500 hPa)
  let showalterIndex: number | null = null;
  if (tdBase !== null && t500 !== null) {
    const { pLcl: pLclBase, tLclC: tLclBase } = computeParcelLCL(baseP, tBase, tdBase);
    let tParcel500: number;
    if (pLclBase <= 500) {
      tParcel500 = tempCFromTheta(500, potentialTemperatureK(baseP, tBase));
    } else {
      tParcel500 = stepMoistAdiabat(pLclBase, tLclBase, 500, 2.5);
    }
    showalterIndex = t500 - tParcel500;
  }

  // Precipitable Water (mm) = (1 / (rho_w * g)) * integral(q dP)
  // With P in hPa (100 Pa) and w in kg/kg: PWAT (mm) = (100 / 9.80665) * sum(meanW * dP)
  let pwatMm = 0;
  for (let i = 0; i < levels.length - 1; i++) {
    const l1 = levels[i];
    const l2 = levels[i + 1];
    if (l1.mixingRatio !== null && l2.mixingRatio !== null) {
      const meanW = 0.5 * (l1.mixingRatio + l2.mixingRatio) / 1000.0; // kg/kg
      const dP = l1.pressure - l2.pressure;
      if (dP > 0) {
        pwatMm += (100.0 / G) * meanW * dP;
      }
    }
  }

  // Freezing level (first crossing below 0 C)
  let freezingLevelM: number | null = null;
  let freezingLevelP: number | null = null;
  for (let i = 0; i < levels.length - 1; i++) {
    const l1 = levels[i];
    const l2 = levels[i + 1];
    if (l1.temperature >= 0 && l2.temperature < 0) {
      const frac = l1.temperature / (l1.temperature - l2.temperature);
      freezingLevelM = l1.height + frac * (l2.height - l1.height);
      freezingLevelP = l1.pressure * Math.pow(l2.pressure / l1.pressure, frac);
      break;
    }
  }

  // WMO Thermal Tropopause: lowest level <= 500 hPa where lapse rate <= 2 C/km
  // and average lapse rate in the next 2 km layer stays <= 2 C/km
  let tropopauseP: number | null = null;
  let tropopauseT: number | null = null;
  let tropopauseZ: number | null = null;
  for (let i = 0; i < levels.length - 1; i++) {
    const l = levels[i];
    if (l.pressure > 500 || l.pressure < 70) continue;
    const next = levels[i + 1];
    const dzKm = (next.height - l.height) / 1000.0;
    if (dzKm <= 0.05) continue;
    const lapse = (l.temperature - next.temperature) / dzKm; // -dT/dz in C/km
    if (lapse <= 2.0) {
      // Check 2 km above
      const t2km = interpAtHeight(levels, l.height + 2000, (x) => x.temperature);
      if (t2km !== null) {
        const avgLapse = (l.temperature - t2km) / 2.0;
        if (avgLapse <= 2.0) {
          tropopauseP = l.pressure;
          tropopauseT = l.temperature;
          tropopauseZ = l.height;
          break;
        }
      }
    }
  }

  // 0-6 km AGL Bulk Wind Shear (kt)
  let bulkShear06Kt: number | null = null;
  const u0 = sfc.uKt;
  const v0 = sfc.vKt;
  const u6 = interpAtHeight(levels, sfc.height + 6000, (l) => l.uKt);
  const v6 = interpAtHeight(levels, sfc.height + 6000, (l) => l.vKt);
  if (u0 !== null && v0 !== null && u6 !== null && v6 !== null) {
    bulkShear06Kt = Math.hypot(u6 - u0, v6 - v0);
  }

  // 0-3 km Storm Relative Helicity (m^2/s^2) using Bunkers right-mover approximation
  let srh03: number | null = null;
  const windLevels3km = levels.filter(
    (l) => l.height <= sfc.height + 3000 && l.uKt !== null && l.vKt !== null
  );
  if (windLevels3km.length >= 3 && u0 !== null && v0 !== null && u6 !== null && v6 !== null) {
    const ktToMs = 0.514444;
    const meanU6 = ((u0 + u6) * 0.5) * ktToMs;
    const meanV6 = ((v0 + v6) * 0.5) * ktToMs;
    const du = (u6 - u0) * ktToMs;
    const dv = (v6 - v0) * ktToMs;
    const mag = Math.hypot(du, dv) || 1;
    // Bunkers 7.5 m/s perpendicular right deviation (Southern/Equatorial note: standard formula for reference)
    const cx = meanU6 + (7.5 * dv) / mag;
    const cy = meanV6 - (7.5 * du) / mag;
    let sum = 0;
    for (let i = 0; i < windLevels3km.length - 1; i++) {
      const l1 = windLevels3km[i];
      const l2 = windLevels3km[i + 1];
      const u1 = (l1.uKt ?? 0) * ktToMs - cx;
      const v1 = (l1.vKt ?? 0) * ktToMs - cy;
      const u2 = (l2.uKt ?? 0) * ktToMs - cx;
      const v2 = (l2.vKt ?? 0) * ktToMs - cy;
      sum += u2 * v1 - u1 * v2;
    }
    srh03 = Math.round(sum);
  }

  return {
    indices: {
      parcelType,
      surfacePressure: sfc.pressure,
      surfaceHeight: sfc.height,
      surfaceTemp: sfc.temperature,
      surfaceDewpoint: sfc.dewpoint,
      lclP: Math.round(pLcl * 10) / 10,
      lclZ: lclZ !== null ? Math.round(lclZ) : null,
      lclT: Math.round(tLclC * 10) / 10,
      lfcP: lfcP !== null ? Math.round(lfcP * 10) / 10 : null,
      lfcZ: lfcZ !== null ? Math.round(lfcZ) : null,
      elP: elP !== null ? Math.round(elP * 10) / 10 : null,
      elZ: elZ !== null ? Math.round(elZ) : null,
      cape: Math.round(cape),
      cin: Math.round(cin),
      liftedIndex: liftedIndex !== null ? Math.round(liftedIndex * 10) / 10 : null,
      kIndex: kIndex !== null ? Math.round(kIndex * 10) / 10 : null,
      totalTotals: totalTotals !== null ? Math.round(totalTotals * 10) / 10 : null,
      showalterIndex: showalterIndex !== null ? Math.round(showalterIndex * 10) / 10 : null,
      pwatMm: Math.round(pwatMm * 10) / 10,
      freezingLevelM: freezingLevelM !== null ? Math.round(freezingLevelM) : null,
      freezingLevelP: freezingLevelP !== null ? Math.round(freezingLevelP * 10) / 10 : null,
      tropopauseP: tropopauseP !== null ? Math.round(tropopauseP * 10) / 10 : null,
      tropopauseT: tropopauseT !== null ? Math.round(tropopauseT * 10) / 10 : null,
      tropopauseZ: tropopauseZ !== null ? Math.round(tropopauseZ) : null,
      bulkShear06Kt: bulkShear06Kt !== null ? Math.round(bulkShear06Kt * 10) / 10 : null,
      srh03,
    },
    parcelTrace,
  };
}
