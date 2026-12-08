// Which skyline an empty state draws. The browser timezone is the only
// signal — no geolocation, no permission prompt. Read once per page load
// so the drawing cannot swap mid-session.
//
// ponytail: explicit IANA sets. A zone a browser actually returns that
// belongs in a band gets added here; everything else is New York.

const NEW_YORK = new Set([
  "America/New_York",
  "America/Detroit",
  "America/Indiana/Indianapolis",
  "America/Indiana/Marengo",
  "America/Indiana/Petersburg",
  "America/Indiana/Vevay",
  "America/Indiana/Vincennes",
  "America/Indiana/Winamac",
  "America/Kentucky/Louisville",
  "America/Kentucky/Monticello",
  // Other America/* zones on the same eastern clock.
  "America/Toronto",
  "America/Iqaluit",
  "America/Thunder_Bay",
  "America/Atikokan",
  "America/Nassau",
  "America/Grand_Turk",
]);

const CHICAGO = new Set([
  "America/Chicago",
  "America/Indiana/Knox",
  "America/Indiana/Tell_City",
  "America/Menominee",
  "America/North_Dakota/Beulah",
  "America/North_Dakota/Center",
  "America/North_Dakota/New_Salem",
  "America/Winnipeg",
  "America/Rainy_River",
  "America/Rankin_Inlet",
  "America/Resolute",
  "America/Regina",
  "America/Swift_Current",
]);

// Mountain, including Arizona (no DST) and Boise. This is the MST drawing.
const DENVER = new Set([
  "America/Denver",
  "America/Boise",
  "America/Phoenix",
  "America/Shiprock",
  "America/Edmonton",
  "America/Cambridge_Bay",
  "America/Inuvik",
  "America/Creston",
  "America/Dawson_Creek",
  "America/Fort_Nelson",
]);

const LOS_ANGELES = new Set([
  "America/Los_Angeles",
]);

// US territories in the Pacific/* region. They are not Hong Kong, and they
// are not Pacific Time, so they fall through to New York.
const US_PACIFIC_REGION = new Set([
  "Pacific/Honolulu",
  "Pacific/Guam",
  "Pacific/Pago_Pago",
  "Pacific/Midway",
  "Pacific/Wake",
  "Pacific/Johnston",
]);

/** @param {string} zone IANA name, e.g. America/New_York */
export function cityForZone(zone) {
  if (NEW_YORK.has(zone)) return "New York";
  if (CHICAGO.has(zone)) return "Chicago";
  if (DENVER.has(zone)) return "Denver";
  if (LOS_ANGELES.has(zone)) return "Los Angeles";
  if (typeof zone !== "string" || zone.length === 0) return "New York";
  if (zone.startsWith("Europe/") || zone.startsWith("Africa/")) return "London";
  if (zone.startsWith("Asia/") || zone.startsWith("Australia/")) return "Hong Kong";
  if (zone.startsWith("Pacific/") && !US_PACIFIC_REGION.has(zone)) return "Hong Kong";
  return "New York";
}

function browserZone() {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return typeof zone === "string" ? zone : "";
  } catch {
    return "";
  }
}

let sessionCity = "";

/** City for this page load. The first read wins. */
export function cityForSession() {
  if (!sessionCity) sessionCity = cityForZone(browserZone());
  return sessionCity;
}

/**
 * Where the sun or moon sits over the skyline at `hour` (0 to 24, local).
 * Day runs 6 to 18. Either body rises on the left, tops out mid-span and sets
 * on the right, in the drawing's own coordinates (ground at y=58, 240 wide).
 * Pure, so the self-check can pin it.
 */
export function skyAt(hour) {
  const h = ((Number(hour) % 24) + 24) % 24;
  const night = h < 6 || h >= 18;
  const t = night ? ((h + 6) % 24) / 12 : (h - 6) / 12;   // 0 at rise, 1 at set
  return { night, x: Math.round(20 + t * 200), y: Math.round(34 - Math.sin(Math.PI * t) * 30) };
}
