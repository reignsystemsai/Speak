const TILE_API = "https://tile.googleapis.com";
const TILE_SIZE = 256;
const SIZE = 384;
const MARGIN = 46;
const MAX_LAT = 85.05112878;
const DARK_STYLE = [
  { elementType: "geometry", stylers: [{ color: "#242024" }] },
  { elementType: "labels.text.fill", stylers: [{ color: "#d6cfd4" }] },
  { elementType: "labels.text.stroke", stylers: [{ color: "#242024" }] },
  { featureType: "road", elementType: "geometry", stylers: [{ color: "#565057" }] },
  { featureType: "water", elementType: "geometry", stylers: [{ color: "#100f12" }] },
  { featureType: "poi", elementType: "labels.icon", stylers: [{ visibility: "off" }] }
];
let mapSession;

function decodePolyline(encoded) {
  const points = [];
  let index = 0;
  let lat = 0;
  let lng = 0;
  function readDelta() {
    let value = 0;
    for (let shift = 0; shift <= 30 && index < encoded.length; shift += 5) {
      const next = encoded.charCodeAt(index++) - 63;
      if (next < 0 || next > 63) break;
      value |= (next & 31) << shift;
      if (next < 32) return value & 1 ? ~(value >>> 1) : value >>> 1;
    }
    throw new Error("Invalid route geometry");
  }
  while (index < encoded.length) {
    lat += readDelta();
    lng += readDelta();
    if (Math.abs(lat) > 9e6 || Math.abs(lng) > 18e6) throw new Error("Invalid route coordinates");
    points.push([lat / 1e5, lng / 1e5]);
  }
  if (points.length < 2) throw new Error("Missing route geometry");
  return points;
}

function mod(value, size) {
  return ((value % size) + size) % size;
}

function viewport(encoded) {
  const coordinates = decodePolyline(encoded);
  let previousX;
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  const projected = coordinates.map(([lat, lng]) => {
    const wrappedX = (lng + 180) / 360;
    const x = previousX === undefined ? wrappedX : wrappedX + Math.round(previousX - wrappedX);
    previousX = x;
    const latitude = Math.max(-MAX_LAT, Math.min(MAX_LAT, lat)) * Math.PI / 180;
    const y = (1 - Math.asinh(Math.tan(latitude)) / Math.PI) / 2;
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
    return [x, y];
  });
  const span = Math.max(maxX - minX, maxY - minY, Number.EPSILON);
  const zoom = Math.max(1, Math.min(17, Math.floor(Math.log2((SIZE - 2 * MARGIN) / (TILE_SIZE * span)))));
  const grid = 2 ** zoom;
  const world = TILE_SIZE * grid;
  const left = Math.round((minX + maxX) * world / 2 - SIZE / 2);
  const top = Math.max(0, Math.min(world - SIZE, Math.round((minY + maxY) * world / 2 - SIZE / 2)));
  const tiles = [];
  for (let y = Math.floor(top / TILE_SIZE); y <= Math.floor((top + SIZE - 1) / TILE_SIZE); y += 1) {
    for (let x = Math.floor(left / TILE_SIZE); x <= Math.floor((left + SIZE - 1) / TILE_SIZE); x += 1) {
      tiles.push({ x: mod(x, grid), y, left: x * TILE_SIZE - left, top: y * TILE_SIZE - top });
    }
  }
  const latAt = y => Math.atan(Math.sinh(Math.PI * (1 - 2 * y / world))) * 180 / Math.PI;
  const lonAt = x => mod(x / world, 1) * 360 - 180;
  return {
    zoom, tiles, points: projected.map(([x, y]) => [Math.round(x * world - left), Math.round(y * world - top)]),
    bounds: { north: latAt(top), south: latAt(top + SIZE), west: lonAt(left), east: lonAt(left + SIZE) }
  };
}

async function getSession(key, fetchImpl) {
  if (mapSession?.key === key && mapSession.expiresAt > Date.now() + 60_000) return mapSession.token;
  const url = new URL("/v1/createSession", TILE_API);
  url.searchParams.set("key", key);
  const response = await fetchImpl(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mapType: "roadmap", language: "en-US", region: "US", styles: DARK_STYLE }),
    signal: AbortSignal.timeout(3500),
    redirect: "error"
  });
  if (!response.ok) throw new Error("Map tile session unavailable");
  const { session, expiry, tileWidth, tileHeight } = await response.json();
  if (typeof session !== "string" || !session || tileWidth !== TILE_SIZE || tileHeight !== TILE_SIZE) {
    throw new Error("Unsupported map tile session");
  }
  mapSession = { key, token: session, expiresAt: Number(expiry) * 1000 };
  return session;
}

async function renderRouteMap(encoded, key, fetchImpl = fetch) {
  const view = viewport(encoded);
  const session = await getSession(key, fetchImpl);
  async function get(path, params = {}) {
    const url = new URL(path, TILE_API);
    url.search = new URLSearchParams({ ...params, key, session });
    const reply = await fetchImpl(url, { signal: AbortSignal.timeout(4500), redirect: "error" });
    if (!reply.ok) throw new Error("Map tiles unavailable");
    return reply;
  }

  const [info, tiles] = await Promise.all([
    get("/tile/v1/viewport", { zoom: view.zoom, ...view.bounds }).then(reply => reply.json()),
    Promise.all(view.tiles.map(async tile => {
      const reply = await get(`/v1/2dtiles/${view.zoom}/${tile.x}/${tile.y}`);
      const type = reply.headers.get("content-type");
      if (type !== "image/png" && type !== "image/jpeg") throw new Error("Invalid tile format");
      const bytes = Buffer.from(await reply.arrayBuffer());
      if (bytes.length > 280_000) throw new Error("Oversized map tile");
      return { left: tile.left, top: tile.top, image: `data:${type};base64,${bytes.toString("base64")}` };
    }))
  ]);
  if (typeof info.copyright !== "string" || !info.copyright.trim()) throw new Error("Map attribution unavailable");
  return { size: SIZE, tileSize: TILE_SIZE, points: view.points, tiles, copyright: info.copyright };
}

module.exports = { renderRouteMap, viewport };
