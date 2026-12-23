interface Place { lat: number; lng: number }

/** City centres, and a few areas, so that a typed address gets coordinates without a geocoding service. */
export const CITIES: Record<string, { centre: Place; areas: Record<string, Place>; aliases: string[] }> = {
  Bengaluru: { centre: { lat: 12.9716, lng: 77.5946 }, aliases: ["bangalore", "blr"], areas: { "MG Road": { lat: 12.9756, lng: 77.6068 }, Koramangala: { lat: 12.9352, lng: 77.6245 }, Indiranagar: { lat: 12.9784, lng: 77.6408 }, Jayanagar: { lat: 12.9308, lng: 77.5838 } } },
  Mumbai: { centre: { lat: 19.076, lng: 72.8777 }, aliases: ["bombay"], areas: { "Bandra Kurla Complex": { lat: 19.0662, lng: 72.8693 }, "Bandra West": { lat: 19.0596, lng: 72.8295 }, "Andheri East": { lat: 19.1155, lng: 72.8727 }, Dadar: { lat: 19.0178, lng: 72.8478 } } },
  Delhi: { centre: { lat: 28.6139, lng: 77.209 }, aliases: ["new delhi", "ncr"], areas: { "Connaught Place": { lat: 28.6315, lng: 77.2167 }, "Karol Bagh": { lat: 28.6519, lng: 77.1909 }, "Hauz Khas": { lat: 28.5494, lng: 77.2001 }, "Lajpat Nagar": { lat: 28.5677, lng: 77.2433 } } },
  Hyderabad: { centre: { lat: 17.385, lng: 78.4867 }, aliases: ["hyd"], areas: { Abids: { lat: 17.3898, lng: 78.4766 }, "Banjara Hills": { lat: 17.4156, lng: 78.4347 }, Charminar: { lat: 17.3616, lng: 78.4747 }, Secunderabad: { lat: 17.4399, lng: 78.4983 } } },
  Chennai: { centre: { lat: 13.0827, lng: 80.2707 }, aliases: ["madras"], areas: { "T Nagar": { lat: 13.0418, lng: 80.2341 }, Mylapore: { lat: 13.0368, lng: 80.2676 }, Egmore: { lat: 13.0732, lng: 80.2609 }, "Anna Nagar": { lat: 13.085, lng: 80.2101 } } },
  Pune: { centre: { lat: 18.5204, lng: 73.8567 }, aliases: ["poona"], areas: { Shivajinagar: { lat: 18.5308, lng: 73.8475 }, "Koregaon Park": { lat: 18.5362, lng: 73.8939 }, Kothrud: { lat: 18.5074, lng: 73.8077 }, Camp: { lat: 18.5122, lng: 73.8860 } } },
};

export function normaliseCity(raw: string): string | null {
  const key = raw.trim().toLowerCase();
  return Object.keys(CITIES).find((c) => c.toLowerCase() === key || CITIES[c]!.aliases.includes(key)) ?? null;
}

/** Coordinates for an address: the named area if we know it, otherwise the city centre. */
export function locate(city: string, address: string): Place {
  const entry = CITIES[city]!;
  const area = Object.keys(entry.areas).find((a) => address.toLowerCase().includes(a.toLowerCase()));
  return area ? entry.areas[area]! : entry.centre;
}

const ROAD_FACTOR = 1.3;
const SPEED_KMH = 25;

export function distanceKm(a: Place, b: Place): number {
  const rad = Math.PI / 180;
  const h = Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

export const travelMinutes = (a: Place, b: Place) => Math.ceil(((distanceKm(a, b) * ROAD_FACTOR) / SPEED_KMH) * 60);
