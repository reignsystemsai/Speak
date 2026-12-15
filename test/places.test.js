const assert = require("node:assert/strict");
const test = require("node:test");
const { createPlacesClient } = require("../src/server/places");
const { viewport } = require("../src/server/route-map");

const origin = { latitude: 25.76, longitude: -80.19 };
const sampleLine = "_p~iF~ps|U_ulLnnqC_mqNvxq`@";

test("Places sends current location and keeps missing status separate from closed", async () => {
  const client = createPlacesClient({
    key: "test-key",
    fetchImpl: async (url, options) => {
      assert.equal(String(url), "https://places.googleapis.com/v1/places:searchText");
      assert.equal(options.headers["X-Goog-Api-Key"], "test-key");
      assert.match(options.headers["X-Goog-FieldMask"], /routingSummaries/);
      const body = JSON.parse(options.body);
      assert.deepEqual(body.locationBias.circle.center, origin);
      assert.deepEqual(body.routingParameters.origin, origin);
      return Response.json({
        places: [
          { id: "place1", displayName: { text: "First" }, currentOpeningHours: { openNow: false } },
          { id: "place2", displayName: { text: "Second" } }
        ],
        routingSummaries: [{ legs: [{ distanceMeters: 1800 }] }, {}]
      });
    }
  });
  const { places } = await client.search({ query: "restaurants near me", origin });
  assert.deepEqual(places.map(place => [place.name, place.openNow, place.distanceMeters]), [
    ["First", false, 1800], ["Second", null, null]
  ]);
  await assert.rejects(client.search({ query: "restaurants" }), { status: 400 });
});

test("the route preview bounds fit the encoded route and request only visible tiles", () => {
  const view = viewport(sampleLine);
  assert.equal(view.points.length, 3);
  assert.ok(view.tiles.length <= 9);
  for (const point of view.points) assert.ok(point.every(value => value >= 0 && value <= 384));
});

test("Routes draws a bounded Google map using the server key and returns attribution", async () => {
  const requests = [];
  const client = createPlacesClient({
    key: "test-key",
    fetchImpl: async (rawUrl, options) => {
      const url = new URL(rawUrl);
      requests.push(url.pathname);
      if (url.hostname === "routes.googleapis.com") {
        assert.equal(options.headers["X-Goog-Api-Key"], "test-key");
        assert.deepEqual(JSON.parse(options.body).destination, { placeId: "place1" });
        return Response.json({
          routes: [{ distanceMeters: 1200, duration: "228s", polyline: { encodedPolyline: sampleLine } }]
        });
      }
      assert.equal(url.hostname, "tile.googleapis.com");
      assert.equal(url.searchParams.get("key"), "test-key");
      if (url.pathname === "/v1/createSession") {
        return Response.json({ session: "mock-session", expiry: Date.now() / 1000 + 600, tileWidth: 256, tileHeight: 256 });
      }
      assert.equal(url.searchParams.get("session"), "mock-session");
      if (url.pathname === "/tile/v1/viewport") return Response.json({ copyright: "Map data © Fixture" });
      return new Response(Buffer.from([1, 2, 3]), { headers: { "Content-Type": "image/png" } });
    }
  });
  const route = await client.route({ placeId: "place1", origin });
  assert.equal(route.durationSeconds, 228);
  assert.equal(route.distanceMeters, 1200);
  assert.equal(route.map.copyright, "Map data © Fixture");
  assert.ok(route.map.tiles.length >= 1 && route.map.tiles.length <= 9);
  assert.ok(requests.some(path => path.startsWith("/v1/2dtiles/")));
  assert.doesNotMatch(JSON.stringify(route), /test-key|mock-session/);
});
