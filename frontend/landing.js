(function () {
  "use strict";

  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const finePointer = window.matchMedia("(hover: hover) and (pointer: fine)").matches;

  const nav = document.getElementById("site-nav");
  const navToggle = document.getElementById("nav-toggle");
  const mobileMenu = document.getElementById("mobile-nav-menu");
  const heroCanvas = document.getElementById("hero-fluid-canvas");
  const heroWidgetWrap = document.querySelector(".hero-widget-wrap");

  // 1. STICKY NAV SCROLL STATE & MOBILE MENU
  function updateNavScroll() {
    if (!nav) return;
    nav.classList.toggle("scrolled", window.scrollY > 24);
  }

  window.addEventListener("scroll", updateNavScroll, { passive: true });
  updateNavScroll();

  if (navToggle && mobileMenu) {
    navToggle.addEventListener("click", () => {
      const open = mobileMenu.classList.toggle("hidden") === false;
      navToggle.setAttribute("aria-expanded", String(open));
    });
  }

  document.querySelectorAll('a[href^="#"]').forEach((link) => {
    link.addEventListener("click", (e) => {
      const id = link.getAttribute("href");
      if (!id || id === "#") return;
      const target = document.querySelector(id);
      if (!target) return;
      e.preventDefault();
      if (mobileMenu && !mobileMenu.classList.contains("hidden")) {
        mobileMenu.classList.add("hidden");
        navToggle?.setAttribute("aria-expanded", "false");
      }
      const navOffset = 68;
      const top = target.getBoundingClientRect().top + window.scrollY - (id === "#hero" ? 0 : navOffset);
      window.scrollTo({
        top: Math.max(0, top),
        behavior: reducedMotion ? "auto" : "smooth",
      });
    });
  });

  // Auto-scroll to #app when user joins/creates or loads with an active session
  window.addEventListener("garam:board-state", (e) => {
    if (e.detail && e.detail.active) {
      const appEl = document.getElementById("app");
      if (appEl) {
        requestAnimationFrame(() => {
          const top = appEl.getBoundingClientRect().top + window.scrollY - 64;
          window.scrollTo({
            top: Math.max(0, top),
            behavior: reducedMotion ? "auto" : "smooth",
          });
        });
      }
    }
  });

  if (window.location.hash === "#app") {
    const appEl = document.getElementById("app");
    if (appEl) {
      setTimeout(() => {
        const top = appEl.getBoundingClientRect().top + window.scrollY - 64;
        window.scrollTo({ top: Math.max(0, top), behavior: "auto" });
      }, 80);
    }
  }

  // 2. HERO FLUID BLOBS CANVAS + SCROLL PARALLAX
  function initHeroFluid() {
    if (!heroCanvas) return;
    const ctx = heroCanvas.getContext("2d");
    if (!ctx) return;

    let width = 0;
    let height = 0;
    let scrollOffset = 0;

    const blobs = [
      { x: 0.72, y: 0.34, r: 280, vx: 0.00018, vy: 0.00012, color: "rgba(255, 122, 26, 0.32)" },
      { x: 0.85, y: 0.58, r: 240, vx: -0.00015, vy: 0.00016, color: "rgba(255, 77, 46, 0.24)" },
      { x: 0.58, y: 0.72, r: 260, vx: 0.00014, vy: -0.00014, color: "rgba(255, 179, 71, 0.18)" },
      { x: 0.22, y: 0.3, r: 250, vx: 0.00011, vy: 0.00013, color: "rgba(108, 200, 255, 0.16)" },
      { x: 0.38, y: 0.78, r: 210, vx: -0.00012, vy: -0.0001, color: "rgba(108, 200, 255, 0.12)" },
    ];

    function resize() {
      const rect = heroCanvas.parentElement.getBoundingClientRect();
      width = heroCanvas.width = Math.max(320, Math.floor(rect.width));
      height = heroCanvas.height = Math.max(480, Math.floor(rect.height));
    }

    function drawFrame(tick) {
      ctx.clearRect(0, 0, width, height);

      const parallaxY = reducedMotion ? 0 : Math.min(90, scrollOffset * 0.25);

      for (let i = 0; i < blobs.length; i += 1) {
        const b = blobs[i];
        const px = (b.x + (reducedMotion ? 0 : Math.sin(tick * 0.0006 + i * 1.7) * 0.06)) * width;
        const py = (b.y + (reducedMotion ? 0 : Math.cos(tick * 0.0005 + i * 2.1) * 0.06)) * height + parallaxY;
        const radius = Math.min(width, height) * (b.r / 620);

        const grad = ctx.createRadialGradient(px, py, radius * 0.08, px, py, radius);
        grad.addColorStop(0, b.color);
        grad.addColorStop(1, "rgba(0, 0, 0, 0)");
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(px, py, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    resize();
    window.addEventListener("resize", resize);

    if (reducedMotion) {
      drawFrame(0);
      return;
    }

    window.addEventListener(
      "scroll",
      () => {
        scrollOffset = window.scrollY;
        if (heroWidgetWrap) {
          const shift = Math.min(36, scrollOffset * 0.08);
          heroWidgetWrap.style.transform = `translateY(${shift}px)`;
        }
      },
      { passive: true }
    );

    function loop(ts) {
      drawFrame(ts);
      requestAnimationFrame(loop);
    }
    requestAnimationFrame(loop);
  }

  // 3. HERO MINI GEYSER WIDGET LOOP (COLD -> HEATING -> HOT)
  function initHeroMiniWidget() {
    const card = document.getElementById("hero-mini-widget");
    const badge = document.getElementById("hero-widget-badge");
    const fill = document.getElementById("hero-widget-fill");
    const caption = document.getElementById("hero-widget-caption");
    const timer = document.getElementById("hero-widget-timer");
    const bar = document.getElementById("hero-widget-bar");
    const note = document.getElementById("hero-widget-note");
    if (!card || !badge || !fill || !caption || !timer || !bar || !note) return;

    const states = [
      {
        mode: "HEATING",
        badge: "HEATING",
        fillHeight: "64%",
        caption: "READY IN",
        seconds: 402,
        barWidth: "62%",
        note: "Aarav (Rm 204) switched ON • Next: Priya 7:15 AM",
      },
      {
        mode: "HOT",
        badge: "HOT & READY",
        fillHeight: "95%",
        caption: "GARAM PANI",
        seconds: 0,
        barWidth: "100%",
        note: "Garam pani aa gaya! Hot handoff active for 20m",
      },
      {
        mode: "COLD",
        badge: "COLD",
        fillHeight: "24%",
        caption: "NEXT SLOT",
        seconds: 540,
        barWidth: "18%",
        note: "Tank idle • Switch ON 10 mins before your slot",
      },
    ];

    let idx = 0;
    let remaining = states[0].seconds;
    let stepTick = 0;

    function applyState(s, secs) {
      card.dataset.demoState = s.mode;
      badge.textContent = s.badge;
      fill.style.height = s.fillHeight;
      caption.textContent = s.caption;
      bar.style.width = s.barWidth;
      note.textContent = s.note;
      if (s.mode === "HOT") {
        timer.textContent = "READY";
      } else {
        const m = String(Math.floor(secs / 60)).padStart(2, "0");
        const sec = String(secs % 60).padStart(2, "0");
        timer.textContent = `${m}:${sec}`;
      }
    }

    applyState(states[0], remaining);
    if (reducedMotion) return;

    setInterval(() => {
      stepTick += 1;
      if (remaining > 0) remaining -= 1;
      if (stepTick >= 6) {
        stepTick = 0;
        idx = (idx + 1) % states.length;
        remaining = states[idx].seconds;
      }
      applyState(states[idx], remaining);
    }, 1000);
  }

  // 4. INTERSECTION OBSERVER SCROLL REVEALS & COUNT-UP STATS
  function initRevealsAndCounters() {
    const revealEls = document.querySelectorAll(".reveal-up, .reveal-left, .reveal-right");
    const countEls = document.querySelectorAll(".count-up");

    if (reducedMotion || !("IntersectionObserver" in window)) {
      revealEls.forEach((el) => el.classList.add("is-visible"));
      countEls.forEach((el) => {
        el.textContent = el.dataset.target || "0";
      });
      return;
    }

    const revealObserver = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add("is-visible");
            revealObserver.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.14 }
    );

    revealEls.forEach((el) => revealObserver.observe(el));

    const statsObserver = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          const el = entry.target;
          const target = Number(el.dataset.target || "0");
          const start = performance.now();
          const duration = 700;
          function tick(now) {
            const p = Math.min(1, (now - start) / duration);
            const eased = 1 - Math.pow(1 - p, 3);
            el.textContent = String(Math.round(target * eased));
            if (p < 1) requestAnimationFrame(tick);
          }
          requestAnimationFrame(tick);
          statsObserver.unobserve(el);
        });
      },
      { threshold: 0.4 }
    );

    countEls.forEach((el) => statsObserver.observe(el));
  }

  // 5. DESKTOP CURSOR-FOLLOW GLOW ON WHITE CARDS
  function initGlowCards() {
    if (!finePointer || reducedMotion) return;
    document.querySelectorAll(".glow-card").forEach((card) => {
      card.addEventListener("mousemove", (e) => {
        const rect = card.getBoundingClientRect();
        card.style.setProperty("--mx", `${e.clientX - rect.left}px`);
        card.style.setProperty("--my", `${e.clientY - rect.top}px`);
      });
    });
  }

  initHeroFluid();
  initHeroMiniWidget();
  initRevealsAndCounters();
  initGlowCards();
})();
