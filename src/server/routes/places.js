const { timingSafeEqual } = require("node:crypto");
const { Router } = require("express");
const { createPlacesClient, PlacesError } = require("../places");

const router = Router();
const allowances = new Map();
const WINDOW_MS = 60_000;
const LIMITS = { search: 10, route: 12, photo: 36 };
let nextCleanup = 0;
function authorize(req, res, next) {
  const token = req.get("x-helix-places-token") || "";
  const expected = process.env.HELIX_PLACES_SHARED_TOKEN;
  const candidate = Buffer.from(token);
  if (!expected || candidate.length !== Buffer.byteLength(expected) ||
      !timingSafeEqual(candidate, Buffer.from(expected))) {
    return res.status(401).json({ error: "Authentication required." });
  }
  return next();
}

router.use((req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  next();
}, authorize);

function limit(res, action) {
  const now = Date.now();
  if (now >= nextCleanup) {
    for (const [id, allowance] of allowances) {
      if (now >= allowance.expires) allowances.delete(id);
    }
    nextCleanup = now + WINDOW_MS;
  }
  let allowance = allowances.get(action);
  if (!allowance || now >= allowance.expires) {
    allowance = { expires: now + WINDOW_MS, count: 0 };
    allowances.set(action, allowance);
  }
  if (allowance.count >= LIMITS[action]) {
    res.set("Retry-After", String(Math.ceil((allowance.expires - now) / 1000)));
    res.status(429).json({ error: "Too many Places requests. Try again in a minute." });
    return false;
  }
  allowance.count += 1;
  return true;
}

for (const action of Object.keys(LIMITS)) {
  router.post("/" + action, async (req, res) => {
    if (!limit(res, action)) return;
    try {
      const client = createPlacesClient({ key: process.env.GOOGLE_MAPS_API_KEY });
      res.json(await client[action](req.body || {}));
    } catch (error) {
      if (error instanceof PlacesError) {
        res.status(error.status).json({ error: error.message });
        return;
      }
      res.status(502).json({ error: "Google Maps could not complete the request. Try again." });
    }
  });
}

module.exports = router;
