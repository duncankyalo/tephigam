import express from 'express';
import path from 'path';
import JSZip from 'jszip';

const app = express();
app.use(express.json({ limit: '5mb' }));

interface RawRow {
  pressure: number | null;
  height: number | null;
  temperature: number | null;
  dewpoint: number | null;
  direction: number | null;
  speed: number | null;
}

function parseField(val: string | undefined): number | null {
  if (!val) return null;
  const s = val.trim();
  if (!s || s === '-9999' || s === '9999' || s === 'NaN') return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function parseWyomingHtml(html: string): {
  rows: RawRow[];
  latitude?: number;
  longitude?: number;
  elevationM?: number;
} {
  const preMatches = [...html.matchAll(/<PRE>([\s\S]*?)<\/PRE>/gi)];
  if (preMatches.length === 0) return { rows: [] };

  const dataBlock = preMatches[0][1];
  const isMetersPerSec = /\bSPED\b/i.test(dataBlock) || /\bm\/s\b/i.test(dataBlock);
  const lines = dataBlock.split(/\r?\n/);
  const rows: RawRow[] = [];
  let dashCount = 0;
  let inData = false;

  for (const line of lines) {
    if (/^\s*-{20,}\s*$/.test(line)) {
      dashCount++;
      if (dashCount === 2) {
        inData = true;
      } else if (dashCount >= 3) {
        break;
      }
      continue;
    }
    if (!inData || line.trim().length === 0) continue;

    const p = parseField(line.slice(0, 7));
    const h = parseField(line.slice(7, 14));
    const t = parseField(line.slice(14, 21));
    const td = parseField(line.slice(21, 28));
    const dir = parseField(line.slice(42, 49));
    const rawSpd = parseField(line.slice(49, 56));
    const spd =
      rawSpd !== null
        ? isMetersPerSec
          ? Math.round(rawSpd * 1.94384 * 10) / 10
          : rawSpd
        : null;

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

  let latitude: number | undefined;
  let longitude: number | undefined;
  let elevationM: number | undefined;

  if (preMatches[1]) {
    const metaBlock = preMatches[1][1];
    const latMatch = metaBlock.match(/Station latitude:\s*([-\d.]+)/i);
    const lonMatch = metaBlock.match(/Station longitude:\s*([-\d.]+)/i);
    const elevMatch = metaBlock.match(/Station elevation:\s*([-\d.]+)/i);
    if (latMatch) latitude = Number(latMatch[1]);
    if (lonMatch) longitude = Number(lonMatch[1]);
    if (elevMatch) elevationM = Number(elevMatch[1]);
  }

  return { rows, latitude, longitude, elevationM };
}

const WMO_TO_IEM_ICAO: Record<string, string> = {
  '63741': 'HKNC',
  '63612': 'HKLO',
  '63723': 'HKGA',
  '63894': 'HTDA',
  '63705': 'HUEN',
  '63450': 'HAAB',
};

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, timestamp: new Date().toISOString() });
});

/**
 * Live upper-air sounding fetcher (2010–2026)
 * Mirrors Siphon WyomingUpperAir -> IAStateUpperAir fallback pattern.
 */
app.get('/api/sounding', async (req, res) => {
  try {
    const station = String(req.query.station || '63741').trim().toUpperCase();
    const dateStr = String(req.query.date || '').trim();
    const hourNum = Number(req.query.hour ?? 12);

    if (!/^[A-Z0-9]{4,10}$/.test(station)) {
      return res.status(400).json({ ok: false, error: 'Invalid WMO station identifier.' });
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
      return res.status(400).json({ ok: false, error: 'Invalid date format (expected YYYY-MM-DD).' });
    }
    if (hourNum !== 0 && hourNum !== 12) {
      return res.status(400).json({ ok: false, error: 'Hour must be 0 or 12 UTC.' });
    }

    const [yearStr, monthStr, dayStr] = dateStr.split('-');
    const year = Number(yearStr);
    const nowUtc = new Date();
    const targetDt = new Date(`${dateStr}T${String(hourNum).padStart(2, '0')}:00:00Z`);

    if (Number.isNaN(targetDt.getTime()) || year < 2010 || year > 2026) {
      return res.status(400).json({ ok: false, error: 'Date must be within 2010–2026.' });
    }
    if (targetDt.getTime() > nowUtc.getTime()) {
      return res.status(400).json({ ok: false, error: 'Requested UTC timestamp is in the future.' });
    }

    const hh = String(hourNum).padStart(2, '0');

    // 1. Primary: University of Wyoming Upper Air (modern wsgi/sounding endpoint)
    const wyomingUrl = new URL('https://weather.uwyo.edu/wsgi/sounding');
    wyomingUrl.searchParams.set('datetime', `${dateStr} ${hh}:00:00`);
    wyomingUrl.searchParams.set('id', station);
    wyomingUrl.searchParams.set('type', 'TEXT:LIST');

    let wyomingError: string | null = null;
    try {
      const wyoResp = await fetch(wyomingUrl.toString(), {
        headers: { 'User-Agent': 'AeroSound-Workbench/1.0' },
        signal: AbortSignal.timeout(15000),
      });
      if (wyoResp.ok) {
        const html = await wyoResp.text();
        if (!html.includes('Unable to retrieve the data') && !html.includes("Can't get")) {
          const parsed = parseWyomingHtml(html);
          if (parsed.rows.length >= 3) {
            return res.json({
              ok: true,
              station,
              timestampUtc: `${dateStr}T${hh}:00:00Z`,
              source: 'Wyoming',
              rows: parsed.rows,
              latitude: parsed.latitude,
              longitude: parsed.longitude,
              elevationM: parsed.elevationM,
            });
          }
        }
        wyomingError = 'No observation returned by Wyoming for this timestamp.';
      } else {
        wyomingError = `Wyoming HTTP ${wyoResp.status}`;
      }
    } catch (err) {
      wyomingError = err instanceof Error ? err.message : 'Wyoming request failed';
    }

    // 2. Fallback: Iowa State Mesonet (IEM) RAOB JSON (expects <=4 char station/ICAO)
    const iemStation = WMO_TO_IEM_ICAO[station] || (station.length <= 4 ? station : null);
    if (iemStation) {
      const iemTs = `${yearStr}${monthStr}${dayStr}${hh}00`;
      const iemUrl = new URL('https://mesonet.agron.iastate.edu/json/raob.py');
      iemUrl.searchParams.set('ts', iemTs);
      iemUrl.searchParams.set('station', iemStation);

      try {
        const iemResp = await fetch(iemUrl.toString(), {
          headers: { 'User-Agent': 'AeroSound-Workbench/1.0' },
          signal: AbortSignal.timeout(12000),
        });
        if (iemResp.ok) {
          const data = (await iemResp.json()) as {
            profiles?: Array<{
              station?: string;
              lat?: number;
              lon?: number;
              elev?: number;
              profile?: Array<{
                pres?: number | null;
                hght?: number | null;
                tmpc?: number | null;
                dwpc?: number | null;
                drct?: number | null;
                sknt?: number | null;
              }>;
            }>;
          };
          const prof = data.profiles?.[0];
          if (prof && Array.isArray(prof.profile) && prof.profile.length >= 3) {
            const rows: RawRow[] = prof.profile.map((r) => ({
              pressure: typeof r.pres === 'number' ? r.pres : null,
              height: typeof r.hght === 'number' ? r.hght : null,
              temperature: typeof r.tmpc === 'number' ? r.tmpc : null,
              dewpoint: typeof r.dwpc === 'number' ? r.dwpc : null,
              direction: typeof r.drct === 'number' ? r.drct : null,
              speed: typeof r.sknt === 'number' ? r.sknt : null,
            }));
            return res.json({
              ok: true,
              station,
              timestampUtc: `${dateStr}T${hh}:00:00Z`,
              source: 'IEM',
              rows,
              latitude: prof.lat,
              longitude: prof.lon,
              elevationM: prof.elev,
            });
          }
        }
      } catch (err) {
        const iemErr = err instanceof Error ? err.message : 'IEM request failed';
        return res.status(404).json({
          ok: false,
          error: `No sounding found (${wyomingError ?? 'Wyoming empty'}; IEM fallback: ${iemErr}).`,
        });
      }
    }

    return res.status(404).json({
      ok: false,
      error: wyomingError || 'No sounding exists at Wyoming or Iowa State Mesonet for this timestamp.',
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Internal server error';
    return res.status(500).json({ ok: false, error: message });
  }
});

/**
 * NOAA IGRA v2 Bulk Station Archive Fetcher (2010–2026)
 * Streams & unzips KEM00063741-data.txt.zip from ncei.noaa.gov
 */
app.get('/api/igra', async (req, res) => {
  try {
    const igraId = String(req.query.igraId || 'KEM00063741').trim().toUpperCase();
    const startYear = Math.max(2010, Math.min(2026, Number(req.query.startYear ?? 2010)));
    const endYear = Math.max(startYear, Math.min(2026, Number(req.query.endYear ?? 2026)));
    const hoursParam = String(req.query.hours || '0,12');
    const allowedHours = new Set<number>(
      hoursParam
        .split(',')
        .map((h) => Number(h.trim()))
        .filter((h) => h === 0 || h === 12)
    );
    if (allowedHours.size === 0) {
      allowedHours.add(0);
      allowedHours.add(12);
    }

    if (!/^[A-Z]{2}[A-Z0-9]{9}$/.test(igraId)) {
      return res.status(400).json({ ok: false, error: 'Invalid NOAA IGRA v2 station ID (e.g., KEM00063741).' });
    }

    const igraUrl = `https://www.ncei.noaa.gov/data/integrated-global-radiosonde-archive/access/data-por/${igraId}-data.txt.zip`;
    const resp = await fetch(igraUrl, {
      headers: { 'User-Agent': 'AeroSound-Workbench/1.0' },
      signal: AbortSignal.timeout(45000),
    });

    if (!resp.ok) {
      return res.status(resp.status).json({
        ok: false,
        error: `NOAA IGRA v2 server returned HTTP ${resp.status} for ${igraId}.`,
      });
    }

    const buf = await resp.arrayBuffer();
    const zip = await JSZip.loadAsync(buf);
    const txtFile = Object.values(zip.files).find((f) => !f.dir && f.name.endsWith('.txt'));
    if (!txtFile) {
      return res.status(500).json({ ok: false, error: 'IGRA v2 archive did not contain a .txt file.' });
    }

    const txt = await txtFile.async('string');
    const lines = txt.split(/\r?\n/);

    const soundings: Array<{
      station: string;
      timestampUtc: string;
      latitude: number;
      longitude: number;
      rows: RawRow[];
    }> = [];

    let current: {
      station: string;
      timestampUtc: string;
      latitude: number;
      longitude: number;
      rows: RawRow[];
    } | null = null;

    const maxSoundings = 4500;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line) continue;

      if (line.startsWith('#')) {
        if (current && current.rows.length >= 3) {
          soundings.push(current);
          if (soundings.length >= maxSoundings) {
            current = null;
            break;
          }
        }
        current = null;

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
          current = {
            station: igraId.slice(-5),
            timestampUtc: `${year}-${mm}-${dd}T${hh}:00:00Z`,
            latitude: Number.isFinite(latRaw) && latRaw > -99999 ? latRaw / 10000 : -1.3,
            longitude: Number.isFinite(lonRaw) && lonRaw > -99999 ? lonRaw / 10000 : 36.75,
            rows: [],
          };
        }
        continue;
      }

      if (!current) continue;

      const pRaw = Number(line.slice(9, 15).trim());
      const gphRaw = Number(line.slice(16, 21).trim());
      const tRaw = Number(line.slice(22, 27).trim());
      const dpdpRaw = Number(line.slice(34, 39).trim());
      const wdirRaw = Number(line.slice(40, 45).trim());
      const wspdRaw = Number(line.slice(46, 51).trim());

      const isMissing = (n: number) => !Number.isFinite(n) || n <= -8888;
      const pressure = isMissing(pRaw) ? null : pRaw / 100.0;
      const height = isMissing(gphRaw) ? null : gphRaw;
      const temperature = isMissing(tRaw) ? null : tRaw / 10.0;
      const dpdp = isMissing(dpdpRaw) ? null : dpdpRaw / 10.0;
      const dewpoint =
        temperature !== null && dpdp !== null ? Math.round((temperature - dpdp) * 10) / 10 : null;
      const direction = isMissing(wdirRaw) ? null : wdirRaw;
      const speed = isMissing(wspdRaw) ? null : Math.round((wspdRaw / 10.0) * 1.94384 * 10) / 10;

      if (pressure !== null || temperature !== null) {
        current.rows.push({
          pressure,
          height,
          temperature,
          dewpoint,
          direction,
          speed,
        });
      }
    }

    if (current && current.rows.length >= 3 && soundings.length < maxSoundings) {
      soundings.push(current);
    }

    return res.json({
      ok: true,
      igraId,
      count: soundings.length,
      truncated: soundings.length >= maxSoundings,
      soundings,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to fetch NOAA IGRA v2 archive';
    return res.status(500).json({ ok: false, error: message });
  }
});

interface ClimateIndicesPayload {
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

let climateCache: { data: ClimateIndicesPayload; expiresAt: number } | null = null;

const ONI_SEASON_TO_MONTH: Record<string, number> = {
  DJF: 1,
  JFM: 2,
  FMA: 3,
  MAM: 4,
  AMJ: 5,
  MJJ: 6,
  JJA: 7,
  JAS: 8,
  ASO: 9,
  SON: 10,
  OND: 11,
  NDJ: 12,
};

function parseONI(text: string): Array<{ year: number; month: number; anom: number }> {
  const out: Array<{ year: number; month: number; anom: number }> = [];
  for (const line of text.split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 4) continue;
    const month = ONI_SEASON_TO_MONTH[parts[0].toUpperCase()];
    const year = Number(parts[1]);
    const anom = Number(parts[3]);
    if (month && Number.isFinite(year) && year >= 2010 && year <= 2026 && Number.isFinite(anom)) {
      out.push({ year, month, anom });
    }
  }
  return out;
}

function parseMonthlyMatrix(
  text: string,
  missingThreshold = -900
): Array<{ year: number; month: number; value: number }> {
  const out: Array<{ year: number; month: number; value: number }> = [];
  for (const line of text.split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 13) continue;
    const year = Number(parts[0]);
    if (!Number.isFinite(year) || year < 2010 || year > 2026) continue;
    for (let m = 1; m <= 12; m++) {
      const val = Number(parts[m]);
      if (Number.isFinite(val) && val > missingThreshold && val < 900) {
        out.push({ year, month: m, value: val });
      }
    }
  }
  return out;
}

function computeMjoPhase(pc1: number, pc2: number): number {
  // Angle in [-PI, PI] -> map to 8 standard MJO phases (45 deg octants)
  // Using OMI convention: angle = atan2(pc2, pc1)
  let deg = (Math.atan2(pc2, pc1) * 180) / Math.PI;
  if (deg < 0) deg += 360;
  return Math.floor(deg / 45) + 1;
}

function parseOMI(
  text: string
): Array<{ date: string; pc1: number; pc2: number; amplitude: number; phase: number }> {
  const out: Array<{ date: string; pc1: number; pc2: number; amplitude: number; phase: number }> = [];
  for (const line of text.split(/\r?\n/)) {
    const parts = line.trim().split(/\s+/);
    if (parts.length < 6) continue;
    const year = Number(parts[0]);
    const month = Number(parts[1]);
    const day = Number(parts[2]);
    const pc1 = Number(parts[3]);
    const pc2 = Number(parts[4]);
    const amplitude = Number(parts[5]);
    if (
      Number.isFinite(year) &&
      year >= 2010 &&
      year <= 2026 &&
      Number.isFinite(month) &&
      Number.isFinite(day) &&
      Number.isFinite(pc1) &&
      Number.isFinite(pc2) &&
      Number.isFinite(amplitude)
    ) {
      const date = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      out.push({
        date,
        pc1,
        pc2,
        amplitude,
        phase: computeMjoPhase(pc1, pc2),
      });
    }
  }
  return out;
}

/**
 * Fetches real 2010–2026 ENSO (ONI), IOD (DMI), QBO (30 hPa), and MJO (OMI)
 * climate mode timeseries directly from NOAA CPC & NOAA PSL.
 */
app.get('/api/climate-indices', async (_req, res) => {
  try {
    if (climateCache && Date.now() < climateCache.expiresAt) {
      return res.json({ ok: true, cached: true, ...climateCache.data });
    }

    const urls = {
      oni: 'https://www.cpc.ncep.noaa.gov/data/indices/oni.ascii.txt',
      dmi: 'https://psl.noaa.gov/gcos_wgsp/Timeseries/Data/dmi.had.long.data',
      qbo: 'https://psl.noaa.gov/data/correlation/qbo.data',
      mjo: 'https://psl.noaa.gov/mjo/mjoindex/omi.1x.txt',
    };

    const [oniRes, dmiRes, qboRes, mjoRes] = await Promise.allSettled([
      fetch(urls.oni, { signal: AbortSignal.timeout(15000) }).then((r) => (r.ok ? r.text() : '')),
      fetch(urls.dmi, { signal: AbortSignal.timeout(15000) }).then((r) => (r.ok ? r.text() : '')),
      fetch(urls.qbo, { signal: AbortSignal.timeout(15000) }).then((r) => (r.ok ? r.text() : '')),
      fetch(urls.mjo, { signal: AbortSignal.timeout(18000) }).then((r) => (r.ok ? r.text() : '')),
    ]);

    const oniText = oniRes.status === 'fulfilled' ? oniRes.value : '';
    const dmiText = dmiRes.status === 'fulfilled' ? dmiRes.value : '';
    const qboText = qboRes.status === 'fulfilled' ? qboRes.value : '';
    const mjoText = mjoRes.status === 'fulfilled' ? mjoRes.value : '';

    const oni = oniText ? parseONI(oniText) : [];
    const dmi = dmiText
      ? parseMonthlyMatrix(dmiText, -90).map((x) => ({ year: x.year, month: x.month, dmi: x.value }))
      : [];
    const qbo = qboText
      ? parseMonthlyMatrix(qboText, -90).map((x) => ({ year: x.year, month: x.month, u30: x.value }))
      : [];
    const mjo = mjoText ? parseOMI(mjoText) : [];

    const payload: ClimateIndicesPayload = {
      fetchedAt: new Date().toISOString(),
      oni,
      dmi,
      qbo,
      mjo,
      sources: {
        oni: oni.length > 0,
        dmi: dmi.length > 0,
        qbo: qbo.length > 0,
        mjo: mjo.length > 0,
      },
    };

    if (oni.length > 0 || dmi.length > 0 || qbo.length > 0 || mjo.length > 0) {
      climateCache = { data: payload, expiresAt: Date.now() + 6 * 60 * 60 * 1000 };
    }

    return res.json({ ok: true, cached: false, ...payload });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to fetch NOAA climate indices';
    return res.status(500).json({ ok: false, error: message });
  }
});

async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const PORT = Number(process.env.PORT) || 3000;
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`AeroSound server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
