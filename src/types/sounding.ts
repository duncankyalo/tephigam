export type DataSourceType = 'Wyoming' | 'IEM' | 'IGRAv2' | 'SiphonCSV' | 'Reference';

export type QCStatus =
  | 'VALID'
  | 'CLIPPED_SUPERSAT'
  | 'INTERPOLATED'
  | 'DROPPED_NON_MONOTONIC'
  | 'DROPPED_DUPLICATE'
  | 'DROPPED_BOUNDS'
  | 'FLAGGED_SUPERADIABATIC'
  | 'FLAGGED_HYDROSTATIC';

export interface RawSoundingRow {
  pressure: number | null; // hPa
  height: number | null; // m MSL
  temperature: number | null; // deg C
  dewpoint: number | null; // deg C
  direction: number | null; // degrees (0-360)
  speed: number | null; // knots
  u_wind?: number | null; // knots
  v_wind?: number | null; // knots
}

export interface CleanedSoundingLevel {
  index: number;
  pressure: number; // hPa
  height: number; // m MSL
  temperature: number; // deg C
  dewpoint: number | null; // deg C
  rh: number | null; // %
  mixingRatio: number | null; // g/kg
  theta: number; // K
  thetaE: number | null; // K
  thetaV: number; // K
  direction: number | null; // deg
  speedKt: number | null; // kt
  uKt: number | null; // kt
  vKt: number | null; // kt
  qcStatus: QCStatus;
  qcNote?: string;
}

export interface QCAuditEntry {
  id: string;
  rowIndex: number;
  pressure: number | null;
  field: string;
  originalValue: string;
  cleanedValue: string;
  rule: string;
  action: 'clipped' | 'interpolated' | 'dropped' | 'flagged' | 'repaired';
}

export interface QCOptions {
  clipSupersaturation: boolean;
  enforceMonotonicPressure: boolean;
  removeDuplicateLevels: boolean;
  checkPhysicalBounds: boolean;
  flagSuperadiabatic: boolean;
  checkHydrostatic: boolean;
  interpolateMissingFields: boolean;
  maxInterpolateGapHpa: number;
}

export type ParcelType = 'SB' | 'ML100' | 'MU';

export interface ParcelPoint {
  pressure: number;
  tEnv: number;
  tdEnv: number | null;
  tParcel: number;
  tvEnv: number;
  tvParcel: number;
}

export interface ThermodynamicIndices {
  parcelType: ParcelType;
  surfacePressure: number;
  surfaceHeight: number;
  surfaceTemp: number;
  surfaceDewpoint: number | null;
  lclP: number | null;
  lclZ: number | null;
  lclT: number | null;
  lfcP: number | null;
  lfcZ: number | null;
  elP: number | null;
  elZ: number | null;
  cape: number; // J/kg
  cin: number; // J/kg (negative or 0)
  liftedIndex: number | null; // deg C
  kIndex: number | null; // deg C
  totalTotals: number | null; // deg C
  showalterIndex: number | null; // deg C
  pwatMm: number; // mm
  freezingLevelM: number | null; // m MSL
  freezingLevelP: number | null; // hPa
  tropopauseP: number | null; // hPa
  tropopauseT: number | null; // deg C
  tropopauseZ: number | null; // m MSL
  bulkShear06Kt: number | null; // knots
  srh03: number | null; // m^2/s^2
}

export interface QCSummary {
  rawCount: number;
  cleanCount: number;
  droppedCount: number;
  clippedCount: number;
  interpolatedCount: number;
  flaggedCount: number;
  passRatePct: number;
}

export interface SoundingProfile {
  id: string;
  station: string;
  stationName: string;
  latitude: number;
  longitude: number;
  elevationM: number;
  timestampUtc: string; // ISO YYYY-MM-DDTHH:00:00Z
  year: number;
  month: number;
  hour: number;
  source: DataSourceType;
  rawRows: RawSoundingRow[];
  cleanedLevels: CleanedSoundingLevel[];
  auditLog: QCAuditEntry[];
  qcSummary: QCSummary;
  indices: ThermodynamicIndices;
  parcelTrace: ParcelPoint[];
}

export interface CompositeProfile {
  label: string;
  count: number;
  pressures: number[];
  meanT: (number | null)[];
  p10T: (number | null)[];
  p90T: (number | null)[];
  meanTd: (number | null)[];
  p10Td: (number | null)[];
  p90Td: (number | null)[];
  meanUKt: (number | null)[];
  meanVKt: (number | null)[];
  meanCape: number;
  meanPwat: number;
  meanFreezingM: number | null;
}

export interface StationMeta {
  id: string;
  igraId: string;
  name: string;
  country: string;
  latitude: number;
  longitude: number;
  elevationM: number;
  region: string;
}
