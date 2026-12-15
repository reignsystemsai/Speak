const { renderRouteMap } = require("./route-map");

const PLACES_URL = "https://places.googleapis.com/v1/";
const ROUTES_URL = "https://routes.googleapis.com/directions/v2:computeRoutes";
const PLACE_ID = /^[\w-]{1,255}$/;
const PHOTO_RESOURCE = /^places\/[\w-]{1,255}\/photos\/[\w-]{1,1200}$/;
const SEARCH_FIELDS = [
  "places.id", "places.displayName", "places.formattedAddress", "places.location",
  "places.rating", "places.currentOpeningHours.openNow", "places.nationalPhoneNumber",
  "places.internationalPhoneNumber", "places.photos", "places.attributions", "routingSummaries"
].join(",");

class PlacesError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function readOrigin(origin) {
  const { latitude, longitude } = origin || {};
  if (!Number.isFinite(latitude) || Math.abs(latitude) > 90 ||
      !Number.isFinite(longitude) || Math.abs(longitude) > 180) {
    throw new PlacesError(400, "Allow location access to search from your current location.");
  }
  return { latitude, longitude };
}

function readPlaceId(placeId) {
  if (typeof placeId !== "string" || !PLACE_ID.test(placeId)) {
    throw new PlacesError(400, "Choose a place from the search results.");
  }
  return placeId;
}

function httpsUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

function mapPlace(place, leg) {
  const photo = place.photos?.[0];
  return {
    id: place.id,
    name: place.displayName.text,
    address: place.formattedAddress ?? null,
    rating: Number.isFinite(place.rating) ? place.rating : null,
    openNow: typeof place.currentOpeningHours?.openNow === "boolean" ? place.currentOpeningHours.openNow : null,
    distanceMeters: Number.isFinite(leg?.distanceMeters) ? leg.distanceMeters : null,
    phone: place.nationalPhoneNumber ?? place.internationalPhoneNumber ?? null,
    dialNumber: place.internationalPhoneNumber ?? place.nationalPhoneNumber ?? null,
    photo: PHOTO_RESOURCE.test(photo?.name ?? "") ? {
      resource: photo.name,
      credits: (photo.authorAttributions ?? []).map(author => ({
        name: author.displayName, url: httpsUrl(author.uri)
      }))
    } : null,
    credits: (place.attributions ?? []).map(provider => ({
      name: provider.provider, url: httpsUrl(provider.providerUri)
    }))
  };
}

function createPlacesClient({ key, fetchImpl = fetch }) {
  async function google(url, options = {}, fields) {
    if (!key) throw new PlacesError(503, "Google Places is not configured.");
    const response = await fetchImpl(url, {
      ...options,
      headers: {
        "X-Goog-Api-Key": key,
        ...(fields && { "X-Goog-FieldMask": fields }),
        ...options.headers
      },
      signal: AbortSignal.timeout(9000),
      redirect: "error"
    }).catch(() => { throw new PlacesError(502, "Google Maps could not be reached. Try again."); });
    if (!response.ok) throw new PlacesError(502, "Google Maps could not complete the request. Try again.");
    return response;
  }

  function post(url, body, fields) {
    return google(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    }, fields).then(response => response.json());
  }

  async function search({ query, origin: rawOrigin } = {}) {
    const origin = readOrigin(rawOrigin);
    const textQuery = typeof query === "string" ? query.trim() : "";
    if (!textQuery || textQuery.length > 250) {
      throw new PlacesError(400, "Enter a place or type of place to search for.");
    }
    const result = await post(PLACES_URL + "places:searchText", {
      textQuery,
      pageSize: 6,
      locationBias: { circle: { center: origin, radius: 15000 } },
      routingParameters: { origin, travelMode: "DRIVE" }
    }, SEARCH_FIELDS);
    const places = (result.places ?? []).flatMap((place, index) => (
      PLACE_ID.test(place.id ?? "") && place.displayName?.text
        ? [mapPlace(place, result.routingSummaries?.[index]?.legs?.[0])]
        : []
    ));
    return { places };
  }

  async function route({ placeId, origin: rawOrigin } = {}) {
    const origin = readOrigin(rawOrigin);
    const id = readPlaceId(placeId);
    const result = await post(ROUTES_URL, {
      origin: { location: { latLng: origin } },
      destination: { placeId: id },
      travelMode: "DRIVE",
      routingPreference: "TRAFFIC_AWARE",
      polylineQuality: "OVERVIEW"
    }, "routes.distanceMeters,routes.duration,routes.polyline.encodedPolyline");
    const route = result.routes?.[0];
    if (!Number.isFinite(route?.distanceMeters) || !/^\d+(?:\.\d+)?s$/.test(route?.duration ?? "") ||
        !route?.polyline?.encodedPolyline) {
      throw new PlacesError(404, "Google Maps could not find a driving route to this place.");
    }
    const map = await renderRouteMap(route.polyline.encodedPolyline, key, fetchImpl).catch(() => null);
    return {
      distanceMeters: route.distanceMeters,
      durationSeconds: Number.parseFloat(route.duration),
      map
    };
  }

  async function photo({ resource } = {}) {
    if (typeof resource !== "string" || !PHOTO_RESOURCE.test(resource)) {
      throw new PlacesError(400, "Choose a photo from the search results.");
    }
    const response = await google(PLACES_URL + resource + "/media?maxWidthPx=600&skipHttpRedirect=true");
    const { photoUri } = await response.json();
    let url;
    try {
      url = new URL(photoUri);
    } catch {
      throw new PlacesError(502, "Google Maps did not return a photo.");
    }
    if (url.protocol !== "https:" || !/(^|\.)googleusercontent\.com$/.test(url.hostname) ||
        url.username || url.password || url.port) {
      throw new PlacesError(502, "Google Maps did not return a photo.");
    }
    return { url: url.href };
  }

  return { search, route, photo };
}

module.exports = { createPlacesClient, PlacesError, readOrigin, readPlaceId };
