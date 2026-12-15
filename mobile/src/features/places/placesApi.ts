import { authenticatedRequest } from '../../services/api';

const PLACES_BASE_URL = (
  process.env.EXPO_PUBLIC_PLACES_API_BASE_URL?.trim() || 'https://speak-backend-ykte.onrender.com'
).replace(/\/+$/, '');

export type Coordinates = { latitude: number; longitude: number };
export type Credit = { name: string; url: string | null };
export type Place = {
  id: string;
  name: string;
  address: string | null;
  rating: number | null;
  openNow: boolean | null;
  distanceMeters: number | null;
  phone: string | null;
  dialNumber: string | null;
  photo: { resource: string; credits: Credit[] } | null;
  credits: Credit[];
};
export type RouteMap = {
  size: number;
  tileSize: number;
  points: [number, number][];
  tiles: { left: number; top: number; image: string }[];
  copyright: string;
};
export type DrivingRoute = {
  distanceMeters: number;
  durationSeconds: number;
  map: RouteMap | null;
};

function placesRequest<T>(action: string, body: object) {
  return authenticatedRequest<T>('/api/v1/places/' + action, {
    method: 'POST',
    body: JSON.stringify(body),
  }, PLACES_BASE_URL);
}

export function findPlaces(query: string, origin: Coordinates) {
  return placesRequest<{ places: Place[] }>('search', { query, origin });
}

export function getDrivingRoute(placeId: string, origin: Coordinates) {
  return placesRequest<DrivingRoute>('route', { placeId, origin });
}

export function getPhoto(resource: string) {
  return placesRequest<{ url: string }>('photo', { resource });
}

export function formatMiles(meters: number | null) {
  return meters === null ? null : (meters / 1609.344).toFixed(1) + ' mi';
}

export function mapsDirections(place: Place, apple: boolean) {
  const address = [place.name, place.address].filter(Boolean).join(', ');
  if (apple) {
    return 'https://maps.apple.com/?' + new URLSearchParams({ daddr: address, dirflg: 'd' });
  }
  return 'https://www.google.com/maps/dir/?' + new URLSearchParams({
    api: '1',
    destination: address,
    destination_place_id: place.id,
    travelmode: 'driving',
    dir_action: 'navigate',
  });
}

export function phoneLink(number: string | null) {
  const sanitized = number?.replace(/[^+\d]/g, '');
  return sanitized && /^\+?\d{3,18}$/.test(sanitized) ? 'tel:' + sanitized : null;
}
