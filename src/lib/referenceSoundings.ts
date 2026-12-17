import type { ParcelType, QCOptions, RawSoundingRow, SoundingProfile } from '../types/sounding';
import { buildSoundingProfile, DEFAULT_QC_OPTIONS } from './cleaning';

interface ReferenceSeed {
  station: string;
  timestampUtc: string;
  rows: RawSoundingRow[];
}

// Physically realistic Nairobi (63741, Dagoretti ~1798m / ~822 hPa) sounding profiles
// representing East African seasonal regimes (MAM Long Rains, JJAS Cool Dry, OND Short Rains, JF Dry)
// Includes intentional minor telemetry artifacts (e.g., supersaturation & duplicate level) so
// the automated QC pipeline demonstrates real cleaning actions immediately on first inspection.
const NAIROBI_SEEDS: ReferenceSeed[] = [
  {
    station: '63741',
    timestampUtc: '2024-04-18T12:00:00Z', // MAM Long Rains — High instability convective profile
    rows: [
      { pressure: 822.0, height: 1798, temperature: 23.6, dewpoint: 17.8, direction: 85, speed: 9 },
      { pressure: 800.0, height: 2025, temperature: 21.4, dewpoint: 16.5, direction: 90, speed: 11 },
      { pressure: 775.0, height: 2292, temperature: 18.9, dewpoint: 15.2, direction: 95, speed: 12 },
      { pressure: 750.0, height: 2566, temperature: 16.5, dewpoint: 13.8, direction: 100, speed: 14 },
      { pressure: 700.0, height: 3142, temperature: 11.4, dewpoint: 9.8, direction: 110, speed: 16 },
      { pressure: 700.0, height: 3142, temperature: 11.4, dewpoint: 9.8, direction: 110, speed: 16 }, // Duplicate mandatory level artifact
      { pressure: 650.0, height: 3754, temperature: 6.8, dewpoint: 7.4, direction: 115, speed: 15 }, // Sensor wetting Td > T artifact
      { pressure: 600.0, height: 4405, temperature: 2.1, dewpoint: 0.4, direction: 105, speed: 18 },
      { pressure: 550.0, height: 5098, temperature: -2.9, dewpoint: -6.2, direction: 90, speed: 20 },
      { pressure: 500.0, height: 5842, temperature: -7.4, dewpoint: -11.5, direction: 85, speed: 22 },
      { pressure: 450.0, height: 6646, temperature: -13.1, dewpoint: -19.8, direction: 80, speed: 24 },
      { pressure: 400.0, height: 7522, temperature: -19.8, dewpoint: -28.0, direction: 75, speed: 27 },
      { pressure: 350.0, height: 8485, temperature: -27.5, dewpoint: -37.2, direction: 70, speed: 30 },
      { pressure: 300.0, height: 9558, temperature: -36.2, dewpoint: -47.5, direction: 65, speed: 34 },
      { pressure: 250.0, height: 10772, temperature: -45.8, dewpoint: -58.0, direction: 75, speed: 38 },
      { pressure: 200.0, height: 12174, temperature: -56.9, dewpoint: -68.4, direction: 85, speed: 42 },
      { pressure: 150.0, height: 13870, temperature: -69.2, dewpoint: -79.0, direction: 95, speed: 35 },
      { pressure: 100.0, height: 16120, temperature: -79.4, dewpoint: -87.5, direction: 100, speed: 26 },
    ],
  },
  {
    station: '63741',
    timestampUtc: '2023-07-15T12:00:00Z', // JJAS Cool Dry — Subsidence inversion & dry mid-troposphere
    rows: [
      { pressure: 826.0, height: 1798, temperature: 20.2, dewpoint: 11.4, direction: 130, speed: 10 },
      { pressure: 800.0, height: 2060, temperature: 17.6, dewpoint: 10.2, direction: 135, speed: 12 },
      { pressure: 760.0, height: 2478, temperature: 14.2, dewpoint: 8.8, direction: 140, speed: 14 },
      { pressure: 720.0, height: 2918, temperature: 12.8, dewpoint: 1.5, direction: 120, speed: 16 },
      { pressure: 700.0, height: 3150, temperature: 13.4, dewpoint: -4.2, direction: 105, speed: 18 }, // Trade inversion
      { pressure: 650.0, height: 3762, temperature: 9.2, dewpoint: -10.5, direction: 95, speed: 19 },
      { pressure: 600.0, height: 4416, temperature: 4.5, dewpoint: -16.8, direction: 85, speed: 22 },
      { pressure: 500.0, height: 5856, temperature: -5.8, dewpoint: -26.4, direction: 75, speed: 26 },
      { pressure: 400.0, height: 7544, temperature: -17.2, dewpoint: -38.0, direction: 80, speed: 30 },
      { pressure: 300.0, height: 9590, temperature: -32.4, dewpoint: -50.2, direction: 90, speed: 35 },
      { pressure: 250.0, height: 10815, temperature: -42.5, dewpoint: -58.8, direction: 95, speed: 40 },
      { pressure: 200.0, height: 12230, temperature: -54.8, dewpoint: -69.0, direction: 100, speed: 45 },
      { pressure: 150.0, height: 13940, temperature: -67.6, dewpoint: -79.4, direction: 105, speed: 38 },
      { pressure: 100.0, height: 16210, temperature: -77.1, dewpoint: -86.0, direction: 95, speed: 22 },
    ],
  },
  {
    station: '63741',
    timestampUtc: '2025-11-10T12:00:00Z', // OND Short Rains — Moist tropical profile
    rows: [
      { pressure: 823.0, height: 1798, temperature: 24.4, dewpoint: 16.9, direction: 65, speed: 8 },
      { pressure: 800.0, height: 2036, temperature: 22.1, dewpoint: 15.8, direction: 70, speed: 10 },
      { pressure: 750.0, height: 2580, temperature: 17.2, dewpoint: 13.6, direction: 75, speed: 12 },
      { pressure: 700.0, height: 3156, temperature: 12.1, dewpoint: 9.4, direction: 80, speed: 15 },
      { pressure: 650.0, height: 3768, temperature: 7.3, dewpoint: 4.5, direction: 85, speed: 17 },
      { pressure: 600.0, height: 4420, temperature: 2.5, dewpoint: -1.0, direction: 90, speed: 18 },
      { pressure: 500.0, height: 5860, temperature: -6.9, dewpoint: -12.4, direction: 95, speed: 20 },
      { pressure: 400.0, height: 7548, temperature: -18.5, dewpoint: -26.8, direction: 85, speed: 23 },
      { pressure: 300.0, height: 9592, temperature: -34.0, dewpoint: -45.1, direction: 80, speed: 28 },
      { pressure: 250.0, height: 10820, temperature: -44.2, dewpoint: -55.8, direction: 85, speed: 33 },
      { pressure: 200.0, height: 12238, temperature: -55.6, dewpoint: -67.0, direction: 90, speed: 36 },
      { pressure: 150.0, height: 13945, temperature: -68.4, dewpoint: -78.2, direction: 95, speed: 30 },
      { pressure: 100.0, height: 16205, temperature: -78.8, dewpoint: -87.0, direction: 100, speed: 24 },
    ],
  },
  {
    station: '63741',
    timestampUtc: '2026-01-15T12:00:00Z', // JF Warm Dry — High surface T, large dewpoint depression
    rows: [
      { pressure: 824.0, height: 1798, temperature: 26.8, dewpoint: 10.6, direction: 55, speed: 12 },
      { pressure: 800.0, height: 2050, temperature: 24.0, dewpoint: 9.8, direction: 60, speed: 14 },
      { pressure: 750.0, height: 2595, temperature: 18.6, dewpoint: 7.4, direction: 65, speed: 15 },
      { pressure: 700.0, height: 3172, temperature: 13.0, dewpoint: 3.1, direction: 70, speed: 17 },
      { pressure: 650.0, height: 3784, temperature: 7.8, dewpoint: -4.2, direction: 75, speed: 18 },
      { pressure: 600.0, height: 4438, temperature: 2.6, dewpoint: -11.5, direction: 80, speed: 20 },
      { pressure: 500.0, height: 5876, temperature: -7.6, dewpoint: -22.0, direction: 95, speed: 21 },
      { pressure: 400.0, height: 7562, temperature: -19.0, dewpoint: -34.6, direction: 110, speed: 24 },
      { pressure: 300.0, height: 9606, temperature: -34.6, dewpoint: -49.2, direction: 120, speed: 29 },
      { pressure: 250.0, height: 10835, temperature: -44.8, dewpoint: -58.4, direction: 115, speed: 34 },
      { pressure: 200.0, height: 12255, temperature: -56.0, dewpoint: -68.2, direction: 110, speed: 39 },
      { pressure: 150.0, height: 13960, temperature: -68.1, dewpoint: -79.0, direction: 105, speed: 32 },
      { pressure: 100.0, height: 16220, temperature: -78.2, dewpoint: -86.5, direction: 100, speed: 20 },
    ],
  },
];

export function loadReferenceSoundings(
  qcOptions: QCOptions = DEFAULT_QC_OPTIONS,
  parcelType: ParcelType = 'SB'
): SoundingProfile[] {
  return NAIROBI_SEEDS.map((seed) =>
    buildSoundingProfile({
      station: seed.station,
      timestampUtc: seed.timestampUtc,
      source: 'Reference',
      rawRows: seed.rows,
      qcOptions,
      parcelType,
    })
  );
}
