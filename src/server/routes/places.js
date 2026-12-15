const { timingSafeEqual } = require("node:crypto");
const { Router } = require("express");
const { createPlacesClient, PlacesError } = require("../places");
const { createClient } = require("@supabase/supabase-js");
const { requireUser } = require("../supabase");

const router = Router();
const allowances = new Map();
const WINDOW_MS = 60_000;
const LIMITS = { search: 10, route: 12, photo: 36 };
let nextCleanup = 0;
let placesAuth;

async function authorizeApp(req, res, next) {
  const url = process.env.SPEAK_PLACES_SUPABASE_URL;
  const publishableKey = process.env.SPEAK_PLACES_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !publishableKey) return requireUser(req, res, () => finishAuth(req.interpreterUser));
  placesAuth ??= createClient(url, publishableKey, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false }
  });
  const authorization = req.get("authorization") || "";
  const accessToken = authorization.match(/^Bearer ([\w.-]{40,3500})$/)?.[1];
  if (!accessToken) return res.status(401).json({ error: "Authentication required." });
  const { data, error } = await placesAuth.auth.getUser(accessToken);
  if (error || !data.user) return res.status(401).json({ error: "Invalid or expired session." });
  return finishAuth(data.user);

  function finishAuth(user) {
    if (user.is_anonymous) return res.status(403).json({ error: "Sign in to use Places." });
    req.interpreterUser = user;
    return next();
  }
}

function authorize(req, res, next) {
  const token = req.get("x-helix-places-token");
  if (!token) return authorizeApp(req, res, next);
  const expected = process.env.HELIX_PLACES_SHARED_TOKEN;
  const candidate = Buffer.from(token);
  if (!expected || candidate.length !== Buffer.byteLength(expected) ||
      !timingSafeEqual(candidate, Buffer.from(expected))) {
    return res.status(401).json({ error: "Authentication required." });
  }
  req.helixPlaces = true;
  return next();
}

router.use((req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  next();
}, authorize);

function limit(req, res, action) {
  const now = Date.now();
  if (now >= nextCleanup) {
    for (const [id, allowance] of allowances) {
      if (now >= allowance.expires) allowances.delete(id);
    }
    nextCleanup = now + WINDOW_MS;
  }
  const id = (req.helixPlaces ? "helix" : req.interpreterUser.id) + ":" + action;
  let allowance = allowances.get(id);
  if (!allowance || now >= allowance.expires) {
    allowance = { expires: now + WINDOW_MS, count: 0 };
    allowances.set(id, allowance);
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
    if (!limit(req, res, action)) return;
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
