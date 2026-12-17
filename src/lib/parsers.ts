import JSZip from 'jszip';
import type {
  DataSourceType,
  ParcelType,
  QCOptions,
  RawSoundingRow,
  SoundingProfile,
} from '../types/sounding';
import { buildSoundingProfile, DEFAULT_QC_OPTIONS } from './cleaning';

function parseNum(val: string | undefined | null): number | null {
  if (val === undefined || val === null) return null;
  const trimmed = val.trim();
  if (
    trimmed === '' ||
    trimmed === 'NaN' ||
    trimmed === 'nan' ||
    trimmed === 'None' ||
    trimmed === 'null' ||
    trimmed === '-9999' ||
    trimmed === '-8888' ||
    trimmed === '9999' ||
    trimmed === '-9999.0'
  ) {
    return null;
  }
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : null;
}

/**
 * Parse Siphon CSV output (`sounding_63741_2024.csv` or combined CSVs)
 * Columns supported: pressure, height, temperature, dewpoint, direction, speed, u_wind, v_wind, sounding_time, source
 */
export function parseSiphonCSV(
  csvText: string,
  defaultStation = '63741',
  qcOptions: QCOptions = DEFAULT_QC_OPTIONS,
  parcelType: ParcelType = 'SB'
): SoundingProfile[] {
  const lines = csvText.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) return [];

  const headers = lines[0].split(',').map((h) => h.trim().toLowerCase());
  const idx = {
    pressure: headers.findIndex((h) => h === 'pressure' || h === 'pres'),
    height: headers.findIndex((h) => h === 'height' || h === 'hght' || h === 'gph'),
    temperature: headers.findIndex((h) => h === 'temperature' || h === 'temp' || h === 'tmpc'),
    dewpoint: headers.findIndex((h) => h === 'dewpoint' || h === 'dwpt' || h === 'dwpc'),
    direction: headers.findIndex((h) => h === 'direction' || h === 'drct' || h === 'wdir'),
    speed: headers.findIndex((h) => h === 'speed' || h === 'sknt' || h === 'wspd'),
    u_wind: headers.findIndex((h) => h === 'u_wind' || h === 'u'),
    v_wind: headers.findIndex((h) => h === 'v_wind' || h === 'v'),
    time: headers.findIndex((h) => h === 'sounding_time' || h === 'time' || h === 'valid' || h === 'date'),
    source: headers.findIndex((h) => h === 'source'),
    station: headers.findIndex((h) => h === 'station' || h === 'stnm'),
  };

  if (idx.pressure === -1 || idx.temperature === -1) {
    throw new Error('CSV must include pressure and temperature columns.');
  }

  const groups = new Map<
    string,
    { station: string; source: DataSourceType; rows: RawSoundingRow[] }
  >();

  for (let i = 1; i < lines.length; i++) {
    const cols = lines[i].split(',');
    if (cols.length < 2) continue;

    const rawTime = idx.time >= 0 ? cols[idx.time]?.trim() : '';
    let isoTime = '2024-01-15T12:00:00Z';
    if (rawTime) {
      const normalized = rawTime.includes('T')
        ? rawTime
        : rawTime.replace(' ', 'T');
      const d = new Date(normalized.endsWith('Z') ? normalized : `${normalized}Z`);
      if (!Number.isNaN(d.getTime())) {
        isoTime = d.toISOString().replace('.000Z', 'Z');
      }
    }

    const stn = idx.station >= 0 && cols[idx.station]?.trim() ? cols[idx.station].trim() : defaultStation;
    const rawSrc = idx.source >= 0 ? cols[idx.source]?.trim() : '';
    const source: DataSourceType =
      rawSrc === 'Wyoming' || rawSrc === 'IEM' || rawSrc === 'IGRAv2'
        ? rawSrc
        : 'SiphonCSV';

    const key = `${stn}|${isoTime}`;
    if (!groups.has(key)) {
      groups.set(key, { station: stn, source, rows: [] });
    }
    groups.get(key)!.rows.push({
      pressure: parseNum(cols[idx.pressure]),
      height: idx.height >= 0 ? parseNum(cols[idx.height]) : null,
      temperature: parseNum(cols[idx.temperature]),
      dewpoint: idx.dewpoint >= 0 ? parseNum(cols[idx.dewpoint]) : null,
      direction: idx.direction >= 0 ? parseNum(cols[idx.direction]) : null,
      speed: idx.speed >= 0 ? parseNum(cols[idx.speed]) : null,
      u_wind: idx.u_wind >= 0 ? parseNum(cols[idx.u_wind]) : null,
      v_wind: idx.v_wind >= 0 ? parseNum(cols[idx.v_wind]) : null,
    });
  }

  const profiles: SoundingProfile[] = [];
  for (const [key, grp] of groups.entries()) {
    const [, timestampUtc] = key.split('|');
    profiles.push(
      buildSoundingProfile({
        station: grp.station,
        timestampUtc,
        source: grp.source,
        rawRows: grp.rows,
        qcOptions,
        parcelType,
      })
    );
  }

  return profiles.sort((a, b) => a.timestampUtc.localeCompare(b.timestampUtc));
}

/**
 * Parse NOAA IGRA v2 raw text format (`KEM00063741-data.txt`)
 * Filters by startYear..endYear and selected UTC hours.
 */
export function parseIGRAv2Text(
  txt: string,
  options: {
    stationFallback?: string;
    startYear?: number;
    endYear?: number;
    hours?: number[];
    maxProfiles?: number;
    qcOptions?: QCOptions;
    parcelType?: ParcelType;
  } = {}
): SoundingProfile[] {
  const startYear = options.startYear ?? 2010;
  const endYear = options.endYear ?? 2026;
  const allowedHours = new Set(options.hours ?? [0, 12]);
  const maxProfiles = options.maxProfiles ?? 1200;

  const lines = txt.split(/\r?\n/);
  const profiles: SoundingProfile[] = [];

  let currentMeta: {
    station: string;
    timestampUtc: string;
    lat: number;
    lon: number;
    rows: RawSoundingRow[];
  } | null = null;

  const flushCurrent = () => {
    if (currentMeta && currentMeta.rows.length > 0) {
      profiles.push(
        buildSoundingProfile({
          station: currentMeta.station,
          timestampUtc: currentMeta.timestampUtc,
          source: 'IGRAv2',
          rawRows: currentMeta.rows,
          qcOptions: options.qcOptions ?? DEFAULT_QC_OPTIONS,
          parcelType: options.parcelType ?? 'SB',
          latitude: currentMeta.lat,
          longitude: currentMeta.lon,
        })
      );
    }
    currentMeta = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;

    if (line.startsWith('#')) {
      flushCurrent();
      if (profiles.length >= maxProfiles) break;

      const id = line.slice(1, 12).trim();
      const year = Number(line.slice(13, 17).trim());
      const month = Number(line.slice(18, 20).trim());
      const day = Number(line.slice(21, 23).trim());
      const hour = Number(line.slice(24, 26).trim());

      if (
        Number.isFinite(year) &&
        year >= startYear &&
        year <= endYear &&
        allowedHours.has(hour)
      ) {
        const latRaw = Number(line.slice(55, 62).trim());
        const lonRaw = Number(line.slice(63, 71).trim());
        const mm = String(month).padStart(2, '0');
        const dd = String(day).padStart(2, '0');
        const hh = String(hour).padStart(2, '0');
        const stn = id.length >= 11 ? id.slice(-5) : options.stationFallback ?? '63741';

        currentMeta = {
          station: stn,
          timestampUtc: `${year}-${mm}-${dd}T${hh}:00:00Z`,
          lat: Number.isFinite(latRaw) && latRaw > -99999 ? latRaw / 10000 : -1.3,
          lon: Number.isFinite(lonRaw) && lonRaw > -99999 ? lonRaw / 10000 : 36.75,
          rows: [],
        };
      }
      continue;
    }

    if (!currentMeta) continue;

    // IGRA v2 fixed-width data fields
    const pRaw = Number(line.slice(9, 15).trim());
    const gphRaw = Number(line.slice(16, 21).trim());
    const tRaw = Number(line.slice(22, 27).trim());
    const dpdpRaw = Number(line.slice(34, 39).trim());
    const wdirRaw = Number(line.slice(40, 45).trim());
    const wspdRaw = Number(line.slice(46, 51).trim());

    const isMissing = (n: number) => !Number.isFinite(n) || n <= -8888;
    const pressure = isMissing(pRaw) ? null : pRaw / 100.0; // Pa -> hPa
    const height = isMissing(gphRaw) ? null : gphRaw;
    const temperature = isMissing(tRaw) ? null : tRaw / 10.0;
    const dpdp = isMissing(dpdpRaw) ? null : dpdpRaw / 10.0;
    const dewpoint =
      temperature !== null && dpdp !== null ? Math.round((temperature - dpdp) * 10) / 10 : null;
    const direction = isMissing(wdirRaw) ? null : wdirRaw;
    const speed = isMissing(wspdRaw) ? null : Math.round((wspdRaw / 10.0) * 1.94384 * 10) / 10;

    if (pressure !== null || temperature !== null) {
      currentMeta.rows.push({
        pressure,
        height,
        temperature,
        dewpoint,
        direction,
        speed,
      });
    }
  }

  flushCurrent();
  return profiles.sort((a, b) => a.timestampUtc.localeCompare(b.timestampUtc));
}

/** Parse IGRA v2 .zip file in browser */
export async function parseIGRAv2ZipFile(
  fileBuffer: ArrayBuffer,
  options?: Parameters<typeof parseIGRAv2Text>[1]
): Promise<SoundingProfile[]> {
  const zip = await JSZip.loadAsync(fileBuffer);
  const txtEntry = Object.values(zip.files).find((f) => !f.dir && f.name.endsWith('.txt'));
  if (!txtEntry) {
    throw new Error('No IGRA v2 .txt data file found inside ZIP archive.');
  }
  const text = await txtEntry.async('string');
  return parseIGRAv2Text(text, options);
}

/** Parse Wyoming TEXT:LIST fixed-width table pasted or downloaded */
export function parseWyomingTextTable(text: string): RawSoundingRow[] {
  const lines = text.split(/\r?\n/);
  const rows: RawSoundingRow[] = [];
  let inTable = false;
  let dashedCount = 0;

  for (const line of lines) {
    if (/^\s*-{20,}\s*$/.test(line)) {
      dashedCount++;
      if (dashedCount === 2) {
        inTable = true;
      } else if (dashedCount >= 3) {
        break;
      }
      continue;
    }
    if (!inTable) continue;
    if (line.trim().length === 0) continue;

    // Wyoming TEXT:LIST uses 7-char fixed columns:
    // PRES(0-7) HGHT(7-14) TEMP(14-21) DWPT(21-28) RELH(28-35) MIXR(35-42) DRCT(42-49) SKNT(49-56)
    const p = parseNum(line.slice(0, 7));
    const h = parseNum(line.slice(7, 14));
    const t = parseNum(line.slice(14, 21));
    const td = parseNum(line.slice(21, 28));
    const dir = parseNum(line.slice(42, 49));
    const spd = parseNum(line.slice(49, 56));

    if (p !== null || t !== null) {
      rows.push({
        pressure: p,
        height: h,
        temperature: t,
        dewpoint: td,
        direction: dir,
        speed: spd,
      });
    }
  }
  return rows;
}

/** Export single cleaned sounding profile to Siphon-compatible CSV */
export function exportCleanedProfileCSV(profile: SoundingProfile): string {
  const header = [
    'pressure_hPa',
    'height_m',
    'temperature_C',
    'dewpoint_C',
    'relh_pct',
    'mixing_ratio_gkg',
    'theta_K',
    'theta_e_K',
    'direction_deg',
    'speed_kt',
    'u_wind_kt',
    'v_wind_kt',
    'qc_status',
    'qc_note',
    'sounding_time',
    'station',
    'source',
  ].join(',');

  const rows = profile.cleanedLevels.map((l) =>
    [
      l.pressure,
      l.height,
      l.temperature,
      l.dewpoint ?? '',
      l.rh ?? '',
      l.mixingRatio ?? '',
      l.theta,
      l.thetaE ?? '',
      l.direction ?? '',
      l.speedKt ?? '',
      l.uKt ?? '',
      l.vKt ?? '',
      l.qcStatus,
      `"${(l.qcNote ?? '').replace(/"/g, '""')}"`,
      profile.timestampUtc,
      profile.station,
      profile.source,
    ].join(',')
  );

  return [header, ...rows].join('\n');
}

/** Export combined multi-year cleaned CSV */
export function exportCombinedCleanedCSV(profiles: SoundingProfile[]): string {
  const header = [
    'station',
    'sounding_time',
    'source',
    'pressure_hPa',
    'height_m',
    'temperature_C',
    'dewpoint_C',
    'relh_pct',
    'mixing_ratio_gkg',
    'direction_deg',
    'speed_kt',
    'u_wind_kt',
    'v_wind_kt',
    'qc_status',
  ].join(',');

  const lines: string[] = [header];
  for (const prof of profiles) {
    for (const l of prof.cleanedLevels) {
      lines.push(
        [
          prof.station,
          prof.timestampUtc,
          prof.source,
          l.pressure,
          l.height,
          l.temperature,
          l.dewpoint ?? '',
          l.rh ?? '',
          l.mixingRatio ?? '',
          l.direction ?? '',
          l.speedKt ?? '',
          l.uKt ?? '',
          l.vKt ?? '',
          l.qcStatus,
        ].join(',')
      );
    }
  }
  return lines.join('\n');
}

/** Export thermodynamic summary indices CSV across 2010–2026 soundings */
export function exportIndicesSummaryCSV(profiles: SoundingProfile[]): string {
  const header = [
    'station',
    'sounding_time',
    'year',
    'month',
    'hour_utc',
    'source',
    'sfc_pressure_hPa',
    'sfc_temp_C',
    'sfc_dewpoint_C',
    'lcl_hPa',
    'lfc_hPa',
    'el_hPa',
    'cape_Jkg',
    'cin_Jkg',
    'lifted_index_C',
    'k_index_C',
    'total_totals_C',
    'showalter_index_C',
    'pwat_mm',
    'freezing_level_m',
    'tropopause_hPa',
    'bulk_shear_06_kt',
    'qc_pass_rate_pct',
    'clean_levels',
    'dropped_levels',
  ].join(',');

  const rows = profiles.map((p) =>
    [
      p.station,
      p.timestampUtc,
      p.year,
      p.month,
      p.hour,
      p.source,
      p.indices.surfacePressure,
      p.indices.surfaceTemp,
      p.indices.surfaceDewpoint ?? '',
      p.indices.lclP ?? '',
      p.indices.lfcP ?? '',
      p.indices.elP ?? '',
      p.indices.cape,
      p.indices.cin,
      p.indices.liftedIndex ?? '',
      p.indices.kIndex ?? '',
      p.indices.totalTotals ?? '',
      p.indices.showalterIndex ?? '',
      p.indices.pwatMm,
      p.indices.freezingLevelM ?? '',
      p.indices.tropopauseP ?? '',
      p.indices.bulkShear06Kt ?? '',
      p.qcSummary.passRatePct,
      p.qcSummary.cleanCount,
      p.qcSummary.droppedCount,
    ].join(',')
  );

  return [header, ...rows].join('\n');
}

export function generateEnhancedPythonScript(params: {
  station: string;
  startYear: number;
  endYear: number;
  hours: number[];
  delaySeconds: number;
}): string {
  return `import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
import numpy as np
import pandas as pd
from siphon.simplewebservice.wyoming import WyomingUpperAir
from siphon.simplewebservice.iastate import IAStateUpperAir

STATION = "${params.station}"
START_YEAR = ${params.startYear}
END_YEAR = ${params.endYear}
HOURS = [${params.hours.join(', ')}]
DELAY_SECONDS = ${params.delaySeconds}

OUT_DIR = Path(f"soundings_{STATION}_cleaned")
OUT_DIR.mkdir(exist_ok=True)
now_utc = datetime.now(timezone.utc).replace(tzinfo=None)

def clean_sounding_df(df: pd.DataFrame) -> pd.DataFrame:
    """Automated QC: bounds, Td<=T clipping, monotonic pressure, deduplication."""
    df = df.dropna(subset=["pressure", "temperature"]).copy()
    df = df[(df["pressure"].between(5, 1065)) & (df["temperature"].between(-95, 55))]
    if "dewpoint" in df.columns:
        df.loc[df["dewpoint"] > df["temperature"], "dewpoint"] = df["temperature"]
    df = df.drop_duplicates(subset=["pressure"]).sort_values("pressure", ascending=False)
    return df.reset_index(drop=True)

def fetch_sounding(dt: datetime, station: str) -> pd.DataFrame | None:
    for source_name, cls in [("Wyoming", WyomingUpperAir), ("IEM", IAStateUpperAir)]:
        try:
            df = cls.request_data(dt, station)
            df = clean_sounding_df(df)
            df["sounding_time"] = dt.strftime("%Y-%m-%dT%H:00:00Z")
            df["source"] = source_name
            return df
        except ValueError:
            continue
        except Exception as exc:
            print(f"  [{dt}] {source_name} error: {exc}")
            time.sleep(3)
    return None

for year in range(START_YEAR, END_YEAR + 1):
    out_file = OUT_DIR / f"sounding_{STATION}_{year}.csv"
    if out_file.exists() and year < now_utc.year:
        continue
    start_dt = datetime(year, 1, 1)
    end_dt = min(datetime(year, 12, 31), now_utc)
    if start_dt > end_dt:
        break
    frames = []
    cur = start_dt
    while cur <= end_dt:
        for h in HOURS:
            dt = cur.replace(hour=h)
            if dt <= now_utc:
                df = fetch_sounding(dt, STATION)
                if df is not None and not df.empty:
                    frames.append(df)
                time.sleep(DELAY_SECONDS)
        cur += timedelta(days=1)
    if frames:
        pd.concat(frames, ignore_index=True).to_csv(out_file, index=False)
        print(f"Saved {year} -> {out_file}")
`;
}
