(function (root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.GaramEngine = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const HOSTEL_KEY_PREFIX = "garam_pani_hostel_";
  const CHANNEL_NAME = "garam_pani_queue";
  const JOIN_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

  const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;
  const SLOT_MINUTES = 15;
  const GRACE_SECONDS = 600;
  const HEAT_MINUTES = 10;
  const STAY_HOT_MINUTES = 20;
  const PRIME_START = "06:30";
  const PRIME_END = "09:00";
  const BOOKABLE_WINDOWS = [
    ["06:00", "10:00"],
    ["18:00", "21:00"],
  ];

  const MAX_SLOTS_PER_DAY = 2;
  const MAX_PRIME_PER_DAY = 1;
  const MAX_PRIME_PASSES_7D = 3;
  const FREE_CANCEL_MINUTES = 30;
  const STRIKE_WINDOW_DAYS = 7;
  const THANDA_MODE_STRIKE_THRESHOLD = 2;
  const THANDA_MODE_HOURS = 48;

  const DEFAULT_GEYSERS = [
    { id: "geyser-a", name: "Geyser A - Ground" },
    { id: "geyser-b", name: "Geyser B - 1st Floor" },
    { id: "geyser-c", name: "Geyser C - 2nd Floor" },
  ];

  function createBrowserStorage() {
    return {
      getItem(k) {
        try {
          return window.localStorage.getItem(k);
        } catch {
          return null;
        }
      },
      setItem(k, v) {
        try {
          window.localStorage.setItem(k, v);
        } catch {
          // Ignore quota/storage errors
        }
      },
      removeItem(k) {
        try {
          window.localStorage.removeItem(k);
        } catch {
          // Ignore
        }
      },
      keys() {
        const out = [];
        try {
          for (let i = 0; i < window.localStorage.length; i += 1) {
            const k = window.localStorage.key(i);
            if (k) out.push(k);
          }
        } catch {
          // Ignore
        }
        return out;
      },
    };
  }

  function createMemoryStorage() {
    const map = new Map();
    return {
      getItem(k) {
        return map.has(k) ? map.get(k) : null;
      },
      setItem(k, v) {
        map.set(k, String(v));
      },
      removeItem(k) {
        map.delete(k);
      },
      keys() {
        return Array.from(map.keys());
      },
    };
  }

  function randomHex(bytesLen) {
    if (typeof crypto !== "undefined" && crypto.getRandomValues) {
      const arr = new Uint8Array(bytesLen);
      crypto.getRandomValues(arr);
      return Array.from(arr, (b) => b.toString(16).padStart(2, "0")).join("");
    }
    let out = "";
    for (let i = 0; i < bytesLen * 2; i += 1) {
      out += Math.floor(Math.random() * 16).toString(16);
    }
    return out;
  }

  function randomJoinCode(length = 6) {
    let out = "";
    for (let i = 0; i < length; i += 1) {
      out += JOIN_CODE_ALPHABET[Math.floor(Math.random() * JOIN_CODE_ALPHABET.length)];
    }
    return out;
  }

  function toUtcIso(date) {
    const ms = Math.floor(date.getTime() / 1000) * 1000;
    return new Date(ms).toISOString().replace(".000Z", "Z");
  }

  function parseIso(val) {
    if (!val) return null;
    const ms = Date.parse(val);
    return Number.isNaN(ms) ? null : new Date(ms);
  }

  function istDateStr(nowDate) {
    const d = new Date(nowDate.getTime() + IST_OFFSET_MS);
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, "0");
    const day = String(d.getUTCDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  function istTomorrowStr(nowDate) {
    return istDateStr(new Date(nowDate.getTime() + 86400 * 1000));
  }

  function addDaysToDateStr(dateStr, days) {
    const [y, m, d] = dateStr.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d + days));
    const yy = dt.getUTCFullYear();
    const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
    const dd = String(dt.getUTCDate()).padStart(2, "0");
    return `${yy}-${mm}-${dd}`;
  }

  function isValidBookingDate(dateStr, nowDate) {
    return dateStr === istDateStr(nowDate) || dateStr === istTomorrowStr(nowDate);
  }

  function normalizeHhmm(hhmm) {
    const clean = String(hhmm || "").replace(/:/g, "").trim();
    if (clean.length !== 4 || !/^\d{4}$/.test(clean)) return "";
    return clean;
  }

  function hhmmToColon(hhmm) {
    const clean = normalizeHhmm(hhmm);
    return clean ? `${clean.slice(0, 2)}:${clean.slice(2)}` : "";
  }

  function formatHhmmDisplay(hhmm) {
    const clean = normalizeHhmm(hhmm);
    if (!clean) return String(hhmm || "");
    const hour = parseInt(clean.slice(0, 2), 10);
    const minute = parseInt(clean.slice(2), 10);
    const suffix = hour < 12 ? "AM" : "PM";
    let hour12 = hour % 12;
    if (hour12 === 0) hour12 = 12;
    return `${hour12}:${String(minute).padStart(2, "0")} ${suffix}`;
  }

  function formatIstDatetime(dtUtc) {
    const d = new Date(dtUtc.getTime() + IST_OFFSET_MS);
    const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const day = String(d.getUTCDate()).padStart(2, "0");
    const mon = months[d.getUTCMonth()];
    const hr = d.getUTCHours();
    const min = String(d.getUTCMinutes()).padStart(2, "0");
    const suffix = hr < 12 ? "AM" : "PM";
    const hr12 = hr % 12 === 0 ? 12 : hr % 12;
    return `${day} ${mon}, ${hr12}:${min} ${suffix} IST`;
  }

  function isPrimeSlot(hhmm, primeStart = PRIME_START, primeEnd = PRIME_END) {
    const colon = hhmmToColon(hhmm);
    if (!colon) return false;
    return colon >= primeStart && colon < primeEnd;
  }

  function generateSlotsForDate(slotMinutes = SLOT_MINUTES, primeStart = PRIME_START, primeEnd = PRIME_END) {
    const slots = [];
    BOOKABLE_WINDOWS.forEach(([startStr, endStr], winIdx) => {
      const [sh, sm] = startStr.split(":").map(Number);
      const [eh, em] = endStr.split(":").map(Number);
      let cur = sh * 60 + sm;
      const end = eh * 60 + em;
      const period = winIdx === 0 ? "morning" : "evening";
      while (cur < end) {
        const h = Math.floor(cur / 60);
        const m = cur % 60;
        const hhmm = `${String(h).padStart(2, "0")}${String(m).padStart(2, "0")}`;
        const timeIst = `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
        slots.push({
          hhmm,
          time_ist: timeIst,
          display_ist: formatHhmmDisplay(hhmm),
          period,
          is_prime: timeIst >= primeStart && timeIst < primeEnd,
        });
        cur += slotMinutes;
      }
    });
    return slots;
  }

  function isValidSlotHhmm(hhmm, slotMinutes = SLOT_MINUTES) {
    const clean = normalizeHhmm(hhmm);
    return generateSlotsForDate(slotMinutes).some((s) => s.hhmm === clean);
  }

  function slotDatetimesUtc(dateStr, hhmm, slotMinutes = SLOT_MINUTES) {
    const clean = normalizeHhmm(hhmm);
    const [y, m, d] = dateStr.split("-").map(Number);
    const hour = parseInt(clean.slice(0, 2), 10);
    const minute = parseInt(clean.slice(2), 10);
    const startMs = Date.UTC(y, m - 1, d, hour, minute) - IST_OFFSET_MS;
    const endMs = startMs + slotMinutes * 60 * 1000;
    return [new Date(startMs), new Date(endMs)];
  }

  function computeUserQuota(user, userBookings, targetDateStr, nowDate, primeStart = PRIME_START, primeEnd = PRIME_END) {
    const windowStartStr = addDaysToDateStr(targetDateStr, -6);
    const strikeCutoffMs = nowDate.getTime() - STRIKE_WINDOW_DAYS * 86400 * 1000;

    let slotsUsedOnDate = 0;
    let primeUsedOnDate = 0;
    let primePassesUsed = 0;
    let strikes7d = 0;

    const counted = new Set(["BOOKED", "CHECKED_IN", "DONE"]);

    for (const b of userBookings) {
      const status = b.status || "";
      const bDate = b.date || "";
      const bHhmm = normalizeHhmm(b.hhmm || "");

      if (counted.has(status) && bDate) {
        if (bDate === targetDateStr) {
          slotsUsedOnDate += 1;
          if (isPrimeSlot(bHhmm, primeStart, primeEnd)) {
            primeUsedOnDate += 1;
          }
        }
        if (bDate >= windowStartStr && bDate <= targetDateStr) {
          if (isPrimeSlot(bHhmm, primeStart, primeEnd)) {
            primePassesUsed += 1;
          }
        }
      }

      if (b.strike) {
        const strikeDt = parseIso(b.strike_at) || parseIso(b.updated_at);
        if (strikeDt) {
          if (strikeDt.getTime() >= strikeCutoffMs) strikes7d += 1;
        } else if (bDate) {
          const cutoffIst = istDateStr(new Date(strikeCutoffMs));
          if (bDate >= cutoffIst) strikes7d += 1;
        }
      }
    }

    let thandaUntilIso = user.thanda_mode_until || null;
    const thandaUntilDt = parseIso(thandaUntilIso);
    const inThandaMode = Boolean(thandaUntilDt && nowDate.getTime() < thandaUntilDt.getTime());
    if (!inThandaMode) thandaUntilIso = null;

    return {
      slots_used_today: slotsUsedOnDate,
      slots_max_today: MAX_SLOTS_PER_DAY,
      prime_used_on_date: primeUsedOnDate,
      prime_max_per_day: MAX_PRIME_PER_DAY,
      prime_passes_used: primePassesUsed,
      prime_passes_left: Math.max(0, MAX_PRIME_PASSES_7D - primePassesUsed),
      prime_passes_max: MAX_PRIME_PASSES_7D,
      strikes_7d: strikes7d,
      thanda_mode_until: thandaUntilIso,
      in_thanda_mode: inThandaMode,
    };
  }

  function checkBookingEligibility(user, userBookings, targetDateStr, hhmm, nowDate, primeStart = PRIME_START, primeEnd = PRIME_END) {
    const cleanHhmm = normalizeHhmm(hhmm);
    for (const b of userBookings) {
      if (
        b.date === targetDateStr &&
        normalizeHhmm(b.hhmm || "") === cleanHhmm &&
        (b.status === "BOOKED" || b.status === "CHECKED_IN")
      ) {
        return [
          false,
          "Ek saath do geyser? Bhai tu octopus nahi hai! You already have a slot at this time.",
        ];
      }
    }

    const quota = computeUserQuota(user, userBookings, targetDateStr, nowDate, primeStart, primeEnd);
    if (quota.slots_used_today >= MAX_SLOTS_PER_DAY) {
      return [
        false,
        "Bas kar bhai, max 2 slots per day! Baaki hostel ko bhi garam pani milne de.",
      ];
    }

    if (isPrimeSlot(cleanHhmm, primeStart, primeEnd)) {
      if (quota.in_thanda_mode) {
        const untilDt = parseIso(quota.thanda_mode_until);
        const untilStr = untilDt ? formatIstDatetime(untilDt) : "48h";
        return [
          false,
          `Thanda Mode ON! 2 strikes in 7 days = no prime slots until ${untilStr}. Non-prime slots are open!`,
        ];
      }
      if (quota.prime_used_on_date >= MAX_PRIME_PER_DAY) {
        return [
          false,
          "Greedy alert! Max 1 prime slot (6:30-9:00 AM) per day. Pick a non-prime slot!",
        ];
      }
      if (quota.prime_passes_used >= MAX_PRIME_PASSES_7D) {
        return [
          false,
          "All 3 Prime Passes used in the last 7 days! Save some peak garam pani for the squad.",
        ];
      }
    }

    return [true, null];
  }

  function isLateCancel(slotStartDate, nowDate) {
    return slotStartDate.getTime() - nowDate.getTime() < FREE_CANCEL_MINUTES * 60 * 1000;
  }

  function computeThandaModeUntil(userBookings, newStrikeDate, currentThandaUntilIso = null) {
    const strikeCutoffMs = newStrikeDate.getTime() - STRIKE_WINDOW_DAYS * 86400 * 1000;
    let strikes = 1;
    for (const b of userBookings) {
      if (!b.strike) continue;
      const strikeDt = parseIso(b.strike_at) || parseIso(b.updated_at);
      if (strikeDt && strikeDt.getTime() >= strikeCutoffMs) strikes += 1;
    }

    if (strikes < THANDA_MODE_STRIKE_THRESHOLD) {
      return currentThandaUntilIso;
    }

    const candidateMs = newStrikeDate.getTime() + THANDA_MODE_HOURS * 3600 * 1000;
    const existingDt = parseIso(currentThandaUntilIso);
    if (existingDt && existingDt.getTime() > candidateMs) {
      return toUtcIso(existingDt);
    }
    return toUtcIso(new Date(candidateMs));
  }

  function selectWaitlistWinner(waitlistEntries, usersByUid, bookingsByUid, targetDateStr, hhmm, nowDate, primeStart = PRIME_START, primeEnd = PRIME_END) {
    const eligible = [];
    for (const entry of waitlistEntries) {
      const uid = entry.uid;
      if (!uid) continue;
      const user = usersByUid[uid];
      if (!user) continue;
      const userBookings = bookingsByUid[uid] || [];
      const [allowed] = checkBookingEligibility(user, userBookings, targetDateStr, hhmm, nowDate, primeStart, primeEnd);
      if (!allowed) continue;
      const quota = computeUserQuota(user, userBookings, targetDateStr, nowDate, primeStart, primeEnd);
      eligible.push({
        passes: quota.prime_passes_used,
        joinedAt: entry.joined_at || "",
        entry,
      });
    }
    if (!eligible.length) return null;
    eligible.sort((a, b) => {
      if (a.passes !== b.passes) return a.passes - b.passes;
      return a.joinedAt.localeCompare(b.joinedAt);
    });
    return eligible[0].entry;
  }

  function bookingSummary(b) {
    const hhmm = normalizeHhmm(b.hhmm || "");
    return {
      booking_id: b.booking_id,
      booking_sk: b.SK,
      uid: b.uid,
      user_name: b.user_name,
      room: b.room,
      date: b.date,
      hhmm,
      display_ist: formatHhmmDisplay(hhmm),
      slot_start: b.slot_start,
      slot_end: b.slot_end,
      grace_until: b.grace_until,
      status: b.status,
    };
  }

  function computeGeyserStatus(
    geyser,
    bookingsForGeyser,
    nowDate,
    heatMinutes = HEAT_MINUTES,
    stayHotMinutes = STAY_HOT_MINUTES,
    upcomingBookingsForQueue = null
  ) {
    const nowMs = nowDate.getTime();
    let activeCheckedIn = null;

    for (const b of bookingsForGeyser) {
      if (b.status !== "CHECKED_IN") continue;
      const checkedInDt = parseIso(b.checked_in_at);
      if (!checkedInDt) continue;
      const slotEndDt = parseIso(b.slot_end);
      const staleCutoffMs =
        Math.max(
          slotEndDt ? slotEndDt.getTime() : checkedInDt.getTime(),
          checkedInDt.getTime() + heatMinutes * 60 * 1000
        ) +
        stayHotMinutes * 60 * 1000;
      if (nowMs <= staleCutoffMs) {
        if (!activeCheckedIn || checkedInDt.getTime() > activeCheckedIn.dt.getTime()) {
          activeCheckedIn = { dt: checkedInDt, b };
        }
      }
    }

    let recentDone = null;
    for (const b of bookingsForGeyser) {
      if (b.status !== "DONE") continue;
      const doneDt = parseIso(b.done_at);
      if (!doneDt) continue;
      const elapsedSec = (nowMs - doneDt.getTime()) / 1000;
      if (elapsedSec >= 0 && elapsedSec < stayHotMinutes * 60) {
        if (!recentDone || doneDt.getTime() > recentDone.dt.getTime()) {
          recentDone = { dt: doneDt, b };
        }
      }
    }

    const queueSource = upcomingBookingsForQueue !== null ? upcomingBookingsForQueue : bookingsForGeyser;
    const upcomingBooked = [];
    for (const b of queueSource) {
      if (b.status !== "BOOKED") continue;
      const startDt = parseIso(b.slot_start);
      if (!startDt) continue;
      const graceDt = parseIso(b.grace_until);
      if (graceDt && graceDt.getTime() <= nowMs) continue;
      upcomingBooked.push({ startMs: startDt.getTime(), b });
    }
    upcomingBooked.sort((a, b) => a.startMs - b.startMs);

    let status = "COLD";
    let readyAtIso = null;
    let hotUntilIso = null;
    let currentBooking = null;

    if (activeCheckedIn) {
      const { dt: checkedInDt, b } = activeCheckedIn;
      currentBooking = bookingSummary(b);
      const slotStartDt = parseIso(b.slot_start) || checkedInDt;
      const hotHandoff = Boolean(b.hot_handoff);
      const readyMs = checkedInDt.getTime() + heatMinutes * 60 * 1000;

      if (!hotHandoff && nowMs < readyMs) {
        status = "HEATING";
        readyAtIso = toUtcIso(new Date(readyMs));
      } else if (nowMs < slotStartDt.getTime()) {
        status = "HOT";
      } else {
        status = "IN_USE";
      }
    } else if (recentDone) {
      status = "STAYING_HOT";
      hotUntilIso = toUtcIso(new Date(recentDone.dt.getTime() + stayHotMinutes * 60 * 1000));
    }

    const nextBooking = upcomingBooked.length ? bookingSummary(upcomingBooked[0].b) : null;

    return {
      id: geyser.id,
      name: geyser.name,
      status,
      ready_at: readyAtIso,
      hot_until: hotUntilIso,
      current_booking: currentBooking,
      next_booking: nextBooking,
      queue_length: upcomingBooked.length,
    };
  }

  function computeLeaderboards(users) {
    const normalized = users.map((u) => ({
      uid: u.uid,
      name: u.name || "Unknown",
      room: u.room || "-",
      score: Number(u.score || 0),
      no_shows: Number(u.no_shows || 0),
    }));

    const garamGang = normalized
      .slice()
      .sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        if (a.no_shows !== b.no_shows) return a.no_shows - b.no_shows;
        return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
      })
      .slice(0, 5);

    const thandaClub = normalized
      .filter((u) => u.no_shows > 0)
      .sort((a, b) => {
        if (b.no_shows !== a.no_shows) return b.no_shows - a.no_shows;
        if (a.score !== b.score) return a.score - b.score;
        return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
      })
      .slice(0, 5);

    return {
      garam_gang: garamGang,
      thanda_club: thandaClub,
    };
  }

  function createEngine(options = {}) {
    const storage = options.storage || (typeof window !== "undefined" ? createBrowserStorage() : createMemoryStorage());
    const clock = options.clock || (() => new Date());
    const demoGraceSeconds = Number(options.demoGraceSeconds || 45);
    const enableBroadcast = options.enableBroadcast !== false;

    let channel = null;
    if (enableBroadcast && typeof BroadcastChannel !== "undefined") {
      try {
        channel = new BroadcastChannel(CHANNEL_NAME);
      } catch {
        channel = null;
      }
    }

    function nowDate() {
      const val = clock();
      const raw = val instanceof Date ? val : new Date(val);
      return new Date(Math.floor(raw.getTime() / 1000) * 1000);
    }

    function loadHostel(hostelId) {
      const raw = storage.getItem(`${HOSTEL_KEY_PREFIX}${hostelId}`);
      if (!raw) return null;
      try {
        return JSON.parse(raw);
      } catch {
        return null;
      }
    }

    function saveHostel(hostelState, broadcast = true) {
      const key = `${HOSTEL_KEY_PREFIX}${hostelState.meta.hostel_id}`;
      storage.setItem(key, JSON.stringify(hostelState));
      if (broadcast) {
        if (channel) {
          try {
            channel.postMessage({ type: "hostel-updated", hostel_id: hostelState.meta.hostel_id });
          } catch {
            // Ignore
          }
        }
        if (typeof window !== "undefined" && typeof window.dispatchEvent === "function") {
          window.dispatchEvent(
            new CustomEvent("garam:local-sync", { detail: { hostel_id: hostelState.meta.hostel_id } })
          );
        }
      }
    }

    function listHostelIds() {
      return storage
        .keys()
        .filter((k) => k.startsWith(HOSTEL_KEY_PREFIX))
        .map((k) => k.slice(HOSTEL_KEY_PREFIX.length));
    }

    function findHostelByJoinCode(joinCode) {
      for (const hid of listHostelIds()) {
        const h = loadHostel(hid);
        if (h && h.meta && h.meta.join_code === joinCode) {
          return h;
        }
      }
      return null;
    }

    function effectiveGraceSeconds(meta) {
      return meta.demo ? demoGraceSeconds : Number(meta.grace_seconds || GRACE_SECONDS);
    }

    function geyserMap(meta) {
      const list = meta.geysers && meta.geysers.length ? meta.geysers : DEFAULT_GEYSERS;
      const map = {};
      for (const g of list) map[g.id] = g;
      return map;
    }

    function logEvent(hostelState, message, eventType = "info", nowDt = null) {
      const now = nowDt || nowDate();
      const ms = now.getTime();
      const suffix = randomHex(3);
      const id = `EVENT#${String(ms).padStart(13, "0")}#${suffix}`;
      hostelState.events.push({
        id,
        type: eventType,
        message,
        created_at: toUtcIso(now),
        expires_at: ms + 86400 * 1000,
      });
      // Trim expired and keep last 60 events
      const cutoff = now.getTime();
      hostelState.events = hostelState.events.filter((e) => !e.expires_at || e.expires_at > cutoff).slice(-60);
    }

    function fetchUserBookings7d(hostelState, uid, nowDt) {
      const cutoffDate = istDateStr(new Date(nowDt.getTime() - 7 * 86400 * 1000));
      const out = [];
      for (const b of Object.values(hostelState.bookings)) {
        if (b.uid === uid && b.date >= cutoffDate) out.push(b);
      }
      for (const h of hostelState.history) {
        if (h.uid === uid && h.date >= cutoffDate) out.push(h);
      }
      return out;
    }

    function archiveAndReleaseBooking(hostelState, booking, newStatus, strike, scoreDelta, noShowDelta, newThandaUntil, nowDt) {
      const existing = hostelState.bookings[booking.SK];
      if (!existing || existing.booking_id !== booking.booking_id || existing.status !== "BOOKED") {
        return false;
      }
      const nowIso = toUtcIso(nowDt);
      delete hostelState.bookings[booking.SK];

      hostelState.history.push({
        SK: `HIST#${booking.date}#${booking.geyser_id}#${booking.hhmm}#${booking.booking_id}`,
        booking_id: booking.booking_id,
        uid: booking.uid,
        user_name: booking.user_name,
        room: booking.room,
        geyser_id: booking.geyser_id,
        date: booking.date,
        hhmm: booking.hhmm,
        slot_start: booking.slot_start,
        slot_end: booking.slot_end,
        grace_until: booking.grace_until,
        created_at: booking.created_at,
        updated_at: nowIso,
        status: newStatus,
        strike,
        strike_at: strike ? nowIso : null,
      });

      // Prune history older than 14 days
      const histCutoff = istDateStr(new Date(nowDt.getTime() - 14 * 86400 * 1000));
      hostelState.history = hostelState.history.filter((h) => h.date >= histCutoff);

      const user = hostelState.users[booking.uid];
      if (user) {
        user.score = Number(user.score || 0) + scoreDelta;
        user.no_shows = Number(user.no_shows || 0) + noShowDelta;
        if (newThandaUntil) user.thanda_mode_until = newThandaUntil;
      }
      return true;
    }

    function promoteWaitlistForSlot(hostelState, dateStr, geyserId, hhmm, nowDt) {
      const waitPrefix = `WAIT#${dateStr}#${geyserId}#${hhmm}#`;
      const entries = Object.values(hostelState.waitlists).filter((w) => w.SK.startsWith(waitPrefix));
      if (!entries.length) return null;

      const bookingsByUid = {};
      for (const e of entries) {
        if (!bookingsByUid[e.uid]) {
          bookingsByUid[e.uid] = fetchUserBookings7d(hostelState, e.uid, nowDt);
        }
      }

      const meta = hostelState.meta;
      const winner = selectWaitlistWinner(
        entries,
        hostelState.users,
        bookingsByUid,
        dateStr,
        hhmm,
        nowDt,
        meta.prime_start || PRIME_START,
        meta.prime_end || PRIME_END
      );
      if (!winner) return null;

      const bookingSk = `BOOK#${dateStr}#${geyserId}#${hhmm}`;
      if (hostelState.bookings[bookingSk]) return null;

      const slotMinutes = Number(meta.slot_minutes || SLOT_MINUTES);
      const [slotStartDt, slotEndDt] = slotDatetimesUtc(dateStr, hhmm, slotMinutes);
      let graceDt;
      if (meta.demo) {
        graceDt = new Date(nowDt.getTime() + demoGraceSeconds * 1000);
      } else {
        const gSecs = Number(meta.grace_seconds || GRACE_SECONDS);
        graceDt = new Date(Math.max(slotStartDt.getTime() + gSecs * 1000, nowDt.getTime() + 5 * 60 * 1000));
      }
      const checkinFromDt = new Date(Math.min(slotStartDt.getTime() - 10 * 60 * 1000, nowDt.getTime()));

      const newBid = randomHex(16);
      const nowIso = toUtcIso(nowDt);
      const newBooking = {
        SK: bookingSk,
        booking_id: newBid,
        uid: winner.uid,
        user_name: winner.user_name,
        room: winner.room,
        geyser_id: geyserId,
        date: dateStr,
        hhmm,
        slot_start: toUtcIso(slotStartDt),
        slot_end: toUtcIso(slotEndDt),
        checkin_from: toUtcIso(checkinFromDt),
        grace_until: toUtcIso(graceDt),
        status: "BOOKED",
        promoted: true,
        created_at: nowIso,
        updated_at: nowIso,
      };

      hostelState.bookings[bookingSk] = newBooking;
      delete hostelState.waitlists[winner.SK];
      return newBooking;
    }

    function sweepHostelState(hostelState, nowDt) {
      let changed = false;
      const nowMs = nowDt.getTime();
      const snapshot = Object.values(hostelState.bookings);

      for (const booking of snapshot) {
        if (booking.status !== "BOOKED") continue;
        const graceDt = parseIso(booking.grace_until);
        if (!graceDt || nowMs < graceDt.getTime()) continue;

        const user = hostelState.users[booking.uid] || {};
        const userBookings = fetchUserBookings7d(hostelState, booking.uid, nowDt);
        const newThandaUntil = computeThandaModeUntil(userBookings, nowDt, user.thanda_mode_until || null);

        const released = archiveAndReleaseBooking(
          hostelState,
          booking,
          "NO_SHOW",
          true,
          -2,
          1,
          newThandaUntil,
          nowDt
        );
        if (!released) continue;

        changed = true;
        const promoted = promoteWaitlistForSlot(hostelState, booking.date, booking.geyser_id, booking.hhmm, nowDt);
        const displayTime = formatHhmmDisplay(booking.hhmm);
        const userName = booking.user_name || "Someone";
        const msg = promoted
          ? `${userName}'s ${displayTime} slot expired. Thanda pani for ${userName}. ${promoted.user_name} moves up!`
          : `${userName}'s ${displayTime} slot expired. Thanda pani for ${userName}! Slot is free now.`;
        logEvent(hostelState, msg, "noshow", nowDt);
      }

      return changed;
    }

    function sweepAllHostels() {
      const now = nowDate();
      let anyChanged = false;
      for (const hid of listHostelIds()) {
        const hostelState = loadHostel(hid);
        if (!hostelState) continue;
        if (sweepHostelState(hostelState, now)) {
          saveHostel(hostelState, true);
          anyChanged = true;
        }
      }
      return anyChanged;
    }

    function res(status, payload) {
      return { status, data: payload };
    }

    function err(status, message) {
      return res(status, { error: message, server_now: toUtcIso(nowDate()) });
    }

    function authenticate(token) {
      if (!token) return { error: err(401, "Missing Bearer token. Please join a hostel first!") };
      const parts = String(token).trim().split(".");
      if (parts.length !== 3) return { error: err(401, "Invalid session token. Please re-join your hostel.") };
      const [hostelId, uid] = parts;
      const hostelState = loadHostel(hostelId);
      if (!hostelState) return { error: err(404, "Hostel not found.") };
      const user = hostelState.users[uid];
      if (!user || user.token !== token) {
        return { error: err(401, "Session expired or invalid. Please re-join your hostel.") };
      }
      if (sweepHostelState(hostelState, nowDate())) {
        saveHostel(hostelState, true);
      }
      return { hostelState, user };
    }

    function handleCreateHostel(body) {
      const name = String(body.name || "").trim();
      if (name.length < 2 || name.length > 60) {
        return err(400, "Hostel name should be 2-60 characters (e.g. 'Hostel 4 - Himgiri').");
      }

      let geysers = DEFAULT_GEYSERS.map((g) => ({ ...g }));
      if (Array.isArray(body.geysers) && body.geysers.length) {
        const cleaned = [];
        body.geysers.slice(0, 6).forEach((g, idx) => {
          if (g && typeof g === "object" && g.name) {
            const gid = String(g.id || `geyser-${idx + 1}`).trim().toLowerCase();
            cleaned.push({ id: gid, name: String(g.name).trim().slice(0, 50) });
          }
        });
        if (cleaned.length) geysers = cleaned;
      }

      const hostelId = randomHex(5);
      const now = nowDate();
      const nowIso = toUtcIso(now);

      let joinCode = null;
      for (let i = 0; i < 8; i += 1) {
        const cand = randomJoinCode(6);
        if (!findHostelByJoinCode(cand)) {
          joinCode = cand;
          break;
        }
      }
      if (!joinCode) return err(500, "Could not generate a unique join code. Please try again.");

      const hostelState = {
        meta: {
          hostel_id: hostelId,
          name,
          join_code: joinCode,
          geysers,
          slot_minutes: SLOT_MINUTES,
          grace_seconds: GRACE_SECONDS,
          heat_minutes: HEAT_MINUTES,
          stay_hot_minutes: STAY_HOT_MINUTES,
          prime_start: PRIME_START,
          prime_end: PRIME_END,
          demo: false,
          created_at: nowIso,
        },
        users: {},
        bookings: {},
        history: [],
        waitlists: {},
        events: [],
      };
      logEvent(hostelState, `${name} queue opened! Winter is here — book smart, no hogging!`, "system", now);
      saveHostel(hostelState, true);

      return res(201, {
        hostel_id: hostelId,
        name,
        join_code: joinCode,
        geysers,
        server_now: nowIso,
      });
    }

    function handleJoinHostel(body) {
      const joinCode = String(body.join_code || "").trim().toUpperCase();
      const name = String(body.name || "").trim();
      const room = String(body.room || "").trim();

      if (joinCode.length !== 6) return err(400, "Enter a valid 6-character hostel join code.");
      if (name.length < 1 || name.length > 40) return err(400, "Please enter your name (1-40 chars).");
      if (room.length < 1 || room.length > 20) return err(400, "Please enter your room number.");

      const hostelState = findHostelByJoinCode(joinCode);
      if (!hostelState) {
        return err(404, `No hostel found for code '${joinCode}'. Double-check with your wingie!`);
      }

      const meta = hostelState.meta;
      const hostelId = meta.hostel_id;
      const uid = `u-${randomHex(5)}`;
      const token = `${hostelId}.${uid}.${randomHex(16)}`;
      const now = nowDate();
      const nowIso = toUtcIso(now);

      hostelState.users[uid] = {
        uid,
        hostel_id: hostelId,
        name,
        room,
        token,
        score: 0,
        no_shows: 0,
        created_at: nowIso,
      };
      logEvent(hostelState, `${name} (Room ${room}) joined the Garam Pani Queue!`, "join", now);
      saveHostel(hostelState, true);

      return res(201, {
        token,
        user: {
          uid,
          name,
          room,
          hostel_id: hostelId,
          score: 0,
          no_shows: 0,
        },
        hostel: {
          hostel_id: hostelId,
          name: meta.name,
          join_code: meta.join_code,
          geysers: meta.geysers || DEFAULT_GEYSERS,
        },
        server_now: nowIso,
      });
    }

    function handleGetBoard(hostelState, user, query) {
      const now = nowDate();
      const todayIst = istDateStr(now);
      const tomorrowIst = istTomorrowStr(now);
      const selectedDate = (query.date || todayIst).trim();
      if (selectedDate !== todayIst && selectedDate !== tomorrowIst) {
        return err(400, `You can only view today (${todayIst}) or tomorrow (${tomorrowIst}).`);
      }

      const meta = hostelState.meta;
      const hostelId = meta.hostel_id;
      const uid = user.uid;
      const allUsers = Object.values(hostelState.users);
      const allBookings = Object.values(hostelState.bookings);
      const dayBookings = allBookings.filter((b) => b.date === selectedDate);
      const todayBookings = selectedDate === todayIst ? dayBookings : allBookings.filter((b) => b.date === todayIst);
      const dayWaitlists = Object.values(hostelState.waitlists).filter((w) => w.date === selectedDate);
      const myBookings7d = fetchUserBookings7d(hostelState, uid, now);

      const geysersCfg = meta.geysers || DEFAULT_GEYSERS;
      const slotMinutes = Number(meta.slot_minutes || SLOT_MINUTES);
      const heatMinutes = Number(meta.heat_minutes || HEAT_MINUTES);
      const stayHotMinutes = Number(meta.stay_hot_minutes || STAY_HOT_MINUTES);
      const primeStart = meta.prime_start || PRIME_START;
      const primeEnd = meta.prime_end || PRIME_END;

      const todayByGeyser = {};
      const dayByGeyser = {};
      geysersCfg.forEach((g) => {
        todayByGeyser[g.id] = [];
        dayByGeyser[g.id] = [];
      });
      todayBookings.forEach((b) => {
        if (!todayByGeyser[b.geyser_id]) todayByGeyser[b.geyser_id] = [];
        todayByGeyser[b.geyser_id].push(b);
      });

      const bookingBySlot = {};
      dayBookings.forEach((b) => {
        if (!dayByGeyser[b.geyser_id]) dayByGeyser[b.geyser_id] = [];
        dayByGeyser[b.geyser_id].push(b);
        bookingBySlot[`${b.geyser_id}|${normalizeHhmm(b.hhmm)}`] = b;
      });

      const geysersStatus = geysersCfg.map((g) =>
        computeGeyserStatus(
          g,
          todayByGeyser[g.id] || [],
          now,
          heatMinutes,
          stayHotMinutes,
          dayByGeyser[g.id] || []
        )
      );

      const waitlistBySlot = {};
      dayWaitlists.forEach((w) => {
        const key = `${w.geyser_id}|${normalizeHhmm(w.hhmm)}`;
        if (!waitlistBySlot[key]) waitlistBySlot[key] = [];
        waitlistBySlot[key].push(w);
      });
      Object.values(waitlistBySlot).forEach((list) => {
        list.sort((a, b) => (a.joined_at || "").localeCompare(b.joined_at || ""));
      });

      const slotTemplates = generateSlotsForDate(slotMinutes, primeStart, primeEnd);
      const effGrace = effectiveGraceSeconds(meta);
      const slots = [];

      for (const g of geysersCfg) {
        for (const tmpl of slotTemplates) {
          const hhmm = tmpl.hhmm;
          const [startDt, endDt] = slotDatetimesUtc(selectedDate, hhmm, slotMinutes);
          const defaultGraceMs = startDt.getTime() + effGrace * 1000;
          const b = bookingBySlot[`${g.id}|${hhmm}`] || null;
          const wl = waitlistBySlot[`${g.id}|${hhmm}`] || [];
          const wlIdx = wl.findIndex((w) => w.uid === uid);
          const wlPos = wlIdx === -1 ? null : wlIdx + 1;

          let slotState = "free";
          let bookingInfo = null;
          if (b) {
            slotState = b.uid === uid ? "mine" : "taken";
            bookingInfo = {
              booking_id: b.booking_id,
              booking_sk: b.SK,
              uid: b.uid,
              user_name: b.user_name,
              room: b.room,
              status: b.status,
              checked_in_at: b.checked_in_at || null,
              done_at: b.done_at || null,
              grace_until: b.grace_until,
              hot_handoff: Boolean(b.hot_handoff),
              promoted: Boolean(b.promoted),
            };
            if (slotState === "mine") {
              bookingInfo.checkin_from = b.checkin_from;
            }
          }

          slots.push({
            geyser_id: g.id,
            geyser_name: g.name,
            date: selectedDate,
            hhmm,
            time_ist: tmpl.time_ist,
            display_ist: tmpl.display_ist,
            period: tmpl.period,
            is_prime: tmpl.is_prime,
            slot_start: toUtcIso(startDt),
            slot_end: toUtcIso(endDt),
            is_past: b === null && now.getTime() >= Math.max(defaultGraceMs, endDt.getTime()),
            state: slotState,
            booking: bookingInfo,
            waitlist_count: wl.length,
            on_waitlist: wlPos !== null,
            waitlist_position: wlPos,
          });
        }
      }

      const gLookup = geyserMap(meta);
      const myBookings = myBookings7d
        .filter((b) => (b.date === todayIst || b.date === tomorrowIst) && (b.status === "BOOKED" || b.status === "CHECKED_IN"))
        .map((b) => ({
          booking_id: b.booking_id,
          booking_sk: b.SK,
          geyser_id: b.geyser_id,
          geyser_name: (gLookup[b.geyser_id] && gLookup[b.geyser_id].name) || b.geyser_id,
          date: b.date,
          hhmm: b.hhmm,
          display_ist: formatHhmmDisplay(b.hhmm),
          is_prime: isPrimeSlot(b.hhmm, primeStart, primeEnd),
          slot_start: b.slot_start,
          slot_end: b.slot_end,
          checkin_from: b.checkin_from,
          grace_until: b.grace_until,
          checked_in_at: b.checked_in_at || null,
          hot_handoff: Boolean(b.hot_handoff),
          promoted: Boolean(b.promoted),
          status: b.status,
        }))
        .sort((a, b) => (a.slot_start || "").localeCompare(b.slot_start || ""));

      const myQuota = computeUserQuota(user, myBookings7d, selectedDate, now, primeStart, primeEnd);
      const events = hostelState.events
        .slice(-15)
        .reverse()
        .map((e) => ({
          id: e.id,
          type: e.type || "info",
          message: e.message || "",
          created_at: e.created_at,
        }));

      return res(200, {
        server_now: toUtcIso(now),
        today_ist: todayIst,
        tomorrow_ist: tomorrowIst,
        selected_date: selectedDate,
        hostel: {
          hostel_id: hostelId,
          name: meta.name,
          join_code: meta.join_code,
          geysers: geysersCfg,
          slot_minutes: slotMinutes,
          grace_seconds: Number(meta.grace_seconds || GRACE_SECONDS),
          effective_grace_seconds: effGrace,
          heat_minutes: heatMinutes,
          stay_hot_minutes: stayHotMinutes,
          prime_start: primeStart,
          prime_end: primeEnd,
          demo: Boolean(meta.demo),
        },
        me: {
          uid,
          name: user.name,
          room: user.room,
          score: Number(user.score || 0),
          no_shows: Number(user.no_shows || 0),
        },
        my_quota: myQuota,
        geysers: geysersStatus,
        slots,
        my_bookings: myBookings,
        leaderboards: computeLeaderboards(allUsers),
        events,
      });
    }

    function pickDemoFreeSlot(hostelState, nowDt) {
      const todayIst = istDateStr(nowDt);
      const tomorrowIst = istTomorrowStr(nowDt);
      const geysers = hostelState.meta.geysers || DEFAULT_GEYSERS;
      const templates = generateSlotsForDate();
      for (const d of [todayIst, tomorrowIst]) {
        for (const tmpl of templates) {
          for (const g of geysers) {
            if (!hostelState.bookings[`BOOK#${d}#${g.id}#${tmpl.hhmm}`]) {
              return [g.id, d, tmpl.hhmm];
            }
          }
        }
      }
      return [geysers[0].id, tomorrowIst, "0600"];
    }

    function handleBook(hostelState, user, body) {
      const now = nowDate();
      const meta = hostelState.meta;
      const nearExpiry = Boolean(body.near_expiry) && Boolean(meta.demo);

      let geyserId = String(body.geyser_id || "").trim();
      let dateStr = String(body.date || "").trim();
      let hhmm = normalizeHhmm(body.hhmm || "");

      if (nearExpiry && (!geyserId || !dateStr || !hhmm)) {
        [geyserId, dateStr, hhmm] = pickDemoFreeSlot(hostelState, now);
      }

      const gmap = geyserMap(meta);
      if (!gmap[geyserId]) return err(400, "Unknown geyser selected.");
      if (!isValidBookingDate(dateStr, now)) return err(400, "You can only book for today or tomorrow (IST).");
      const slotMinutes = Number(meta.slot_minutes || SLOT_MINUTES);
      if (!isValidSlotHhmm(hhmm, slotMinutes)) {
        return err(400, "Invalid slot time. Bookable hours are 6:00-10:00 AM and 6:00-9:00 PM IST.");
      }

      const [slotStartDt, slotEndDt] = slotDatetimesUtc(dateStr, hhmm, slotMinutes);
      const effGrace = effectiveGraceSeconds(meta);

      let graceDt;
      let checkinFromDt;
      if (nearExpiry) {
        graceDt = new Date(now.getTime() + effGrace * 1000);
        checkinFromDt = new Date(now.getTime() - 60 * 1000);
      } else if (meta.demo) {
        graceDt = new Date(Math.max(slotStartDt.getTime(), now.getTime()) + effGrace * 1000);
        checkinFromDt = new Date(Math.min(slotStartDt.getTime() - 10 * 60 * 1000, now.getTime()));
      } else {
        graceDt = new Date(slotStartDt.getTime() + effGrace * 1000);
        if (now.getTime() >= graceDt.getTime()) {
          return err(400, "That slot already froze over! Pick an upcoming slot.");
        }
        checkinFromDt = new Date(slotStartDt.getTime() - 10 * 60 * 1000);
      }

      const userBookings = fetchUserBookings7d(hostelState, user.uid, now);
      const [allowed, reason] = checkBookingEligibility(
        user,
        userBookings,
        dateStr,
        hhmm,
        now,
        meta.prime_start || PRIME_START,
        meta.prime_end || PRIME_END
      );
      if (!allowed) return err(400, reason || "Booking not allowed by fairness rules.");

      const bookingSk = `BOOK#${dateStr}#${geyserId}#${hhmm}`;
      if (hostelState.bookings[bookingSk]) {
        return err(409, "Arre! Someone grabbed that slot half a second faster. Join the waitlist!");
      }

      const bookingId = randomHex(16);
      const nowIso = toUtcIso(now);
      const graceIso = toUtcIso(graceDt);

      hostelState.bookings[bookingSk] = {
        SK: bookingSk,
        booking_id: bookingId,
        uid: user.uid,
        user_name: user.name,
        room: user.room,
        geyser_id: geyserId,
        date: dateStr,
        hhmm,
        slot_start: toUtcIso(slotStartDt),
        slot_end: toUtcIso(slotEndDt),
        checkin_from: toUtcIso(checkinFromDt),
        grace_until: graceIso,
        status: "BOOKED",
        created_at: nowIso,
        updated_at: nowIso,
      };

      const displayTime = formatHhmmDisplay(hhmm);
      const geyserName = gmap[geyserId].name;
      const tag = nearExpiry ? " [DEMO near-expiry]" : "";
      logEvent(hostelState, `${user.name} (Room ${user.room}) booked ${geyserName} at ${displayTime}${tag}.`, "book", now);
      saveHostel(hostelState, true);

      return res(201, {
        booking: {
          booking_id: bookingId,
          booking_sk: bookingSk,
          geyser_id: geyserId,
          date: dateStr,
          hhmm,
          display_ist: displayTime,
          grace_until: graceIso,
          status: "BOOKED",
        },
        server_now: nowIso,
      });
    }

    function resolveBookingSk(body) {
      if (body.booking_sk) return String(body.booking_sk).trim();
      const gid = String(body.geyser_id || "").trim();
      const d = String(body.date || "").trim();
      const hhmm = normalizeHhmm(body.hhmm || "");
      return gid && d && hhmm ? `BOOK#${d}#${gid}#${hhmm}` : null;
    }

    function handleCancel(hostelState, user, body) {
      const bookingSk = resolveBookingSk(body);
      if (!bookingSk) return err(400, "Specify booking_sk or (geyser_id, date, hhmm).");

      const booking = hostelState.bookings[bookingSk];
      if (!booking) return err(404, "Booking not found (maybe already cancelled or expired).");
      if (booking.uid !== user.uid) return err(403, "Hands off! You can only cancel your own booking.");
      if (booking.status !== "BOOKED") return err(400, `Cannot cancel a booking in status '${booking.status}'.`);

      const now = nowDate();
      const slotStartDt = parseIso(booking.slot_start) || now;
      const strike = isLateCancel(slotStartDt, now);

      let newThandaUntil = null;
      if (strike) {
        const userBookings = fetchUserBookings7d(hostelState, user.uid, now);
        newThandaUntil = computeThandaModeUntil(userBookings, now, user.thanda_mode_until || null);
      }

      archiveAndReleaseBooking(hostelState, booking, "CANCELLED", strike, 0, 0, newThandaUntil, now);
      const promoted = promoteWaitlistForSlot(hostelState, booking.date, booking.geyser_id, booking.hhmm, now);

      const displayTime = formatHhmmDisplay(booking.hhmm);
      const geyserName = (geyserMap(hostelState.meta)[booking.geyser_id] || {}).name || booking.geyser_id;
      const strikeNote = strike ? " (late cancel = 1 strike!)" : " (free cancel)";
      const eventMsg = promoted
        ? `${user.name} cancelled ${displayTime} on ${geyserName}${strikeNote}. ${promoted.user_name} moves up from the waitlist!`
        : `${user.name} freed ${displayTime} on ${geyserName}${strikeNote}.`;
      logEvent(hostelState, eventMsg, "cancel", now);
      saveHostel(hostelState, true);

      const replyMsg = strike
        ? "Late cancel (<30m before slot) — 1 strike added! Careful, 2 strikes = Thanda Mode."
        : "Cancelled free & clear! Good karma saved.";

      return res(200, {
        cancelled: true,
        strike,
        promoted: promoted ? promoted.user_name : null,
        message: replyMsg,
        server_now: toUtcIso(now),
      });
    }

    function handleCheckin(hostelState, user, body) {
      const bookingSk = resolveBookingSk(body);
      if (!bookingSk) return err(400, "Specify booking_sk or (geyser_id, date, hhmm).");

      const booking = hostelState.bookings[bookingSk];
      if (!booking) return err(404, "Booking not found — maybe it timed out?");
      if (booking.uid !== user.uid) return err(403, "That's not your geyser slot!");
      if (booking.status !== "BOOKED") return err(400, `Already in status '${booking.status}'.`);

      const now = nowDate();
      const slotStartDt = parseIso(booking.slot_start) || now;
      const checkinFromDt = parseIso(booking.checkin_from) || new Date(slotStartDt.getTime() - 10 * 60 * 1000);
      const graceUntilDt = parseIso(booking.grace_until) || new Date(slotStartDt.getTime() + 10 * 60 * 1000);

      if (now.getTime() < checkinFromDt.getTime()) {
        const minsLeft = Math.floor((checkinFromDt.getTime() - now.getTime()) / 60000) + 1;
        return err(400, `Thoda sabr kar bhai! Check-in opens 10 mins before slot (~${minsLeft}m left).`);
      }
      if (now.getTime() > graceUntilDt.getTime()) {
        return err(400, "Grace window closed! Step Functions is sending you to Thanda Club.");
      }

      const meta = hostelState.meta;
      const geyserCfg = geyserMap(meta)[booking.geyser_id] || { id: booking.geyser_id, name: booking.geyser_id };
      const geyserBookings = Object.values(hostelState.bookings).filter(
        (b) => b.date === booking.date && b.geyser_id === booking.geyser_id
      );
      const curStatus = computeGeyserStatus(
        geyserCfg,
        geyserBookings,
        now,
        Number(meta.heat_minutes || HEAT_MINUTES),
        Number(meta.stay_hot_minutes || STAY_HOT_MINUTES)
      );
      const hotHandoff = curStatus.status === "STAYING_HOT";
      const nowIso = toUtcIso(now);

      booking.status = "CHECKED_IN";
      booking.checked_in_at = nowIso;
      booking.hot_handoff = hotHandoff;
      booking.updated_at = nowIso;

      user.score = Number(user.score || 0) + 1;

      const msg = hotHandoff
        ? `Hot handoff! ${user.name} switched ON ${geyserCfg.name} with zero wait!`
        : `${user.name} (Room ${user.room}) switched ON ${geyserCfg.name}. Heating up!`;
      logEvent(hostelState, msg, "checkin", now);
      saveHostel(hostelState, true);

      return res(200, {
        checked_in: true,
        hot_handoff: hotHandoff,
        checked_in_at: nowIso,
        server_now: nowIso,
      });
    }

    function handleDone(hostelState, user, body) {
      const bookingSk = resolveBookingSk(body);
      if (!bookingSk) return err(400, "Specify booking_sk or (geyser_id, date, hhmm).");

      const booking = hostelState.bookings[bookingSk];
      if (!booking) return err(404, "Booking not found.");
      if (booking.uid !== user.uid) return err(403, "You can only finish your own shower session!");
      if (booking.status !== "CHECKED_IN") return err(400, "Switch ON the geyser first before tapping 'I'm out'.");

      const now = nowDate();
      const nowIso = toUtcIso(now);
      booking.status = "DONE";
      booking.done_at = nowIso;
      booking.updated_at = nowIso;

      const meta = hostelState.meta;
      const stayHot = Number(meta.stay_hot_minutes || STAY_HOT_MINUTES);
      const geyserName = (geyserMap(meta)[booking.geyser_id] || {}).name || booking.geyser_id;
      logEvent(
        hostelState,
        `${user.name} is out! ${geyserName} stays hot for ${stayHot} mins — grab the hot handoff!`,
        "done",
        now
      );
      saveHostel(hostelState, true);

      return res(200, {
        done: true,
        done_at: nowIso,
        server_now: nowIso,
      });
    }

    function handleWaitlistJoin(hostelState, user, body) {
      const geyserId = String(body.geyser_id || "").trim();
      const dateStr = String(body.date || "").trim();
      const hhmm = normalizeHhmm(body.hhmm || "");
      const now = nowDate();
      const meta = hostelState.meta;

      if (!geyserMap(meta)[geyserId]) return err(400, "Unknown geyser selected.");
      if (!isValidBookingDate(dateStr, now)) return err(400, "Waitlist is only for today or tomorrow.");
      if (!isValidSlotHhmm(hhmm, Number(meta.slot_minutes || SLOT_MINUTES))) return err(400, "Invalid slot time.");

      const booking = hostelState.bookings[`BOOK#${dateStr}#${geyserId}#${hhmm}`];
      if (!booking) return err(400, "This slot is literally free! Just book it directly.");
      if (booking.uid === user.uid) return err(400, "You already own this slot, boss!");
      if (booking.status !== "BOOKED") return err(400, "This slot is already in progress or finished — try the next one.");

      const userBookings = fetchUserBookings7d(hostelState, user.uid, now);
      const [allowed, reason] = checkBookingEligibility(
        user,
        userBookings,
        dateStr,
        hhmm,
        now,
        meta.prime_start || PRIME_START,
        meta.prime_end || PRIME_END
      );
      if (!allowed) return err(400, reason || "Not eligible for this slot.");

      const waitPrefix = `WAIT#${dateStr}#${geyserId}#${hhmm}#`;
      const existingWait = Object.values(hostelState.waitlists).filter((w) => w.SK.startsWith(waitPrefix));
      if (existingWait.some((w) => w.uid === user.uid)) {
        return err(400, "You're already in the waitlist queue for this slot!");
      }

      const ms = now.getTime();
      const nowIso = toUtcIso(now);
      const sk = `${waitPrefix}${String(ms).padStart(13, "0")}#${user.uid}`;
      hostelState.waitlists[sk] = {
        SK: sk,
        uid: user.uid,
        user_name: user.name,
        room: user.room,
        geyser_id: geyserId,
        date: dateStr,
        hhmm,
        joined_at: nowIso,
      };

      const displayTime = formatHhmmDisplay(hhmm);
      const geyserName = geyserMap(meta)[geyserId].name;
      logEvent(hostelState, `${user.name} joined waitlist for ${geyserName} at ${displayTime}.`, "waitlist", now);
      saveHostel(hostelState, true);

      return res(201, { waitlisted: true, server_now: nowIso });
    }

    function handleWaitlistLeave(hostelState, user, body) {
      const geyserId = String(body.geyser_id || "").trim();
      const dateStr = String(body.date || "").trim();
      const hhmm = normalizeHhmm(body.hhmm || "");
      if (!geyserId || !dateStr || !hhmm) return err(400, "Specify geyser_id, date, and hhmm.");

      const waitPrefix = `WAIT#${dateStr}#${geyserId}#${hhmm}#`;
      let removed = false;
      for (const sk of Object.keys(hostelState.waitlists)) {
        if (sk.startsWith(waitPrefix) && hostelState.waitlists[sk].uid === user.uid) {
          delete hostelState.waitlists[sk];
          removed = true;
        }
      }
      if (removed) saveHostel(hostelState, true);

      return res(200, { removed, server_now: toUtcIso(nowDate()) });
    }

    function handleDemoSeed(hostelState) {
      const now = nowDate();
      const nowIso = toUtcIso(now);
      const todayIst = istDateStr(now);
      const meta = hostelState.meta;
      meta.demo = true;

      const fakeResidents = [
        { uid: "demo-rohan", name: "Rohan", room: "204", score: 2, no_shows: 2 },
        { uid: "demo-aman", name: "Aman", room: "108", score: 9, no_shows: 0 },
        { uid: "demo-priya", name: "Priya", room: "302", score: 11, no_shows: 0 },
        { uid: "demo-kabir", name: "Kabir", room: "112", score: 1, no_shows: 3 },
        { uid: "demo-sneha", name: "Sneha", room: "215", score: 7, no_shows: 0 },
        { uid: "demo-vikram", name: "Vikram", room: "309", score: 6, no_shows: 1 },
        { uid: "demo-ananya", name: "Ananya", room: "105", score: 8, no_shows: 0 },
        { uid: "demo-dev", name: "Dev", room: "219", score: 4, no_shows: 1 },
      ];

      fakeResidents.forEach((r) => {
        hostelState.users[r.uid] = {
          uid: r.uid,
          hostel_id: meta.hostel_id,
          name: r.name,
          room: r.room,
          token: `${meta.hostel_id}.${r.uid}.demo`,
          score: r.score,
          no_shows: r.no_shows,
          created_at: nowIso,
        };
      });

      // Clean previous demo-* entries on todayIst
      for (const sk of Object.keys(hostelState.bookings)) {
        if (hostelState.bookings[sk].date === todayIst && String(hostelState.bookings[sk].uid || "").startsWith("demo-")) {
          delete hostelState.bookings[sk];
        }
      }
      for (const sk of Object.keys(hostelState.waitlists)) {
        if (hostelState.waitlists[sk].date === todayIst && String(hostelState.waitlists[sk].uid || "").startsWith("demo-")) {
          delete hostelState.waitlists[sk];
        }
      }
      hostelState.history = hostelState.history.filter(
        (h) => !(h.date === todayIst && String(h.uid || "").startsWith("demo-"))
      );

      const geysers = meta.geysers || DEFAULT_GEYSERS;
      const g1 = geysers[0].id;
      const g2 = geysers[Math.min(1, geysers.length - 1)].id;
      const g3 = geysers[Math.min(2, geysers.length - 1)].id;
      const slotMinutes = Number(meta.slot_minutes || SLOT_MINUTES);

      function putDemoBooking(resident, gid, hhmm, status, graceDt, checkedInAt = null, doneAt = null) {
        const sk = `BOOK#${todayIst}#${gid}#${hhmm}`;
        if (hostelState.bookings[sk]) return;
        const bid = randomHex(16);
        const [sDt, eDt] = slotDatetimesUtc(todayIst, hhmm, slotMinutes);
        const item = {
          SK: sk,
          booking_id: bid,
          uid: resident.uid,
          user_name: resident.name,
          room: resident.room,
          geyser_id: gid,
          date: todayIst,
          hhmm,
          slot_start: toUtcIso(sDt),
          slot_end: toUtcIso(eDt),
          checkin_from: toUtcIso(new Date(now.getTime() - 5 * 60 * 1000)),
          grace_until: toUtcIso(graceDt),
          status,
          created_at: nowIso,
          updated_at: nowIso,
        };
        if (checkedInAt) item.checked_in_at = toUtcIso(checkedInAt);
        if (doneAt) item.done_at = toUtcIso(doneAt);
        hostelState.bookings[sk] = item;
      }

      const byUid = {};
      fakeResidents.forEach((r) => {
        byUid[r.uid] = r;
      });

      putDemoBooking(
        byUid["demo-priya"],
        g1,
        "0615",
        "DONE",
        new Date(now.getTime() + 10 * 60 * 1000),
        new Date(now.getTime() - 20 * 60 * 1000),
        new Date(now.getTime() - 6 * 60 * 1000)
      );
      putDemoBooking(byUid["demo-rohan"], g1, "0700", "BOOKED", new Date(now.getTime() + demoGraceSeconds * 1000));
      putDemoBooking(byUid["demo-sneha"], g1, "0730", "BOOKED", new Date(now.getTime() + 3 * 3600 * 1000));

      putDemoBooking(
        byUid["demo-vikram"],
        g2,
        "0645",
        "CHECKED_IN",
        new Date(now.getTime() + 10 * 60 * 1000),
        new Date(now.getTime() - 4 * 60 * 1000)
      );
      putDemoBooking(
        byUid["demo-ananya"],
        g2,
        "0715",
        "BOOKED",
        new Date(now.getTime() + (demoGraceSeconds + 15) * 1000)
      );
      putDemoBooking(byUid["demo-kabir"], g2, "0800", "BOOKED", new Date(now.getTime() + 3 * 3600 * 1000));

      putDemoBooking(byUid["demo-dev"], g3, "1830", "BOOKED", new Date(now.getTime() + 4 * 3600 * 1000));

      [
        [byUid["demo-aman"], g1, "0700"],
        [byUid["demo-kabir"], g1, "0700"],
        [byUid["demo-dev"], g2, "0715"],
      ].forEach(([r, gid, hhmm], idx) => {
        const ms = now.getTime() + idx;
        const sk = `WAIT#${todayIst}#${gid}#${hhmm}#${String(ms).padStart(13, "0")}#${r.uid}`;
        hostelState.waitlists[sk] = {
          SK: sk,
          uid: r.uid,
          user_name: r.name,
          room: r.room,
          geyser_id: gid,
          date: todayIst,
          hhmm,
          joined_at: toUtcIso(new Date(now.getTime() + idx * 1000)),
        };
      });

      logEvent(
        hostelState,
        `Demo mode ON! 8 residents loaded. Watch Rohan's 7:00 AM slot auto-release in ${demoGraceSeconds}s!`,
        "demo",
        now
      );
      saveHostel(hostelState, true);

      return res(200, {
        seeded: true,
        demo_grace_seconds: demoGraceSeconds,
        server_now: nowIso,
      });
    }

    function request(method, pathWithQuery, body = {}, token = null) {
      const m = String(method || "GET").toUpperCase();
      const [rawPath, qs] = String(pathWithQuery || "/").split("?");
      const path = rawPath.replace(/\/+$/, "") || "/";
      const query = {};
      if (qs) {
        new URLSearchParams(qs).forEach((v, k) => {
          query[k] = v;
        });
      }

      if (m === "POST" && path === "/hostels") return handleCreateHostel(body || {});
      if (m === "POST" && path === "/join") return handleJoinHostel(body || {});

      const auth = authenticate(token);
      if (auth.error) return auth.error;
      const { hostelState, user } = auth;

      if (m === "GET" && path === "/board") return handleGetBoard(hostelState, user, query);
      if (m === "POST" && path === "/book") return handleBook(hostelState, user, body || {});
      if (m === "POST" && path === "/cancel") return handleCancel(hostelState, user, body || {});
      if (m === "POST" && path === "/checkin") return handleCheckin(hostelState, user, body || {});
      if (m === "POST" && path === "/done") return handleDone(hostelState, user, body || {});
      if (m === "POST" && path === "/waitlist") return handleWaitlistJoin(hostelState, user, body || {});
      if (m === "POST" && path === "/waitlist/leave") return handleWaitlistLeave(hostelState, user, body || {});
      if (m === "POST" && path === "/demo/seed") return handleDemoSeed(hostelState);

      return err(404, `Route not found: ${m} ${path}`);
    }

    return {
      request,
      sweepAllHostels,
      startScheduler() {
        if (typeof setInterval === "undefined") return null;
        return setInterval(() => {
          sweepAllHostels();
        }, 1000);
      },
    };
  }

  // Auto-init singleton + cross-tab listeners in browser
  let defaultEngine = null;
  if (typeof window !== "undefined") {
    defaultEngine = createEngine();
    defaultEngine.startScheduler();

    if (typeof BroadcastChannel !== "undefined") {
      try {
        const rx = new BroadcastChannel(CHANNEL_NAME);
        rx.onmessage = (ev) => {
          if (ev && ev.data && ev.data.type === "hostel-updated") {
            window.dispatchEvent(new CustomEvent("garam:local-sync", { detail: ev.data }));
          }
        };
      } catch {
        // Ignore
      }
    }

    window.addEventListener("storage", (ev) => {
      if (ev.key && ev.key.startsWith(HOSTEL_KEY_PREFIX)) {
        const hostelId = ev.key.slice(HOSTEL_KEY_PREFIX.length);
        window.dispatchEvent(new CustomEvent("garam:local-sync", { detail: { hostel_id: hostelId } }));
      }
    });
  }

  return {
    createEngine,
    createMemoryStorage,
    request(method, path, body, token) {
      if (!defaultEngine) defaultEngine = createEngine();
      return defaultEngine.request(method, path, body, token);
    },
    sweepAllHostels() {
      if (!defaultEngine) defaultEngine = createEngine();
      return defaultEngine.sweepAllHostels();
    },
  };
});
