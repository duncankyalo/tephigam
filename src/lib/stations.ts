import type { StationMeta } from '../types/sounding';

export const STATIONS: StationMeta[] = [
  {
    id: '63741',
    igraId: 'KEM00063741',
    name: 'Nairobi (Dagoretti)',
    country: 'Kenya',
    latitude: -1.3,
    longitude: 36.75,
    elevationM: 1798,
    region: 'africa',
  },
  {
    id: '63612',
    igraId: 'KEM00063612',
    name: 'Lodwar',
    country: 'Kenya',
    latitude: 3.12,
    longitude: 35.62,
    elevationM: 515,
    region: 'africa',
  },
  {
    id: '63723',
    igraId: 'KEM00063723',
    name: 'Garissa',
    country: 'Kenya',
    latitude: -0.47,
    longitude: 39.63,
    elevationM: 147,
    region: 'africa',
  },
  {
    id: '63894',
    igraId: 'TZM00063894',
    name: 'Dar es Salaam',
    country: 'Tanzania',
    latitude: -6.88,
    longitude: 39.2,
    elevationM: 55,
    region: 'africa',
  },
  {
    id: '63705',
    igraId: 'UGM00063705',
    name: 'Entebbe',
    country: 'Uganda',
    latitude: 0.05,
    longitude: 32.45,
    elevationM: 1155,
    region: 'africa',
  },
  {
    id: '63450',
    igraId: 'ETM00063450',
    name: 'Addis Ababa (Bole)',
    country: 'Ethiopia',
    latitude: 9.03,
    longitude: 38.75,
    elevationM: 2354,
    region: 'africa',
  },
];

export function findStationMeta(stationId: string): StationMeta {
  const clean = stationId.trim().toUpperCase();
  const match = STATIONS.find(
    (s) => s.id === clean || s.igraId === clean
  );
  if (match) return match;
  return {
    id: clean,
    igraId: clean.length === 5 ? `KEM000${clean}` : clean,
    name: `WMO Station ${clean}`,
    country: 'Upper Air Network',
    latitude: 0,
    longitude: 0,
    elevationM: 0,
    region: 'africa',
  };
}
