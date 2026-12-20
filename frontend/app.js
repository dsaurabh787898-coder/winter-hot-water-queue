(function () {
  "use strict";

  const SESSION_KEY = "garam_pani_session";
  const RING_CIRCUMFERENCE = 213.6;
  const POLL_MS = 3000;

  const params = new URLSearchParams(window.location.search);
  const DEMO_MODE_UI = params.get("demo") === "1" || params.get("demo") === "true";
  const API_OVERRIDE = params.get("api");
  const REDUCED_MOTION = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const rawConfigUrl = API_OVERRIDE || (window.GARAM_PANI_CONFIG && window.GARAM_PANI_CONFIG.API_URL) || "";
  const API_URL = rawConfigUrl.replace(/\/+$/, "");
  const USE_LOCAL_ENGINE = !API_URL || API_URL.toLowerCase() === "local";
  const SESSION_STORE = USE_LOCAL_ENGINE ? sessionStorage : localStorage;

  const state = {
    session: loadSession(),
    serverOffsetMs: 0,
    board: null,
    selectedDate: null,
    selectedPeriod: guessDefaultPeriod(),
    selectedLb: "garam_gang",
    openSlotKey: null,
    pollTimer: null,
    inFlight: false,
    lastEventsSig: "",
    lastLbSig: "",
    lastSlotLayoutKey: "",
    displayedScore: null,
    myGeyserPrevStatus: {},
    geyserCards: {},
    slotButtons: {},
  };

  // DOM refs
  const $ = (id) => document.getElementById(id);
  const els = {
    landingView: $("landing-view"),
    boardView: $("board-view"),
    networkBanner: $("network-banner"),
    networkBannerText: $("network-banner-text"),
    btnRetryNetwork: $("btn-retry-network"),
    toastContainer: $("toast-container"),
    tabJoin: $("tab-join"),
    tabCreate: $("tab-create"),
    formJoin: $("form-join"),
    formCreate: $("form-create"),
    btnJoinSubmit: $("btn-join-submit"),
    btnCreateSubmit: $("btn-create-submit"),
    hostelName: $("hostel-name"),
    hostelCodeBtn: $("hostel-code-btn"),
    hostelCode: $("hostel-code"),
    demoBadge: $("demo-badge"),
    userGreeting: $("user-greeting"),
    statPasses: $("stat-passes"),
    statStrikes: $("stat-strikes"),
    statScore: $("stat-score"),
    btnLogout: $("btn-logout"),
    thandaBanner: $("thanda-banner"),
    thandaUntilText: $("thanda-until-text"),
    demoPanel: $("demo-panel"),
    btnDemoSeed: $("btn-demo-seed"),
    btnDemoExpiry: $("btn-demo-expiry"),
    demoStatusText: $("demo-status-text"),
    boardSkeleton: $("board-skeleton"),
    boardContent: $("board-content"),
    geysersGrid: $("geysers-grid"),
    dateTabToday: $("date-tab-today"),
    dateTabTomorrow: $("date-tab-tomorrow"),
    periodTabMorning: $("period-tab-morning"),
    periodTabEvening: $("period-tab-evening"),
    quotaDailyText: $("quota-daily-text"),
    slotsContainer: $("slots-container"),
    eventsList: $("events-list"),
    lbTabGaram: $("lb-tab-garam"),
    lbTabThanda: $("lb-tab-thanda"),
    leaderboardList: $("leaderboard-list"),
    mySlotSticky: $("my-slot-sticky"),
    stickyStatusPill: $("sticky-status-pill"),
    stickyCountdown: $("sticky-countdown"),
    stickyTitle: $("sticky-title"),
    stickySub: $("sticky-sub"),
    btnStickyDetails: $("btn-sticky-details"),
    btnStickyAction: $("btn-sticky-action"),
    slotSheet: $("slot-sheet"),
    sheetBackdrop: $("sheet-backdrop"),
    sheetClose: $("sheet-close"),
    sheetGeyser: $("sheet-geyser"),
    sheetPrimeTag: $("sheet-prime-tag"),
    sheetTitle: $("sheet-title"),
    sheetDesc: $("sheet-desc"),
    sheetMeta: $("sheet-meta"),
    sheetActions: $("sheet-actions"),
    snowCanvas: $("snow-canvas"),
    confettiCanvas: $("confetti-canvas"),
  };

  function guessDefaultPeriod() {
    const istMinutes = (new Date().getUTCHours() * 60 + new Date().getUTCMinutes() + 330) % 1440;
    return istMinutes >= 12 * 60 ? "evening" : "morning";
  }

  function loadSession() {
    try {
      const raw = SESSION_STORE.getItem(SESSION_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  function saveSession(session) {
    state.session = session;
    SESSION_STORE.setItem(SESSION_KEY, JSON.stringify(session));
  }

  function clearSession() {
    state.session = null;
    state.board = null;
    SESSION_STORE.removeItem(SESSION_KEY);
  }

  function nowServerMs() {
    return Date.now() + state.serverOffsetMs;
  }

  function syncServerClock(serverNowIso) {
    if (!serverNowIso) return;
    const parsed = Date.parse(serverNowIso);
    if (!Number.isNaN(parsed)) {
      state.serverOffsetMs = parsed - Date.now();
    }
  }

  function formatMmSs(ms) {
    const totalSec = Math.max(0, Math.ceil(ms / 1000));
    const m = Math.floor(totalSec / 60);
    const s = totalSec % 60;
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }

  function formatIstShort(isoStr) {
    if (!isoStr) return "";
    return new Intl.DateTimeFormat("en-IN", {
      timeZone: "Asia/Kolkata",
      day: "numeric",
      month: "short",
      hour: "numeric",
      minute: "2-digit",
    }).format(new Date(isoStr));
  }

  function formatRelativeTime(isoStr) {
    if (!isoStr) return "";
    const diffSec = Math.max(0, Math.floor((nowServerMs() - Date.parse(isoStr)) / 1000));
    if (diffSec < 10) return "just now";
    if (diffSec < 60) return `${diffSec}s ago`;
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
    return `${Math.floor(diffSec / 3600)}h ago`;
  }

  function initials(name) {
    if (!name) return "?";
    return name
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((p) => p[0].toUpperCase())
      .join("");
  }

  function vibrate(pattern) {
    if (navigator.vibrate) {
      try {
        navigator.vibrate(pattern);
      } catch {
        // Ignore on unsupported browsers
      }
    }
  }

  function triggerShake(el) {
    if (!el || REDUCED_MOTION) return;
    el.classList.remove("shake");
    void el.offsetWidth;
    el.classList.add("shake");
  }

  function showToast(message, variant = "info") {
    const toast = document.createElement("div");
    toast.className = `toast toast-${variant}`;
    const text = document.createElement("span");
    text.textContent = message;
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "toast-close";
    closeBtn.setAttribute("aria-label", "Dismiss notification");
    closeBtn.textContent = "×";
    const dismiss = () => {
      toast.style.opacity = "0";
      toast.style.transition = "opacity 0.2s ease";
      setTimeout(() => toast.remove(), 220);
    };
    closeBtn.addEventListener("click", dismiss);
    toast.appendChild(text);
    toast.appendChild(closeBtn);
    els.toastContainer.appendChild(toast);
    setTimeout(dismiss, 4500);
  }

  function checkApiConfigured(notify = false) {
    if (USE_LOCAL_ENGINE) return true;
    if (API_URL.includes("YOUR-API-ID")) {
      if (notify) {
        showToast("Set API_URL in frontend/config.js (or pass ?api=...) to connect.", "error");
      }
      return false;
    }
    return true;
  }

  async function apiFetch(path, options = {}) {
    if (USE_LOCAL_ENGINE && window.GaramEngine) {
      let body = {};
      if (options.body) {
        try {
          body = typeof options.body === "string" ? JSON.parse(options.body) : options.body;
        } catch {
          body = {};
        }
      }
      const token = state.session && state.session.token ? state.session.token : null;
      const resp = window.GaramEngine.request(options.method || "GET", path, body, token);
      const data = resp.data || {};
      if (data.server_now) syncServerClock(data.server_now);
      if (resp.status >= 400) {
        const err = new Error(data.error || `Request failed (${resp.status})`);
        err.status = resp.status;
        throw err;
      }
      els.networkBanner.classList.add("hidden");
      return data;
    }

    if (!checkApiConfigured(true)) {
      throw new Error("API_URL is not configured in frontend/config.js");
    }
    const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
    if (state.session && state.session.token) {
      headers.Authorization = `Bearer ${state.session.token}`;
    }

    const res = await fetch(`${API_URL}${path}`, {
      ...options,
      headers,
    });
    let data = {};
    try {
      data = await res.json();
    } catch {
      data = {};
    }
    if (data.server_now) syncServerClock(data.server_now);
    if (!res.ok) {
      const err = new Error(data.error || `Request failed (${res.status})`);
      err.status = res.status;
      throw err;
    }
    els.networkBanner.classList.add("hidden");
    return data;
  }

  // LANDING / AUTH
  function switchAuthTab(mode) {
    const isJoin = mode === "join";
    els.tabJoin.classList.toggle("active", isJoin);
    els.tabJoin.setAttribute("aria-selected", String(isJoin));
    els.tabCreate.classList.toggle("active", !isJoin);
    els.tabCreate.setAttribute("aria-selected", String(!isJoin));
    els.formJoin.classList.toggle("hidden", !isJoin);
    els.formCreate.classList.toggle("hidden", isJoin);
  }

  async function handleJoinSubmit(e) {
    e.preventDefault();
    const join_code = $("join-code").value.trim().toUpperCase();
    const name = $("join-name").value.trim();
    const room = $("join-room").value.trim();
    if (join_code.length !== 6 || !name || !room) {
      triggerShake(els.formJoin);
      showToast("Fill in the 6-char code, your name, and room!", "error");
      return;
    }

    els.btnJoinSubmit.disabled = true;
    els.btnJoinSubmit.textContent = "Entering...";
    try {
      const data = await apiFetch("/join", {
        method: "POST",
        body: JSON.stringify({ join_code, name, room }),
      });
      saveSession({
        token: data.token,
        hostel_id: data.hostel.hostel_id,
        uid: data.user.uid,
        name: data.user.name,
        room: data.user.room,
      });
      vibrate(25);
      enterBoard();
    } catch (err) {
      triggerShake(els.formJoin);
      vibrate([35, 35, 35]);
      showToast(err.message, "error");
    } finally {
      els.btnJoinSubmit.disabled = false;
      els.btnJoinSubmit.textContent = "Enter the Queue";
    }
  }

  async function handleCreateSubmit(e) {
    e.preventDefault();
    const hostelName = $("create-hostel-name").value.trim();
    const name = $("create-name").value.trim();
    const room = $("create-room").value.trim();
    if (hostelName.length < 2 || !name || !room) {
      triggerShake(els.formCreate);
      showToast("Enter hostel name, your name, and room number!", "error");
      return;
    }

    els.btnCreateSubmit.disabled = true;
    els.btnCreateSubmit.textContent = "Setting up geysers...";
    try {
      const created = await apiFetch("/hostels", {
        method: "POST",
        body: JSON.stringify({ name: hostelName }),
      });
      const joined = await apiFetch("/join", {
        method: "POST",
        body: JSON.stringify({ join_code: created.join_code, name, room }),
      });
      saveSession({
        token: joined.token,
        hostel_id: joined.hostel.hostel_id,
        uid: joined.user.uid,
        name: joined.user.name,
        room: joined.user.room,
      });
      vibrate(30);
      showToast(`Hostel created! Share code ${created.join_code} with wingies.`, "warm");
      enterBoard();
    } catch (err) {
      triggerShake(els.formCreate);
      vibrate([35, 35, 35]);
      showToast(err.message, "error");
    } finally {
      els.btnCreateSubmit.disabled = false;
      els.btnCreateSubmit.textContent = "Create Hostel & Open Board";
    }
  }

  // BOARD LIFECYCLE
  function enterBoard() {
    els.landingView.classList.add("hidden");
    els.boardView.classList.remove("hidden");
    els.demoPanel.classList.toggle("hidden", !DEMO_MODE_UI);
    els.boardSkeleton.classList.remove("hidden");
    els.boardContent.classList.add("hidden");
    state.selectedDate = null;
    state.geyserCards = {};
    state.slotButtons = {};
    state.lastSlotLayoutKey = "";
    els.geysersGrid.innerHTML = "";
    els.slotsContainer.innerHTML = "";
    window.dispatchEvent(new CustomEvent("garam:board-state", { detail: { active: true } }));
    fetchBoard();
    startPolling();
  }

  function leaveBoard() {
    stopPolling();
    clearSession();
    closeSlotSheet();
    els.mySlotSticky.classList.add("hidden");
    els.boardView.classList.add("hidden");
    els.landingView.classList.remove("hidden");
    window.dispatchEvent(new CustomEvent("garam:board-state", { detail: { active: false } }));
  }

  function startPolling() {
    stopPolling();
    state.pollTimer = setInterval(() => {
      if (document.visibilityState === "visible") {
        fetchBoard();
      }
    }, POLL_MS);
  }

  function stopPolling() {
    if (state.pollTimer) {
      clearInterval(state.pollTimer);
      state.pollTimer = null;
    }
  }

  async function fetchBoard() {
    if (!state.session || state.inFlight) return;
    state.inFlight = true;
    try {
      const q = state.selectedDate ? `?date=${encodeURIComponent(state.selectedDate)}` : "";
      const data = await apiFetch(`/board${q}`);
      state.board = data;
      if (!state.selectedDate) {
        state.selectedDate = data.selected_date;
      }
      els.boardSkeleton.classList.add("hidden");
      els.boardContent.classList.remove("hidden");
      renderBoard(data);
    } catch (err) {
      if (err.status === 401 || err.status === 404) {
        showToast(err.message, "error");
        leaveBoard();
      } else {
        els.networkBannerText.textContent = `Sync issue: ${err.message}`;
        els.networkBanner.classList.remove("hidden");
      }
    } finally {
      state.inFlight = false;
    }
  }

  // RENDERING (ZERO-FLICKER IN-PLACE UPDATES)
  function renderBoard(board) {
    renderTopbar(board);
    renderGeysers(board);
    renderDatePeriodTabs(board);
    renderSlots(board);
    renderEvents(board);
    renderLeaderboards(board);
    renderStickySlot(board);
    if (state.openSlotKey) {
      refreshOpenSheet(board);
    }
  }

  function animateCount(el, fromVal, toVal) {
    if (fromVal === null || fromVal === toVal || REDUCED_MOTION) {
      el.textContent = String(toVal);
      return;
    }
    const start = performance.now();
    const duration = 450;
    function step(ts) {
      const t = Math.min(1, (ts - start) / duration);
      const cur = Math.round(fromVal + (toVal - fromVal) * t);
      el.textContent = String(cur);
      if (t < 1) requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
  }

  function renderTopbar(board) {
    const { hostel, me, my_quota } = board;
    els.hostelName.textContent = hostel.name;
    els.hostelCode.textContent = hostel.join_code;
    els.demoBadge.classList.toggle("hidden", !hostel.demo);
    els.userGreeting.textContent = `Namaste ${me.name} (Room ${me.room}) • ${my_quota.slots_used_today}/${my_quota.slots_max_today} slots used`;
    els.statPasses.textContent = `${my_quota.prime_passes_left}/${my_quota.prime_passes_max}`;
    els.statStrikes.textContent = `${my_quota.strikes_7d}/2`;
    els.quotaDailyText.textContent = `Selected day: ${my_quota.slots_used_today}/${my_quota.slots_max_today} slots`;

    animateCount(els.statScore, state.displayedScore, me.score);
    state.displayedScore = me.score;

    if (my_quota.in_thanda_mode && my_quota.thanda_mode_until) {
      els.thandaUntilText.textContent = formatIstShort(my_quota.thanda_mode_until);
      els.thandaBanner.classList.remove("hidden");
    } else {
      els.thandaBanner.classList.add("hidden");
    }
  }

  function createGeyserCard(g) {
    const card = document.createElement("article");
    card.className = "geyser-card glass";
    card.dataset.status = g.status;
    card.innerHTML = `
      <div class="thermo-wrap" aria-hidden="true">
        <div class="steam-wrap">
          <span class="steam-puff"></span>
          <span class="steam-puff"></span>
          <span class="steam-puff"></span>
        </div>
        <div class="thermo-bar">
          <div class="thermo-fill"></div>
        </div>
      </div>
      <div class="ring-wrap">
        <svg class="ring-svg" viewBox="0 0 82 82">
          <circle class="ring-bg" cx="41" cy="41" r="34"></circle>
          <circle class="ring-fg" cx="41" cy="41" r="34"></circle>
        </svg>
        <div class="ring-center">
          <span class="ring-time">--:--</span>
          <span class="ring-caption">IDLE</span>
        </div>
      </div>
      <div class="geyser-body">
        <div class="geyser-head">
          <h3 class="geyser-name"></h3>
          <span class="status-pill"></span>
        </div>
        <p class="geyser-sub"></p>
        <div class="geyser-footer">
          <span class="geyser-next"></span>
          <span class="geyser-queue"></span>
        </div>
      </div>
    `;
    return {
      card,
      ringFg: card.querySelector(".ring-fg"),
      ringTime: card.querySelector(".ring-time"),
      ringCaption: card.querySelector(".ring-caption"),
      name: card.querySelector(".geyser-name"),
      pill: card.querySelector(".status-pill"),
      sub: card.querySelector(".geyser-sub"),
      next: card.querySelector(".geyser-next"),
      queue: card.querySelector(".geyser-queue"),
    };
  }

  function statusLabel(status) {
    switch (status) {
      case "HEATING": return "Heating";
      case "HOT": return "Hot & Ready";
      case "IN_USE": return "In Use";
      case "STAYING_HOT": return "Hot Handoff";
      default: return "Cold";
    }
  }

  function renderGeysers(board) {
    const myUid = board.me.uid;
    board.geysers.forEach((g) => {
      let refs = state.geyserCards[g.id];
      if (!refs) {
        refs = createGeyserCard(g);
        state.geyserCards[g.id] = refs;
        els.geysersGrid.appendChild(refs.card);
      }

      // Check confetti trigger: user's active geyser turned HOT or IN_USE from HEATING
      const isMineActive = g.current_booking && g.current_booking.uid === myUid;
      const prevStatus = state.myGeyserPrevStatus[g.id];
      if (isMineActive && prevStatus === "HEATING" && (g.status === "HOT" || g.status === "IN_USE")) {
        showToast("🔥 Garam pani aa gaya! Your geyser is hot!", "warm");
        launchConfetti();
        vibrate([40, 60, 80]);
      }
      state.myGeyserPrevStatus[g.id] = isMineActive ? g.status : null;

      refs.card.dataset.status = g.status;
      refs.name.textContent = g.name;
      refs.pill.dataset.status = g.status;
      refs.pill.textContent = statusLabel(g.status);

      if (g.status === "HEATING") {
        refs.sub.textContent = `${g.current_booking?.user_name || "Someone"} switched ON • Heating up`;
      } else if (g.status === "HOT") {
        refs.sub.textContent = `Pre-heated for ${g.current_booking?.user_name || "resident"}!`;
      } else if (g.status === "IN_USE") {
        refs.sub.textContent = `${g.current_booking?.user_name || "Someone"} (Rm ${g.current_booking?.room || "-"}) is inside`;
      } else if (g.status === "STAYING_HOT") {
        refs.sub.textContent = "Hot handoff! Next resident skips heating";
      } else {
        refs.sub.textContent = "Idle — takes 10 min to heat when switched ON";
      }

      refs.next.textContent = g.next_booking
        ? `Next: ${g.next_booking.display_ist} (${g.next_booking.user_name})`
        : "No upcoming queue";
      refs.queue.textContent = g.queue_length > 0 ? `• ${g.queue_length} queued` : "";
    });
    updateLiveCountdowns();
  }

  function renderDatePeriodTabs(board) {
    const isToday = board.selected_date === board.today_ist;
    els.dateTabToday.classList.toggle("active", isToday);
    els.dateTabToday.setAttribute("aria-selected", String(isToday));
    els.dateTabTomorrow.classList.toggle("active", !isToday);
    els.dateTabTomorrow.setAttribute("aria-selected", String(!isToday));

    const isMorning = state.selectedPeriod === "morning";
    els.periodTabMorning.classList.toggle("active", isMorning);
    els.periodTabMorning.setAttribute("aria-selected", String(isMorning));
    els.periodTabEvening.classList.toggle("active", !isMorning);
    els.periodTabEvening.setAttribute("aria-selected", String(!isMorning));
  }

  function slotKey(s) {
    return `${s.date}|${s.geyser_id}|${s.hhmm}`;
  }

  function renderSlots(board) {
    const geysers = board.hostel.geysers;
    const filtered = board.slots.filter((s) => s.period === state.selectedPeriod);
    const layoutKey = `${board.selected_date}|${state.selectedPeriod}|${geysers.map((g) => g.id).join(",")}`;

    // Build grid skeleton once per date/period/geyser set
    if (state.lastSlotLayoutKey !== layoutKey) {
      state.lastSlotLayoutKey = layoutKey;
      state.slotButtons = {};
      els.slotsContainer.innerHTML = "";

      const headRow = document.createElement("div");
      headRow.className = "slots-head-row";
      headRow.innerHTML = `<div class="slots-head-cell">Time</div>` +
        geysers.map((g) => `<div class="slots-head-cell">${escapeHtml(g.name.split("-")[0].trim())}</div>`).join("");
      els.slotsContainer.appendChild(headRow);

      // Unique times in order
      const times = [];
      const seen = new Set();
      filtered.forEach((s) => {
        if (!seen.has(s.hhmm)) {
          seen.add(s.hhmm);
          times.push(s);
        }
      });

      times.forEach((t) => {
        const row = document.createElement("div");
        row.className = "slot-row";

        const timeCell = document.createElement("div");
        timeCell.className = "slot-time-cell";
        timeCell.innerHTML = `<span>${escapeHtml(t.display_ist)}</span>${
          t.is_prime ? '<span class="prime-mini">🔥 PRIME</span>' : ""
        }`;
        row.appendChild(timeCell);

        geysers.forEach((g) => {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "slot-btn";
          const key = `${board.selected_date}|${g.id}|${t.hhmm}`;
          btn.dataset.slotKey = key;
          btn.innerHTML = `<span class="slot-main-label"></span><span class="slot-sub-label"></span>`;
          btn.addEventListener("click", () => openSlotSheet(key));
          row.appendChild(btn);
          state.slotButtons[key] = {
            btn,
            main: btn.querySelector(".slot-main-label"),
            sub: btn.querySelector(".slot-sub-label"),
          };
        });

        els.slotsContainer.appendChild(row);
      });
    }

    // Patch slot button contents in place
    filtered.forEach((s) => {
      const key = slotKey(s);
      const refs = state.slotButtons[key];
      if (!refs) return;
      refs.btn.dataset.state = s.state;
      refs.btn.dataset.past = String(Boolean(s.is_past));

      if (s.state === "free") {
        refs.main.textContent = s.is_past ? "Passed" : "Free";
        refs.sub.innerHTML = s.is_prime && !s.is_past ? "🔥 Tap" : "";
      } else if (s.state === "mine") {
        refs.main.textContent = "YOU";
        refs.sub.textContent = s.booking.status === "CHECKED_IN" ? "⚡ ON" : s.booking.status === "DONE" ? "✓ Done" : "Booked";
      } else {
        const name = s.booking.user_name || "Taken";
        refs.main.textContent = `${initials(name)} • ${s.booking.room || ""}`;
        const parts = [];
        if (s.booking.status === "CHECKED_IN") parts.push("⚡");
        if (s.booking.status === "DONE") parts.push("✓");
        if (s.waitlist_count > 0) {
          parts.push(`<span class="wl-pill">WL ${s.waitlist_count}${s.on_waitlist ? ` (#${s.waitlist_position})` : ""}</span>`);
        }
        refs.sub.innerHTML = parts.join(" ");
      }
    });
  }

  function renderEvents(board) {
    const sig = board.events.map((e) => e.id).join("|");
    if (sig === state.lastEventsSig) return;
    state.lastEventsSig = sig;

    if (!board.events.length) {
      els.eventsList.innerHTML = `<li class="empty-state">Quiet hostel morning... book a slot to start the charcha!</li>`;
      return;
    }

    els.eventsList.innerHTML = board.events
      .map(
        (ev) => `<li class="event-item">${escapeHtml(ev.message)}<span class="event-time">${escapeHtml(formatRelativeTime(ev.created_at))}</span></li>`
      )
      .join("");
  }

  function renderLeaderboards(board) {
    const list = board.leaderboards[state.selectedLb] || [];
    const sig = state.selectedLb + ":" + JSON.stringify(list);
    if (sig === state.lastLbSig) return;
    state.lastLbSig = sig;

    const isGaram = state.selectedLb === "garam_gang";
    els.lbTabGaram.classList.toggle("active", isGaram);
    els.lbTabThanda.classList.toggle("active", !isGaram);

    if (!list.length) {
      els.leaderboardList.innerHTML = `<li class="empty-state">${
        isGaram ? "No scores yet — check in on time to lead Garam Gang!" : "Zero residents in Thanda Club! Sab punctual hain!"
      }</li>`;
      return;
    }

    els.leaderboardList.innerHTML = list
      .map((u, idx) => {
        const right = isGaram ? `${u.score} pts` : `${u.no_shows} no-show${u.no_shows > 1 ? "s" : ""}`;
        return `<li class="lb-item">
          <span><span class="lb-rank">#${idx + 1}</span>${escapeHtml(u.name)} <span class="muted-small">(Rm ${escapeHtml(u.room)})</span></span>
          <span class="lb-score">${escapeHtml(right)}</span>
        </li>`;
      })
      .join("");
  }

  function renderStickySlot(board) {
    const active = board.my_bookings && board.my_bookings[0];
    if (!active) {
      els.mySlotSticky.classList.add("hidden");
      return;
    }
    els.mySlotSticky.classList.remove("hidden");
    els.stickyStatusPill.textContent = active.status === "CHECKED_IN" ? "ACTIVE" : "NEXT SLOT";
    els.stickyStatusPill.dataset.status = active.status === "CHECKED_IN" ? "HOT" : "HEATING";
    els.stickyTitle.textContent = `${active.display_ist} • ${active.geyser_name}`;

    const nowMs = nowServerMs();
    const checkinFromMs = Date.parse(active.checkin_from);
    if (active.status === "BOOKED") {
      const canCheckIn = nowMs >= checkinFromMs;
      els.btnStickyAction.textContent = "Switch ON Geyser";
      els.btnStickyAction.disabled = !canCheckIn;
      els.stickySub.textContent = canCheckIn
        ? "Geyser ready for check-in! Tap before grace ends."
        : "Check-in opens 10 mins before your slot";
    } else {
      els.btnStickyAction.textContent = "I'm out, geyser free";
      els.btnStickyAction.disabled = false;
      els.stickySub.textContent = active.hot_handoff
        ? "Hot handoff active — enjoy your garam shower!"
        : "Tap when finished so the next person gets a hot handoff";
    }
    updateLiveCountdowns();
  }

  function updateLiveCountdowns() {
    if (!state.board) return;
    const nowMs = nowServerMs();
    const heatMs = (state.board.hostel.heat_minutes || 10) * 60000;
    const stayHotMs = (state.board.hostel.stay_hot_minutes || 20) * 60000;

    state.board.geysers.forEach((g) => {
      const refs = state.geyserCards[g.id];
      if (!refs) return;
      if (g.status === "HEATING" && g.ready_at) {
        const rem = Math.max(0, Date.parse(g.ready_at) - nowMs);
        const pct = 1 - Math.min(1, rem / heatMs);
        refs.ringFg.style.strokeDashoffset = String(RING_CIRCUMFERENCE * (1 - pct));
        refs.ringTime.textContent = formatMmSs(rem);
        refs.ringCaption.textContent = "READY IN";
      } else if (g.status === "STAYING_HOT" && g.hot_until) {
        const rem = Math.max(0, Date.parse(g.hot_until) - nowMs);
        const pct = Math.min(1, rem / stayHotMs);
        refs.ringFg.style.strokeDashoffset = String(RING_CIRCUMFERENCE * (1 - pct));
        refs.ringTime.textContent = formatMmSs(rem);
        refs.ringCaption.textContent = "STAYS HOT";
      } else if (g.status === "HOT" || g.status === "IN_USE") {
        refs.ringFg.style.strokeDashoffset = "0";
        refs.ringTime.textContent = "HOT";
        refs.ringCaption.textContent = g.status === "IN_USE" ? "IN USE" : "READY";
      } else {
        refs.ringFg.style.strokeDashoffset = String(RING_CIRCUMFERENCE);
        refs.ringTime.textContent = "--:--";
        refs.ringCaption.textContent = "COLD";
      }
    });

    const active = state.board.my_bookings && state.board.my_bookings[0];
    if (active) {
      const startMs = Date.parse(active.slot_start);
      const graceMs = Date.parse(active.grace_until);
      if (active.status === "BOOKED") {
        if (nowMs < startMs) {
          els.stickyCountdown.textContent = `Starts in ${formatMmSs(startMs - nowMs)}`;
        } else {
          els.stickyCountdown.textContent = `Grace ${formatMmSs(graceMs - nowMs)}`;
        }
      } else if (active.status === "CHECKED_IN") {
        const geyser = state.board.geysers.find((x) => x.id === active.geyser_id);
        if (geyser && geyser.status === "HEATING" && geyser.ready_at) {
          els.stickyCountdown.textContent = `Ready in ${formatMmSs(Date.parse(geyser.ready_at) - nowMs)}`;
        } else {
          els.stickyCountdown.textContent = "🔥 Garam Pani ON";
        }
      }
    }
  }

  // BOTTOM SHEET ACTIONS
  function findSlotByKey(key) {
    if (!state.board) return null;
    return state.board.slots.find((s) => slotKey(s) === key) || null;
  }

  function openSlotSheet(key) {
    const slot = findSlotByKey(key);
    if (!slot) return;
    state.openSlotKey = key;
    refreshOpenSheet(state.board);
    els.slotSheet.classList.remove("hidden");
  }

  function closeSlotSheet() {
    state.openSlotKey = null;
    els.slotSheet.classList.add("hidden");
  }

  function refreshOpenSheet(board) {
    const slot = findSlotByKey(state.openSlotKey);
    if (!slot) {
      closeSlotSheet();
      return;
    }

    els.sheetGeyser.textContent = slot.geyser_name;
    els.sheetPrimeTag.classList.toggle("hidden", !slot.is_prime);
    const endDisplay = new Intl.DateTimeFormat("en-IN", {
      timeZone: "Asia/Kolkata",
      hour: "numeric",
      minute: "2-digit",
    }).format(new Date(slot.slot_end));
    els.sheetTitle.textContent = `${slot.display_ist} – ${endDisplay}`;
    els.sheetActions.innerHTML = "";

    const nowMs = nowServerMs();

    if (slot.state === "free") {
      if (slot.is_past) {
        els.sheetDesc.textContent = "This slot has already frozen over.";
        els.sheetMeta.textContent = "Pick an upcoming slot on the timeline.";
      } else {
        els.sheetDesc.textContent = "Slot is open! Book it before someone else in your wing grabs it.";
        els.sheetMeta.textContent = slot.is_prime
          ? `Uses 1 daily slot & 1 Prime Pass (${board.my_quota.prime_passes_left} left this week).`
          : `Uses 1 daily slot (${board.my_quota.slots_used_today}/${board.my_quota.slots_max_today} used).`;
        addSheetBtn("Book Slot", "btn-warm", () =>
          runAction("/book", { geyser_id: slot.geyser_id, date: slot.date, hhmm: slot.hhmm }, "Slot booked! Don't be late!", "ok")
        );
      }
      return;
    }

    if (slot.state === "mine") {
      const b = slot.booking;
      if (b.status === "BOOKED") {
        const canCheckIn = nowMs >= Date.parse(b.checkin_from);
        const minsToStart = (Date.parse(slot.slot_start) - nowMs) / 60000;
        const isFreeCancel = minsToStart >= 30;
        els.sheetDesc.textContent = b.promoted
          ? "You got promoted from the waitlist! Switch ON the geyser before grace ends."
          : "This slot is yours. Switch ON up to 10 mins early to pre-heat!";
        els.sheetMeta.textContent = isFreeCancel
          ? "Free cancellation available (30+ mins before slot)."
          : "Warning: Cancelling now (<30m before slot) gives 1 strike!";

        if (canCheckIn) {
          addSheetBtn("⚡ Switch ON Geyser", "btn-warm", () =>
            runAction("/checkin", { booking_sk: b.booking_sk }, "Geyser switched ON! Water heating...", "warm", true)
          );
        } else {
          const waitBtn = addSheetBtn(`Check-in opens at ${formatIstShort(b.checkin_from)}`, "btn-ghost", null);
          waitBtn.disabled = true;
        }
        addSheetBtn(isFreeCancel ? "Cancel Booking (Free)" : "Cancel Booking (1 Strike)", "btn-danger", () =>
          runAction("/cancel", { booking_sk: b.booking_sk }, "Booking cancelled.", "info")
        );
      } else if (b.status === "CHECKED_IN") {
        els.sheetDesc.textContent = "Your geyser session is active!";
        els.sheetMeta.textContent = "Tap 'I'm out' when done so the next resident catches a hot handoff.";
        addSheetBtn("🚿 I'm out, geyser free", "btn-warm", () =>
          runAction("/done", { booking_sk: b.booking_sk }, "Marked done! Good hostel karma!", "ok")
        );
      } else {
        els.sheetDesc.textContent = "Session completed!";
        els.sheetMeta.textContent = "Geyser stays hot for 20 minutes after you exit.";
      }
      return;
    }

    // Taken by someone else
    const b = slot.booking;
    els.sheetDesc.textContent = `Booked by ${b.user_name} (Room ${b.room}) — Status: ${b.status}.`;
    if (b.status === "BOOKED") {
      els.sheetMeta.textContent = slot.waitlist_count > 0
        ? `${slot.waitlist_count} on waitlist. Auto-promote picks fewest prime slots used this week!`
        : "No one on waitlist yet. If they cancel or no-show, you move right up!";
      if (slot.on_waitlist) {
        addSheetBtn(`Leave Waitlist (Currently #${slot.waitlist_position})`, "btn-danger", () =>
          runAction("/waitlist/leave", { geyser_id: slot.geyser_id, date: slot.date, hhmm: slot.hhmm }, "Left waitlist.", "info")
        );
      } else {
        addSheetBtn("Join Waitlist", "btn-ice", () =>
          runAction("/waitlist", { geyser_id: slot.geyser_id, date: slot.date, hhmm: slot.hhmm }, "Added to waitlist! Fingers crossed!", "ok")
        );
      }
    } else {
      els.sheetMeta.textContent = "Session already started or finished.";
    }
  }

  function addSheetBtn(label, variantClass, onClick) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `btn ${variantClass} btn-block`;
    btn.textContent = label;
    if (onClick) btn.addEventListener("click", onClick);
    els.sheetActions.appendChild(btn);
    return btn;
  }

  async function runAction(path, payload, successMsg, toastKind = "ok", celebrateIfHotHandoff = false) {
    try {
      const res = await apiFetch(path, {
        method: "POST",
        body: JSON.stringify(payload),
      });
      vibrate(25);
      if (celebrateIfHotHandoff && res.hot_handoff) {
        showToast("🔥 Hot handoff! Garam pani aa gaya — zero wait!", "warm");
        launchConfetti();
      } else {
        showToast(res.message || successMsg, toastKind);
      }
      closeSlotSheet();
      await fetchBoard();
    } catch (err) {
      triggerShake(els.slotSheet.classList.contains("hidden") ? els.mySlotSticky : els.slotSheet.querySelector(".sheet-panel"));
      vibrate([40, 40, 40]);
      showToast(err.message, "error");
    }
  }

  // STICKY BUTTON HANDLER
  async function handleStickyAction() {
    const active = state.board && state.board.my_bookings && state.board.my_bookings[0];
    if (!active) return;
    if (active.status === "BOOKED") {
      await runAction("/checkin", { booking_sk: active.booking_sk }, "Geyser switched ON! Water heating...", "warm", true);
    } else if (active.status === "CHECKED_IN") {
      await runAction("/done", { booking_sk: active.booking_sk }, "Marked done! Thanks for leaving it hot!", "ok");
    }
  }

  // DEMO CONTROLS
  async function handleDemoSeed() {
    els.btnDemoSeed.disabled = true;
    els.btnDemoSeed.textContent = "Seeding...";
    try {
      const res = await apiFetch("/demo/seed", { method: "POST", body: "{}" });
      els.demoStatusText.textContent = `Demo active (${res.demo_grace_seconds}s auto-release). Watch Rohan's 7:00 AM slot expire!`;
      showToast("🎬 8 residents & near-expiry slots seeded!", "warm");
      await fetchBoard();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      els.btnDemoSeed.disabled = false;
      els.btnDemoSeed.textContent = "Seed hostel";
    }
  }

  async function handleDemoNearExpiry() {
    els.btnDemoExpiry.disabled = true;
    try {
      // Ensure demo=true is on hostel first if not seeded yet
      if (state.board && !state.board.hostel.demo) {
        await apiFetch("/demo/seed", { method: "POST", body: "{}" });
      }
      const res = await apiFetch("/book", {
        method: "POST",
        body: JSON.stringify({ near_expiry: true }),
      });
      showToast(`⏱️ Near-expiry booking created (${res.booking.display_ist})! Auto-releases in ~45s if untouched.`, "warm");
      await fetchBoard();
    } catch (err) {
      showToast(err.message, "error");
    } finally {
      els.btnDemoExpiry.disabled = false;
    }
  }

  // SNOWFALL & CONFETTI CANVASES
  function initSnowfall() {
    if (REDUCED_MOTION) return;
    const canvas = els.snowCanvas;
    const ctx = canvas.getContext("2d");
    let w = (canvas.width = window.innerWidth);
    let h = (canvas.height = window.innerHeight);
    const flakes = Array.from({ length: 48 }, () => ({
      x: Math.random() * w,
      y: Math.random() * h,
      r: 1 + Math.random() * 2.4,
      vy: 0.35 + Math.random() * 0.75,
      vx: (Math.random() - 0.5) * 0.35,
      alpha: 0.2 + Math.random() * 0.45,
    }));

    window.addEventListener("resize", () => {
      w = canvas.width = window.innerWidth;
      h = canvas.height = window.innerHeight;
    });

    function frame() {
      ctx.clearRect(0, 0, w, h);
      for (const f of flakes) {
        f.y += f.vy;
        f.x += f.vx;
        if (f.y > h) {
          f.y = -4;
          f.x = Math.random() * w;
        }
        if (f.x > w) f.x = 0;
        if (f.x < 0) f.x = w;
        ctx.beginPath();
        ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(215, 238, 255, ${f.alpha})`;
        ctx.fill();
      }
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  }

  function launchConfetti() {
    if (REDUCED_MOTION) return;
    const canvas = els.confettiCanvas;
    const ctx = canvas.getContext("2d");
    const w = (canvas.width = window.innerWidth);
    const h = (canvas.height = window.innerHeight);
    const colors = ["#ff9e44", "#ffd166", "#7fd4ff", "#ffffff", "#ff6a1a"];
    const pieces = Array.from({ length: 85 }, () => ({
      x: w * 0.5 + (Math.random() - 0.5) * 160,
      y: h * 0.35,
      vx: (Math.random() - 0.5) * 11,
      vy: -6 - Math.random() * 7,
      size: 5 + Math.random() * 6,
      rot: Math.random() * Math.PI * 2,
      vrot: (Math.random() - 0.5) * 0.25,
      color: colors[Math.floor(Math.random() * colors.length)],
      life: 0,
    }));

    function frame() {
      ctx.clearRect(0, 0, w, h);
      let alive = false;
      for (const p of pieces) {
        p.life += 1;
        if (p.life > 120) continue;
        alive = true;
        p.vy += 0.24;
        p.x += p.vx;
        p.y += p.vy;
        p.rot += p.vrot;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.globalAlpha = Math.max(0, 1 - p.life / 120);
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.size / 2, -p.size / 2, p.size, p.size * 0.6);
        ctx.restore();
      }
      if (alive) {
        requestAnimationFrame(frame);
      } else {
        ctx.clearRect(0, 0, w, h);
      }
    }
    requestAnimationFrame(frame);
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  // EVENT BINDINGS
  els.tabJoin.addEventListener("click", () => switchAuthTab("join"));
  els.tabCreate.addEventListener("click", () => switchAuthTab("create"));
  els.formJoin.addEventListener("submit", handleJoinSubmit);
  els.formCreate.addEventListener("submit", handleCreateSubmit);
  els.btnLogout.addEventListener("click", leaveBoard);
  els.btnRetryNetwork.addEventListener("click", fetchBoard);

  els.hostelCodeBtn.addEventListener("click", async () => {
    const code = els.hostelCode.textContent;
    if (!code || code === "------") return;
    try {
      await navigator.clipboard.writeText(code);
      showToast(`Join code ${code} copied!`, "ok");
    } catch {
      showToast(`Share code: ${code}`, "info");
    }
  });

  els.dateTabToday.addEventListener("click", () => {
    if (!state.board) return;
    state.selectedDate = state.board.today_ist;
    fetchBoard();
  });
  els.dateTabTomorrow.addEventListener("click", () => {
    if (!state.board) return;
    state.selectedDate = state.board.tomorrow_ist;
    fetchBoard();
  });
  els.periodTabMorning.addEventListener("click", () => {
    state.selectedPeriod = "morning";
    if (state.board) {
      renderDatePeriodTabs(state.board);
      renderSlots(state.board);
    }
  });
  els.periodTabEvening.addEventListener("click", () => {
    state.selectedPeriod = "evening";
    if (state.board) {
      renderDatePeriodTabs(state.board);
      renderSlots(state.board);
    }
  });

  els.lbTabGaram.addEventListener("click", () => {
    state.selectedLb = "garam_gang";
    if (state.board) renderLeaderboards(state.board);
  });
  els.lbTabThanda.addEventListener("click", () => {
    state.selectedLb = "thanda_club";
    if (state.board) renderLeaderboards(state.board);
  });

  els.btnStickyAction.addEventListener("click", handleStickyAction);
  els.btnStickyDetails.addEventListener("click", () => {
    const active = state.board && state.board.my_bookings && state.board.my_bookings[0];
    if (!active) return;
    if (active.date !== state.selectedDate) {
      state.selectedDate = active.date;
      fetchBoard();
    }
    const key = `${active.date}|${active.geyser_id}|${active.hhmm}`;
    openSlotSheet(key);
  });

  els.sheetBackdrop.addEventListener("click", closeSlotSheet);
  els.sheetClose.addEventListener("click", closeSlotSheet);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !els.slotSheet.classList.contains("hidden")) {
      closeSlotSheet();
    }
  });

  els.btnDemoSeed.addEventListener("click", handleDemoSeed);
  els.btnDemoExpiry.addEventListener("click", handleDemoNearExpiry);

  document.addEventListener("visibilitychange", () => {
    if (!state.session) return;
    if (document.visibilityState === "visible") {
      fetchBoard();
      startPolling();
    } else {
      stopPolling();
    }
  });

  if (USE_LOCAL_ENGINE) {
    window.addEventListener("garam:local-sync", (e) => {
      if (state.session && (!e.detail || !e.detail.hostel_id || e.detail.hostel_id === state.session.hostel_id)) {
        fetchBoard();
      }
    });
  }

  // INIT
  initSnowfall();
  setInterval(updateLiveCountdowns, 1000);
  if (state.session && state.session.token) {
    enterBoard();
  }
})();
