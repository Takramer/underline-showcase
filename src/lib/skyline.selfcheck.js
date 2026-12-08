// Run: node src/lib/skyline.selfcheck.js

import assert from "node:assert/strict";
import { cityForZone, skyAt } from "./skyline.js";

const us = {
  "America/New_York": "New York",
  "America/Detroit": "New York",
  "America/Indiana/Indianapolis": "New York",
  "America/Indiana/Marengo": "New York",
  "America/Indiana/Petersburg": "New York",
  "America/Indiana/Vevay": "New York",
  "America/Indiana/Vincennes": "New York",
  "America/Indiana/Winamac": "New York",
  "America/Kentucky/Louisville": "New York",
  "America/Kentucky/Monticello": "New York",
  "America/Chicago": "Chicago",
  "America/Indiana/Knox": "Chicago",
  "America/Indiana/Tell_City": "Chicago",
  "America/Menominee": "Chicago",
  "America/North_Dakota/Beulah": "Chicago",
  "America/North_Dakota/Center": "Chicago",
  "America/North_Dakota/New_Salem": "Chicago",
  "America/Denver": "Denver",
  "America/Boise": "Denver",
  "America/Phoenix": "Denver",
  "America/Los_Angeles": "Los Angeles",
  "America/Anchorage": "New York",
  "America/Juneau": "New York",
  "America/Sitka": "New York",
  "America/Nome": "New York",
  "America/Yakutat": "New York",
  "America/Metlakatla": "New York",
  "America/Adak": "New York",
  "Pacific/Honolulu": "New York",
  "America/Puerto_Rico": "New York",
  "America/St_Thomas": "New York",
  "Pacific/Guam": "New York",
  "Pacific/Pago_Pago": "New York",
};

for (const [zone, city] of Object.entries(us)) {
  assert.equal(cityForZone(zone), city, zone);
}

assert.equal(cityForZone("Europe/London"), "London");
assert.equal(cityForZone("Europe/Paris"), "London");
assert.equal(cityForZone("Africa/Johannesburg"), "London");
assert.equal(cityForZone("Asia/Hong_Kong"), "Hong Kong");
assert.equal(cityForZone("Asia/Tokyo"), "Hong Kong");
assert.equal(cityForZone("Australia/Sydney"), "Hong Kong");
assert.equal(cityForZone("Pacific/Auckland"), "Hong Kong");
assert.equal(cityForZone("America/Toronto"), "New York");
assert.equal(cityForZone("America/Sao_Paulo"), "New York");
assert.equal(cityForZone(""), "New York");
assert.equal(cityForZone(undefined), "New York");

// The sun and moon: day is 6 to 18, each body crosses left to right and is
// highest mid-span, and it never leaves the drawing (0..240 wide, sky above 58).
assert.deepEqual(skyAt(12), { night: false, x: 120, y: 4 }, "noon: sun overhead");
assert.deepEqual(skyAt(0), { night: true, x: 120, y: 4 }, "midnight: moon overhead");
assert.equal(skyAt(6).night, false); assert.equal(skyAt(5.99).night, true);
assert.equal(skyAt(18).night, true); assert.equal(skyAt(17.99).night, false);
assert.ok(skyAt(7).x < skyAt(12).x && skyAt(12).x < skyAt(17).x, "sun moves left to right");
assert.ok(skyAt(19).x < skyAt(23).x && skyAt(1).x < skyAt(5).x, "moon moves left to right");
for (let h = 0; h < 24; h += 0.25) {
  const p = skyAt(h);
  assert.ok(p.x >= 20 && p.x <= 220 && p.y >= 4 && p.y <= 34, `in frame at ${h}`);
}
assert.deepEqual(skyAt(36), skyAt(12), "hours wrap");
console.log("skyline: zones map to cities; sun and moon stay in frame");
