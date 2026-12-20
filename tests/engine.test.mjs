import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { createEngine, createMemoryStorage } = require("../frontend/engine.js");

function istToUtcDate(dateStr, hhmm) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const hh = parseInt(hhmm.slice(0, 2), 10);
  const mm = parseInt(hhmm.slice(2, 4), 10);
  const istOffsetMs = (5 * 60 + 30) * 60 * 1000;
  return new Date(Date.UTC(y, m - 1, d, hh, mm) - istOffsetMs);
}

function setupHarness(initialDateStr = "2026-12-20", initialHhmm = "0600") {
  let now = istToUtcDate(initialDateStr, initialHhmm);
  const storage = createMemoryStorage();
  const engine = createEngine({
    storage,
    clock: () => new Date(now.getTime()),
    demoGraceSeconds: 45,
    enableBroadcast: false,
  });

  const setTime = (dateStr, hhmm, addSeconds = 0) => {
    now = new Date(istToUtcDate(dateStr, hhmm).getTime() + addSeconds * 1000);
  };
  const advanceSeconds = (secs) => {
    now = new Date(now.getTime() + secs * 1000);
  };

  return { engine, storage, setTime, advanceSeconds, getNow: () => now };
}

function test(name, fn) {
  try {
    fn();
    console.log(`PASS: ${name}`);
  } catch (err) {
    console.error(`FAIL: ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

test("1 prime slot/day and 2 slots/day limits enforced", () => {
  const { engine } = setupHarness("2026-12-20", "0600");
  const h = engine.request("POST", "/hostels", { name: "Hostel 4" });
  assert.equal(h.status, 201);
  const u1 = engine.request("POST", "/join", { join_code: h.data.join_code, name: "Aarav", room: "204" });
  assert.equal(u1.status, 201);
  const tok = u1.data.token;

  // Book 1 prime slot today (07:00)
  const b1 = engine.request("POST", "/book", { geyser_id: "geyser-a", date: "2026-12-20", hhmm: "0700" }, tok);
  assert.equal(b1.status, 201);

  // Second prime slot same day (07:15) rejected
  const b2 = engine.request("POST", "/book", { geyser_id: "geyser-b", date: "2026-12-20", hhmm: "0715" }, tok);
  assert.equal(b2.status, 400);
  assert.match(b2.data.error, /Max 1 prime slot/i);

  // Non-prime slot same day (18:00) allowed (total 2/day)
  const b3 = engine.request("POST", "/book", { geyser_id: "geyser-a", date: "2026-12-20", hhmm: "1800" }, tok);
  assert.equal(b3.status, 201);

  // 3rd slot same day (18:30) rejected
  const b4 = engine.request("POST", "/book", { geyser_id: "geyser-b", date: "2026-12-20", hhmm: "1830" }, tok);
  assert.equal(b4.status, 400);
  assert.match(b4.data.error, /max 2 slots per day/i);
});

test("3 Prime Passes per rolling 7 days enforced", () => {
  const { engine, setTime } = setupHarness("2026-12-20", "0650");
  const h = engine.request("POST", "/hostels", { name: "Hostel 5" });
  const tok = engine.request("POST", "/join", { join_code: h.data.join_code, name: "Priya", room: "302" }).data.token;

  // Use prime pass 1 on Dec 20 (check in on time so no no-show strike)
  const b1 = engine.request("POST", "/book", { geyser_id: "geyser-a", date: "2026-12-20", hhmm: "0700" }, tok);
  assert.equal(b1.status, 201);
  assert.equal(engine.request("POST", "/checkin", { booking_sk: b1.data.booking.booking_sk }, tok).status, 200);

  // Use prime pass 2 on Dec 21 (check in on time)
  setTime("2026-12-21", "0650");
  const b2 = engine.request("POST", "/book", { geyser_id: "geyser-a", date: "2026-12-21", hhmm: "0700" }, tok);
  assert.equal(b2.status, 201);
  assert.equal(engine.request("POST", "/checkin", { booking_sk: b2.data.booking.booking_sk }, tok).status, 200);

  // Use prime pass 3 on Dec 22 (check in on time)
  setTime("2026-12-22", "0650");
  const b3 = engine.request("POST", "/book", { geyser_id: "geyser-a", date: "2026-12-22", hhmm: "0700" }, tok);
  assert.equal(b3.status, 201);
  assert.equal(engine.request("POST", "/checkin", { booking_sk: b3.data.booking.booking_sk }, tok).status, 200);

  // On Dec 23, 4th prime slot within 7 days rejected, non-prime allowed
  setTime("2026-12-23", "0550");
  const rejected = engine.request("POST", "/book", { geyser_id: "geyser-a", date: "2026-12-23", hhmm: "0700" }, tok);
  assert.equal(rejected.status, 400);
  assert.match(rejected.data.error, /3 Prime Passes/i);
  const nonPrime = engine.request("POST", "/book", { geyser_id: "geyser-a", date: "2026-12-23", hhmm: "0600" }, tok);
  assert.equal(nonPrime.status, 201);
  assert.equal(engine.request("POST", "/checkin", { booking_sk: nonPrime.data.booking.booking_sk }, tok).status, 200);

  // On Dec 27 (Dec 20 rolled out of [Dec 21..Dec 27]), prime pass is available again!
  setTime("2026-12-27", "0600");
  assert.equal(engine.request("POST", "/book", { geyser_id: "geyser-a", date: "2026-12-27", hhmm: "0700" }, tok).status, 201);
});

test("Double-booking rejected (slot conflict and same-time user conflict)", () => {
  const { engine } = setupHarness("2026-12-20", "0600");
  const h = engine.request("POST", "/hostels", { name: "Hostel 6" });
  const t1 = engine.request("POST", "/join", { join_code: h.data.join_code, name: "Aarav", room: "101" }).data.token;
  const t2 = engine.request("POST", "/join", { join_code: h.data.join_code, name: "Rohan", room: "102" }).data.token;

  assert.equal(engine.request("POST", "/book", { geyser_id: "geyser-a", date: "2026-12-20", hhmm: "0700" }, t1).status, 201);

  // Same user trying same time on another geyser rejected
  const sameTime = engine.request("POST", "/book", { geyser_id: "geyser-b", date: "2026-12-20", hhmm: "0700" }, t1);
  assert.equal(sameTime.status, 400);
  assert.match(sameTime.data.error, /octopus/i);

  // Second user trying to double-book geyser-a 0700 rejected with 409
  const conflict = engine.request("POST", "/book", { geyser_id: "geyser-a", date: "2026-12-20", hhmm: "0700" }, t2);
  assert.equal(conflict.status, 409);
});

test("Late cancel adds strike, 2 strikes trigger 48h Thanda Mode", () => {
  const { engine, setTime } = setupHarness("2026-12-20", "0600");
  const h = engine.request("POST", "/hostels", { name: "Hostel 7" });
  const tok = engine.request("POST", "/join", { join_code: h.data.join_code, name: "Kabir", room: "112" }).data.token;

  // Free cancel >= 30 min before 08:00 (at 07:00)
  const freeBk = engine.request("POST", "/book", { geyser_id: "geyser-a", date: "2026-12-20", hhmm: "0800" }, tok);
  assert.equal(freeBk.status, 201);
  const c1 = engine.request("POST", "/cancel", { booking_sk: freeBk.data.booking.booking_sk }, tok);
  assert.equal(c1.status, 200);
  assert.equal(c1.data.strike, false);

  // Strike 1: late cancel < 30 min before 08:00 (at 07:45)
  const bk1 = engine.request("POST", "/book", { geyser_id: "geyser-a", date: "2026-12-20", hhmm: "0800" }, tok);
  setTime("2026-12-20", "0745");
  const c2 = engine.request("POST", "/cancel", { booking_sk: bk1.data.booking.booking_sk }, tok);
  assert.equal(c2.status, 200);
  assert.equal(c2.data.strike, true);

  // Strike 2: late cancel < 30 min before 18:00 (at 17:45) -> triggers Thanda Mode for 48h
  const bk2 = engine.request("POST", "/book", { geyser_id: "geyser-a", date: "2026-12-20", hhmm: "1800" }, tok);
  assert.equal(bk2.status, 201);
  setTime("2026-12-20", "1745");
  const c3 = engine.request("POST", "/cancel", { booking_sk: bk2.data.booking.booking_sk }, tok);
  assert.equal(c3.status, 200);
  assert.equal(c3.data.strike, true);

  // Tomorrow prime slot blocked by Thanda Mode, non-prime still open!
  const blockedPrime = engine.request("POST", "/book", { geyser_id: "geyser-a", date: "2026-12-21", hhmm: "0700" }, tok);
  assert.equal(blockedPrime.status, 400);
  assert.match(blockedPrime.data.error, /Thanda Mode/i);

  const okNonPrime = engine.request("POST", "/book", { geyser_id: "geyser-a", date: "2026-12-21", hhmm: "0600" }, tok);
  assert.equal(okNonPrime.status, 201);
});

test("No-show release and fair waitlist promotion (fewest prime slots first)", () => {
  const { engine, setTime } = setupHarness("2026-12-19", "0650");
  const h = engine.request("POST", "/hostels", { name: "Hostel 8" });
  const tRohan = engine.request("POST", "/join", { join_code: h.data.join_code, name: "Rohan", room: "204" }).data.token;
  const tHeavy = engine.request("POST", "/join", { join_code: h.data.join_code, name: "Heavy", room: "101" }).data.token;
  const tAman = engine.request("POST", "/join", { join_code: h.data.join_code, name: "Aman", room: "108" }).data.token;

  // Heavy used 1 prime slot earlier this week (Dec 19) and checked in on time
  const heavyPrev = engine.request("POST", "/book", { geyser_id: "geyser-c", date: "2026-12-19", hhmm: "0700" }, tHeavy);
  assert.equal(heavyPrev.status, 201);
  assert.equal(engine.request("POST", "/checkin", { booking_sk: heavyPrev.data.booking.booking_sk }, tHeavy).status, 200);

  // Next morning (Dec 20): Rohan books 07:00 today on geyser-a
  setTime("2026-12-20", "0600");
  assert.equal(engine.request("POST", "/book", { geyser_id: "geyser-a", date: "2026-12-20", hhmm: "0700" }, tRohan).status, 201);

  // Heavy joins waitlist first, Aman joins second (with 0 prime slots used this week)
  assert.equal(engine.request("POST", "/waitlist", { geyser_id: "geyser-a", date: "2026-12-20", hhmm: "0700" }, tHeavy).status, 201);
  setTime("2026-12-20", "0601");
  assert.equal(engine.request("POST", "/waitlist", { geyser_id: "geyser-a", date: "2026-12-20", hhmm: "0700" }, tAman).status, 201);

  // Advance past Rohan's 07:00 + 10m grace -> 07:10:05
  setTime("2026-12-20", "0710", 5);
  const swept = engine.sweepAllHostels();
  assert.equal(swept, true);

  // Idempotent second sweep returns false
  assert.equal(engine.sweepAllHostels(), false);

  // Aman won the promotion (0 prime passes vs Heavy's 1)!
  const boardAman = engine.request("GET", "/board?date=2026-12-20", {}, tAman);
  const slot0700 = boardAman.data.slots.find((s) => s.geyser_id === "geyser-a" && s.hhmm === "0700");
  assert.equal(slot0700.state, "mine");
  assert.equal(slot0700.booking.promoted, true);

  // Rohan is on Thanda Club with -2 score and 1 no-show
  assert.equal(boardAman.data.leaderboards.thanda_club[0].name, "Rohan");
  assert.equal(boardAman.data.leaderboards.thanda_club[0].no_shows, 1);
  assert.equal(boardAman.data.leaderboards.thanda_club[0].score, -2);
});

test("Geyser status transitions (COLD -> HEATING -> HOT -> IN_USE -> STAYING_HOT) and hot handoff", () => {
  const { engine, setTime } = setupHarness("2026-12-20", "0640");
  const h = engine.request("POST", "/hostels", { name: "Hostel 9" });
  const t1 = engine.request("POST", "/join", { join_code: h.data.join_code, name: "Aarav", room: "204" }).data.token;
  const t2 = engine.request("POST", "/join", { join_code: h.data.join_code, name: "Priya", room: "302" }).data.token;

  const b1 = engine.request("POST", "/book", { geyser_id: "geyser-a", date: "2026-12-20", hhmm: "0700" }, t1).data.booking;
  const b2 = engine.request("POST", "/book", { geyser_id: "geyser-a", date: "2026-12-20", hhmm: "0715" }, t2).data.booking;

  // Initially COLD
  let gA = engine.request("GET", "/board?date=2026-12-20", {}, t1).data.geysers.find((g) => g.id === "geyser-a");
  assert.equal(gA.status, "COLD");

  // Check in at 06:50 (10 mins before 07:00) -> HEATING
  setTime("2026-12-20", "0650");
  const ci1 = engine.request("POST", "/checkin", { booking_sk: b1.booking_sk }, t1);
  assert.equal(ci1.status, 200);
  assert.equal(ci1.data.hot_handoff, false);

  gA = engine.request("GET", "/board?date=2026-12-20", {}, t1).data.geysers.find((g) => g.id === "geyser-a");
  assert.equal(gA.status, "HEATING");
  assert.ok(gA.ready_at);

  // At 07:02 (after 10m heat & >= slot_start) -> IN_USE
  setTime("2026-12-20", "0702");
  gA = engine.request("GET", "/board?date=2026-12-20", {}, t1).data.geysers.find((g) => g.id === "geyser-a");
  assert.equal(gA.status, "IN_USE");

  // Tap DONE at 07:08 -> STAYING_HOT
  setTime("2026-12-20", "0708");
  assert.equal(engine.request("POST", "/done", { booking_sk: b1.booking_sk }, t1).status, 200);
  gA = engine.request("GET", "/board?date=2026-12-20", {}, t2).data.geysers.find((g) => g.id === "geyser-a");
  assert.equal(gA.status, "STAYING_HOT");
  assert.ok(gA.hot_until);

  // Priya checks in at 07:10 while STAYING_HOT -> Hot Handoff! Skips HEATING -> HOT (before 07:15)!
  setTime("2026-12-20", "0710");
  const ci2 = engine.request("POST", "/checkin", { booking_sk: b2.booking_sk }, t2);
  assert.equal(ci2.status, 200);
  assert.equal(ci2.data.hot_handoff, true);

  gA = engine.request("GET", "/board?date=2026-12-20", {}, t2).data.geysers.find((g) => g.id === "geyser-a");
  assert.equal(gA.status, "HOT");
});

test("Demo seed and near-expiry booking auto-release in 45s", () => {
  const { engine, advanceSeconds } = setupHarness("2026-12-20", "1200");
  const h = engine.request("POST", "/hostels", { name: "Demo Hostel" });
  const tok = engine.request("POST", "/join", { join_code: h.data.join_code, name: "Judge", room: "100" }).data.token;

  const seed = engine.request("POST", "/demo/seed", {}, tok);
  assert.equal(seed.status, 200);
  assert.equal(seed.data.demo_grace_seconds, 45);

  const near = engine.request("POST", "/book", { near_expiry: true }, tok);
  assert.equal(near.status, 201);

  // Advance 46s -> Rohan (07:00) and Judge's near-expiry booking auto-release
  advanceSeconds(46);
  assert.equal(engine.sweepAllHostels(), true);

  const board = engine.request("GET", "/board", {}, tok).data;
  const g1Slot0700 = board.slots.find((s) => s.geyser_id === "geyser-a" && s.hhmm === "0700");
  assert.equal(g1Slot0700.booking.user_name, "Aman");
  assert.equal(g1Slot0700.booking.promoted, true);
});
