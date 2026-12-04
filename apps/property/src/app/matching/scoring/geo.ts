import { KM_PER_DEG } from './constants';
import type { BoundingBox } from '../domain/types';

export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const r = Math.PI / 180;
  const a =
    Math.sin(((lat2 - lat1) * r) / 2) ** 2 +
    Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin(((lon2 - lon1) * r) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(a));
}

export function distanceToBoxKm(lat: number, lon: number, b: BoundingBox): number {
  const dLat = Math.max(b.latMin - lat, 0, lat - b.latMax) * KM_PER_DEG;
  const dLon =
    Math.max(b.lonMin - lon, 0, lon - b.lonMax) *
    KM_PER_DEG *
    Math.cos((lat * Math.PI) / 180);
  return Math.hypot(dLat, dLon);
}
