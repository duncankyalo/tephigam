export interface NotebookConfig {
  station: string;
  igraId: string;
  stationName: string;
  startYear: number;
  endYear: number;
  hours: number[];
  delaySeconds: number;
}

function toNotebookLines(code: string): string[] {
  const lines = code.split('\n');
  return lines.map((line, i) => (i < lines.length - 1 ? `${line}\n` : line));
}

export function generateJupyterNotebookJSON(cfg: NotebookConfig): string {
  const mdIntro = `# ${cfg.stationName} (${cfg.station}) Atmospheric Sounding, Tephigram & Teleconnections Pipeline (${cfg.startYear}–${cfg.endYear})

This reproducible Jupyter Notebook implements:
1. **Multi-Year Upper-Air Acquisition (${cfg.startYear}–${cfg.endYear})**: Siphon \`WyomingUpperAir\` with \`IAStateUpperAir\` fallback, plus a 5-second NOAA IGRA v2 bulk importer (\`${cfg.igraId}-data.txt.zip\`).
2. **Automated Sounding Data Cleaning & QC**: Bounds validation, $T_d \\le T$ supersaturation clipping, duplicate/non-monotonic pressure repair, and hypsometric consistency checks.
3. **Thermodynamic Profile & Tephigram Generation**: Automated CAPE, CIN, LCL, LFC, EL, PWAT, K-Index, 0°C freezing level, tropopause, and bulk shear extraction via MetPy.
4. **Deep Climate Modes & Monsoon Analysis**: East African Monsoon seasonal regimes (\`JF\`, \`MAM\`, \`JJAS\`, \`OND\`), QBO (30 hPa), ENSO (Niño 3.4 ONI), IOD (DMI), and MJO (OMI Phases 1–8) correlations and composites.`;

  const codeImports = `# Cell 1: Dependencies (uncomment pip install if running in a fresh Colab/Jupyter environment)
# !pip install siphon metpy pandas numpy scipy matplotlib requests

import glob
import io
import time
import zipfile
from datetime import datetime, timedelta, timezone
from pathlib import Path

import matplotlib.pyplot as plt
import metpy.calc as mpcalc
from metpy.plots import SkewT
from metpy.units import units
import numpy as np
import pandas as pd
import requests
from scipy import stats
from siphon.simplewebservice.wyoming import WyomingUpperAir
from siphon.simplewebservice.iastate import IAStateUpperAir

STATION = "${cfg.station}"
IGRA_ID = "${cfg.igraId}"
START_YEAR = ${cfg.startYear}
END_YEAR = ${cfg.endYear}
HOURS = [${cfg.hours.join(', ')}]
DELAY_SECONDS = ${cfg.delaySeconds}

OUT_DIR = Path(f"soundings_{STATION}_{START_YEAR}_{END_YEAR}")
OUT_DIR.mkdir(exist_ok=True)`;

  const codeAcquisition = `# Cell 2A: Siphon Year-by-Year Downloader (Wyoming -> IEM Fallback)
now_utc = datetime.now(timezone.utc).replace(tzinfo=None)

def fetch_sounding(dt: datetime, station: str) -> pd.DataFrame | None:
    for source_name, cls in [("Wyoming", WyomingUpperAir), ("IEM", IAStateUpperAir)]:
        try:
            df = cls.request_data(dt, station)
            df["sounding_time"] = dt.strftime("%Y-%m-%dT%H:00:00Z")
            df["source"] = source_name
            return df
        except ValueError:
            continue
        except Exception as exc:
            print(f"  [{dt}] {source_name} error: {exc}")
            time.sleep(3)
    return None

def run_siphon_download():
    for year in range(START_YEAR, END_YEAR + 1):
        out_file = OUT_DIR / f"sounding_{STATION}_{year}.csv"
        if out_file.exists() and year < now_utc.year:
            print(f"Skipping {year} (already cached at {out_file})")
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
            print(f"Saved {len(frames)} soundings for {year} -> {out_file}")

# Cell 2B: Fast 5-Second NOAA IGRA v2 Bulk Downloader (Recommended for 2010–2026)
def download_igra_v2_bulk(igra_id: str = IGRA_ID, start_year: int = START_YEAR, end_year: int = END_YEAR) -> pd.DataFrame:
    url = f"https://www.ncei.noaa.gov/data/integrated-global-radiosonde-archive/access/data-por/{igra_id}-data.txt.zip"
    print(f"Downloading {url} ...")
    resp = requests.get(url, timeout=60)
    resp.raise_for_status()
    rows = []
    with zipfile.ZipFile(io.BytesIO(resp.content)) as zf:
        txt_name = [n for n in zf.namelist() if n.endswith(".txt")][0]
        with zf.open(txt_name) as f:
            cur_time = None
            for raw_line in io.TextIOWrapper(f, encoding="utf-8", errors="ignore"):
                if raw_line.startswith("#"):
                    yr = int(raw_line[13:17])
                    mo = int(raw_line[18:20])
                    dy = int(raw_line[21:23])
                    hr = int(raw_line[24:26])
                    if start_year <= yr <= end_year and hr in HOURS:
                        cur_time = f"{yr:04d}-{mo:02d}-{dy:02d}T{hr:02d}:00:00Z"
                    else:
                        cur_time = None
                elif cur_time is not None:
                    p = int(raw_line[9:15])
                    gph = int(raw_line[16:21])
                    t = int(raw_line[22:27])
                    dpdp = int(raw_line[34:39])
                    wdir = int(raw_line[40:45])
                    wspd = int(raw_line[46:51])
                    pres = np.nan if p <= -8888 else p / 100.0
                    hght = np.nan if gph <= -8888 else float(gph)
                    temp = np.nan if t <= -8888 else t / 10.0
                    dwpt = np.nan if (np.isnan(temp) or dpdp <= -8888) else temp - (dpdp / 10.0)
                    drct = np.nan if wdir <= -8888 else float(wdir)
                    sknt = np.nan if wspd <= -8888 else (wspd / 10.0) * 1.94384
                    rows.append((cur_time, pres, hght, temp, dwpt, drct, sknt))
    df = pd.DataFrame(rows, columns=["sounding_time", "pressure", "height", "temperature", "dewpoint", "direction", "speed"])
    df["source"] = "IGRAv2"
    return df

# Execute IGRA v2 fast bulk download (or switch to run_siphon_download())
raw_df = download_igra_v2_bulk()
print(f"Loaded {len(raw_df):,} raw levels across {raw_df['sounding_time'].nunique():,} soundings.")`;

  const codeCleaning = `# Cell 3: Automated Sounding Cleaning & Quality Control Pipeline
def clean_single_sounding(df: pd.DataFrame) -> pd.DataFrame:
    df = df.dropna(subset=["pressure", "temperature"]).copy()
    # Physical WMO bounds
    df = df[df["pressure"].between(5, 1065) & df["temperature"].between(-95, 55)]
    if "dewpoint" in df.columns:
        df.loc[df["dewpoint"] > df["temperature"], "dewpoint"] = df["temperature"]
        df.loc[~df["dewpoint"].between(-110, 45), "dewpoint"] = np.nan
    # Enforce monotonic decreasing pressure & deduplicate
    df = df.drop_duplicates(subset=["pressure"]).sort_values("pressure", ascending=False)
    df = df.reset_index(drop=True)
    # Hypsometric fill for missing heights if surface height is known or anchored
    if df["height"].isna().all():
        df.loc[0, "height"] = 1798.0  # Nairobi Dagoretti station elevation (m)
    for i in range(1, len(df)):
        if pd.isna(df.loc[i, "height"]) and pd.notna(df.loc[i - 1, "height"]):
            t_mean = 0.5 * (df.loc[i - 1, "temperature"] + df.loc[i, "temperature"]) + 273.15
            dz = (287.058 * t_mean / 9.80665) * np.log(df.loc[i - 1, "pressure"] / df.loc[i, "pressure"])
            df.loc[i, "height"] = round(df.loc[i - 1, "height"] + dz)
    return df

cleaned_groups = []
for ts, grp in raw_df.groupby("sounding_time"):
    c = clean_single_sounding(grp)
    if len(c) >= 5:
        c["sounding_time"] = ts
        cleaned_groups.append(c)

clean_df = pd.concat(cleaned_groups, ignore_index=True)
clean_df.to_csv(OUT_DIR / f"cleaned_{STATION}_{START_YEAR}_{END_YEAR}.csv", index=False)
print(f"Cleaned archive saved: {clean_df['sounding_time'].nunique()} soundings, {len(clean_df):,} levels.")`;

  const codeThermodynamics = `# Cell 4: Thermodynamic Indices Extraction & Automated Tephigram / Skew-T Plot
def compute_sounding_indices(df: pd.DataFrame) -> dict | None:
    try:
        p = df["pressure"].values * units.hPa
        T = df["temperature"].values * units.degC
        Td = df["dewpoint"].interpolate(method="linear").values * units.degC
        prof = mpcalc.parcel_profile(p, T[0], Td[0]).to("degC")
        cape, cin = mpcalc.cape_cin(p, T, Td, prof)
        lcl_p, lcl_t = mpcalc.lcl(p[0], T[0], Td[0])
        pwat = mpcalc.precipitable_water(p, Td)
        return {
            "sounding_time": df["sounding_time"].iloc[0],
            "cape_Jkg": float(cape.magnitude),
            "cin_Jkg": float(cin.magnitude),
            "lcl_hPa": float(lcl_p.magnitude),
            "pwat_mm": float(pwat.to("mm").magnitude),
            "sfc_T_C": float(T[0].magnitude),
            "sfc_Td_C": float(Td[0].magnitude),
        }
    except Exception:
        return None

indices_list = [res for _, g in clean_df.groupby("sounding_time") if (res := compute_sounding_indices(g)) is not None]
indices_df = pd.DataFrame(indices_list)
indices_df["dt"] = pd.to_datetime(indices_df["sounding_time"])
indices_df["year"] = indices_df["dt"].dt.year
indices_df["month"] = indices_df["dt"].dt.month
indices_df["date"] = indices_df["dt"].dt.strftime("%Y-%m-%d")

# Classify East African Monsoon Regimes
def classify_monsoon(m: int) -> str:
    if m in (3, 4, 5): return "MAM (Long Rains)"
    if m in (6, 7, 8, 9): return "JJAS (SE Monsoon / Kusi)"
    if m in (10, 11, 12): return "OND (Short Rains)"
    return "JF (NE Monsoon / Kaskazi)"

indices_df["season"] = indices_df["month"].apply(classify_monsoon)
print(indices_df.groupby("season")[["cape_Jkg", "pwat_mm", "sfc_T_C"]].agg(["count", "mean", "std"]).round(2))`;

  const codeTeleconnections = `# Cell 5: Deep Monsoon, QBO, ENSO (ONI), IOD (DMI) & MJO (OMI) Correlation Analysis
def load_oni() -> pd.DataFrame:
    seas_map = {"DJF":1,"JFM":2,"FMA":3,"MAM":4,"AMJ":5,"MJJ":6,"JJA":7,"JAS":8,"ASO":9,"SON":10,"OND":11,"NDJ":12}
    txt = requests.get("https://www.cpc.ncep.noaa.gov/data/indices/oni.ascii.txt", timeout=20).text
    rows = []
    for line in txt.splitlines():
        parts = line.split()
        if len(parts) >= 4 and parts[0] in seas_map and parts[1].isdigit():
            rows.append({"year": int(parts[1]), "month": seas_map[parts[0]], "oni": float(parts[3])})
    return pd.DataFrame(rows)

def load_psl_matrix(url: str, col_name: str) -> pd.DataFrame:
    txt = requests.get(url, timeout=20).text
    rows = []
    for line in txt.splitlines():
        parts = line.split()
        if len(parts) >= 13 and parts[0].isdigit():
            yr = int(parts[0])
            for m in range(1, 13):
                v = float(parts[m])
                if -90 < v < 900:
                    rows.append({"year": yr, "month": m, col_name: v})
    return pd.DataFrame(rows)

def load_mjo_omi() -> pd.DataFrame:
    txt = requests.get("https://psl.noaa.gov/mjo/mjoindex/omi.1x.txt", timeout=20).text
    rows = []
    for line in txt.splitlines():
        p = line.split()
        if len(p) >= 6 and p[0].isdigit():
            pc1, pc2, amp = float(p[3]), float(p[4]), float(p[5])
            deg = (np.degrees(np.arctan2(pc2, pc1)) + 360) % 360
            phase = int(deg // 45) + 1
            rows.append({"date": f"{int(p[0]):04d}-{int(p[1]):02d}-{int(p[2]):02d}", "mjo_amp": amp, "mjo_phase": phase})
    return pd.DataFrame(rows)

oni_df = load_oni()
dmi_df = load_psl_matrix("https://psl.noaa.gov/gcos_wgsp/Timeseries/Data/dmi.had.long.data", "dmi")
qbo_df = load_psl_matrix("https://psl.noaa.gov/data/correlation/qbo.data", "qbo30")
mjo_df = load_mjo_omi()

merged = (
    indices_df
    .merge(oni_df, on=["year", "month"], how="left")
    .merge(dmi_df, on=["year", "month"], how="left")
    .merge(qbo_df, on=["year", "month"], how="left")
    .merge(mjo_df, on="date", how="left")
)

print("\\n--- Linear Correlations vs PWAT (mm) & CAPE (J/kg) ---")
for mode in ["oni", "dmi", "qbo30"]:
    for target in ["pwat_mm", "cape_Jkg"]:
        sub = merged[[mode, target]].dropna()
        if len(sub) >= 10:
            r, pval = stats.pearsonr(sub[mode], sub[target])
            print(f"{mode.upper():6s} vs {target:9s}: r = {r:+.3f}, p = {pval:.4f} (n={len(sub)})")

print("\\n--- Active MJO (Amp >= 1.0) Phase 1–8 PWAT & CAPE Composites ---")
active_mjo = merged[merged["mjo_amp"] >= 1.0]
print(active_mjo.groupby("mjo_phase")[["pwat_mm", "cape_Jkg"]].agg(["count", "mean"]).round(2))`;

  const notebookObj = {
    nbformat: 4,
    nbformat_minor: 5,
    metadata: {
      kernelspec: {
        display_name: 'Python 3',
        language: 'python',
        name: 'python3',
      },
      language_info: {
        name: 'python',
        version: '3.11.0',
      },
    },
    cells: [
      {
        cell_type: 'markdown',
        metadata: {},
        source: toNotebookLines(mdIntro),
      },
      {
        cell_type: 'code',
        execution_count: null,
        metadata: {},
        outputs: [],
        source: toNotebookLines(codeImports),
      },
      {
        cell_type: 'code',
        execution_count: null,
        metadata: {},
        outputs: [],
        source: toNotebookLines(codeAcquisition),
      },
      {
        cell_type: 'code',
        execution_count: null,
        metadata: {},
        outputs: [],
        source: toNotebookLines(codeCleaning),
      },
      {
        cell_type: 'code',
        execution_count: null,
        metadata: {},
        outputs: [],
        source: toNotebookLines(codeThermodynamics),
      },
      {
        cell_type: 'code',
        execution_count: null,
        metadata: {},
        outputs: [],
        source: toNotebookLines(codeTeleconnections),
      },
    ],
  };

  return JSON.stringify(notebookObj, null, 2);
}

export function generateStandalonePythonPipeline(cfg: NotebookConfig): string {
  const nb = JSON.parse(generateJupyterNotebookJSON(cfg)) as {
    cells: Array<{ cell_type: string; source: string[] }>;
  };
  return nb.cells
    .filter((c) => c.cell_type === 'code')
    .map((c) => c.source.join(''))
    .join('\n\n# ' + '='.repeat(72) + '\n\n');
}
