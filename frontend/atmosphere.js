(function () {
  "use strict";

  const THEME_KEY = "garam_pani_theme";
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // Enable 300ms theme transitions only after first paint
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      document.documentElement.classList.add("theme-ready");
    });
  });

  // 1. DARK / LIGHT THEME TOGGLE
  const themeButtons = [
    document.getElementById("theme-toggle-nav"),
    document.getElementById("theme-toggle-mobile"),
  ].filter(Boolean);

  function getTheme() {
    return document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
  }

  function applyTheme(theme, persist = true) {
    const next = theme === "light" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    themeButtons.forEach((btn) => {
      btn.setAttribute("aria-pressed", String(next === "light"));
      btn.setAttribute("aria-label", next === "light" ? "Switch to dark mode" : "Switch to light mode");
    });
    if (persist) {
      try {
        localStorage.setItem(THEME_KEY, next);
      } catch {
        // Ignore storage restrictions
      }
    }
  }

  applyTheme(getTheme(), false);

  themeButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      applyTheme(getTheme() === "dark" ? "light" : "dark", true);
    });
  });

  // 2. REUSABLE ANIMATED SEGMENTED CONTROLS
  function positionSegThumb(container) {
    const thumb = container.querySelector(".seg-thumb");
    const active =
      container.querySelector('.seg-option[aria-selected="true"]') ||
      container.querySelector(".seg-option.active") ||
      container.querySelector(".seg-option");
    if (!thumb || !active) return;
    const cRect = container.getBoundingClientRect();
    const aRect = active.getBoundingClientRect();
    if (aRect.width === 0) return;
    const offsetX = aRect.left - cRect.left - 4;
    thumb.style.width = `${aRect.width}px`;
    thumb.style.transform = `translate3d(${Math.max(0, offsetX)}px, 0, 0)`;
  }

  function initSegmentedControls() {
    const controls = document.querySelectorAll(".seg-control");
    const resizeObs = "ResizeObserver" in window
      ? new ResizeObserver((entries) => {
          entries.forEach((e) => positionSegThumb(e.target));
        })
      : null;

    controls.forEach((ctrl) => {
      if (!ctrl.querySelector(".seg-thumb")) {
        const thumb = document.createElement("span");
        thumb.className = "seg-thumb";
        thumb.setAttribute("aria-hidden", "true");
        ctrl.prepend(thumb);
      }

      const options = Array.from(ctrl.querySelectorAll(".seg-option"));

      // Sync when app.js mutates .active or aria-selected
      const mutObs = new MutationObserver(() => {
        positionSegThumb(ctrl);
      });
      options.forEach((opt) => {
        mutObs.observe(opt, { attributes: true, attributeFilter: ["class", "aria-selected"] });
      });

      if (resizeObs) resizeObs.observe(ctrl);

      ctrl.addEventListener("keydown", (e) => {
        const idx = options.indexOf(document.activeElement);
        if (idx === -1) return;
        let nextIdx = idx;
        if (e.key === "ArrowRight") nextIdx = (idx + 1) % options.length;
        else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + options.length) % options.length;
        else if (e.key === "Home") nextIdx = 0;
        else if (e.key === "End") nextIdx = options.length - 1;
        else return;

        e.preventDefault();
        const target = options[nextIdx];
        target.focus();
        target.click();
      });

      requestAnimationFrame(() => positionSegThumb(ctrl));
    });

    window.addEventListener("resize", () => {
      controls.forEach(positionSegThumb);
    });
  }

  // 3. BUTTON CLICK RIPPLE MICRO-INTERACTION
  function initButtonRipples() {
    if (reducedMotion) return;
    document.addEventListener("pointerdown", (e) => {
      const btn = e.target.closest(".btn, .slot-btn, .seg-option");
      if (!btn || btn.disabled) return;
      const rect = btn.getBoundingClientRect();
      const size = Math.max(rect.width, rect.height) * 1.4;
      const ripple = document.createElement("span");
      ripple.className = "btn-ripple";
      ripple.style.width = `${size}px`;
      ripple.style.height = `${size}px`;
      ripple.style.left = `${e.clientX - rect.left - size / 2}px`;
      ripple.style.top = `${e.clientY - rect.top - size / 2}px`;
      btn.appendChild(ripple);
      ripple.addEventListener("animationend", () => ripple.remove(), { once: true });
    });
  }

  // 4. FIRE + SNOW ATMOSPHERE CANVAS
  function initAtmosphereCanvas() {
    const canvas = document.getElementById("atmosphere-canvas");
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const heroEl = document.getElementById("hero");
    const appEl = document.getElementById("app");
    const boardView = document.getElementById("board-view");
    const geysersGrid = document.getElementById("geysers-grid");

    let w = 0;
    let h = 0;
    let dpr = 1;
    let isMobile = false;
    let boardActive = Boolean(boardView && !boardView.classList.contains("hidden"));
    let temp = 0.45;
    let targetTemp = 0.45;
    let hasLiveGeysers = false;

    const pointer = { x: -9999, y: -9999, vx: 0, active: false };
    let lastPointerX = 0;

    function updatePointer(x, y) {
      pointer.vx = Math.max(-40, Math.min(40, x - lastPointerX));
      lastPointerX = x;
      pointer.x = x;
      pointer.y = y;
      pointer.active = true;
    }

    window.addEventListener("mousemove", (e) => updatePointer(e.clientX, e.clientY), { passive: true });
    window.addEventListener(
      "touchmove",
      (e) => {
        if (e.touches && e.touches[0]) {
          updatePointer(e.touches[0].clientX, e.touches[0].clientY);
        }
      },
      { passive: true }
    );
    window.addEventListener("mouseleave", () => {
      pointer.active = false;
    });

    function readBoardTemperature() {
      if (!boardActive || !geysersGrid) {
        hasLiveGeysers = false;
        return;
      }
      const cards = geysersGrid.querySelectorAll(".geyser-card[data-status]");
      if (!cards.length) {
        hasLiveGeysers = false;
        return;
      }
      hasLiveGeysers = true;
      let anyHot = false;
      let anyHeating = false;
      cards.forEach((c) => {
        const st = c.dataset.status;
        if (st === "HOT" || st === "STAYING_HOT") anyHot = true;
        else if (st === "HEATING") anyHeating = true;
      });
      if (anyHot) targetTemp = 1.0;
      else if (anyHeating) targetTemp = 0.6;
      else targetTemp = 0.15;
    }

    window.addEventListener("garam:board-state", (e) => {
      boardActive = Boolean(e.detail && e.detail.active);
      readBoardTemperature();
    });

    if (geysersGrid && "MutationObserver" in window) {
      const gridObs = new MutationObserver(readBoardTemperature);
      gridObs.observe(geysersGrid, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["data-status"],
      });
    }

    // Particle pools
    let flames = [];
    let embers = [];
    let flakes = [];

    function spawnFlame(randomY = false) {
      const x = Math.random() * w;
      return {
        x,
        y: randomY ? h - Math.random() * 90 : h + 6,
        vx: (Math.random() - 0.5) * 22,
        vy: 38 + Math.random() * 68,
        size: (isMobile ? 16 : 22) + Math.random() * 28,
        life: randomY ? Math.random() * 0.8 : 0,
        maxLife: 0.65 + Math.random() * 0.85,
      };
    }

    function spawnEmber(randomY = false) {
      return {
        x: Math.random() * w,
        y: randomY ? h - Math.random() * 220 : h - Math.random() * 24,
        vx: (Math.random() - 0.5) * 24,
        vy: 24 + Math.random() * 44,
        r: 1.1 + Math.random() * 2.1,
        life: randomY ? Math.random() : 0,
        maxLife: 1.6 + Math.random() * 2.2,
      };
    }

    function spawnFlake(randomY = false) {
      const layer = Math.floor(Math.random() * 3); // 0 far, 1 mid, 2 near
      return {
        x: Math.random() * w,
        y: randomY ? Math.random() * h : -10 - Math.random() * 40,
        layer,
        r: (layer === 0 ? 1.1 : layer === 1 ? 2.0 : 3.0) + Math.random() * 0.9,
        vy: (layer === 0 ? 22 : layer === 1 ? 40 : 64) + Math.random() * 14,
        swayAmp: (layer + 1) * 8,
        swayFreq: 0.8 + Math.random() * 0.9,
        phase: Math.random() * Math.PI * 2,
        vxPush: 0,
        melt: 1,
      };
    }

    function rebuildPools() {
      isMobile = w < 768;
      const flameCount = isMobile ? 34 : 74;
      const emberCount = isMobile ? 16 : 32;
      const flakeCount = isMobile ? 44 : 96;
      flames = Array.from({ length: flameCount }, () => spawnFlame(true));
      embers = Array.from({ length: emberCount }, () => spawnEmber(true));
      flakes = Array.from({ length: flakeCount }, () => spawnFlake(true));
    }

    function resize() {
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      w = window.innerWidth;
      h = window.innerHeight;
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      rebuildPools();
    }

    function clamp01(v) {
      return Math.max(0, Math.min(1, v));
    }

    function computeRegionWeights() {
      let heroVis = 0;
      if (heroEl) {
        const r = heroEl.getBoundingClientRect();
        // Fade fire out smoothly as user scrolls past the hero
        heroVis = clamp01(r.bottom / Math.max(240, r.height * 0.85));
      }
      let appVis = 0;
      if (appEl) {
        const r = appEl.getBoundingClientRect();
        const overlap = Math.max(0, Math.min(r.bottom, h) - Math.max(r.top, 0));
        appVis = clamp01(overlap / Math.min(h * 0.55, Math.max(200, r.height)));
      }
      const fireWeight = heroVis;
      const snowWeight = Math.max(0.18, heroVis, appVis);
      const appGlowWeight = appVis;
      return { fireWeight, snowWeight, appGlowWeight };
    }

    function flameWave(x, tSec) {
      return 0.78 + 0.22 * Math.sin(x * 0.008 + tSec * 1.15) * Math.cos(x * 0.015 - tSec * 0.75);
    }

    let elapsed = 0;
    let lastTs = performance.now();
    let rafId = null;

    function stepAndDraw(dt) {
      elapsed += dt;

      if (!hasLiveGeysers) {
        targetTemp = 0.5 + 0.3 * Math.sin(elapsed * 0.35);
      }
      // Smoothly ease global temperature over ~2s
      temp += (targetTemp - temp) * Math.min(1, dt * 1.4);

      const isLight = getTheme() === "light";
      const { fireWeight, snowWeight, appGlowWeight } = computeRegionWeights();
      const fireStrength = Math.max(fireWeight, appGlowWeight * 0.65);

      ctx.clearRect(0, 0, w, h);

      // Subtle warm floor glow in hero & #app
      if (fireStrength > 0.02) {
        const floorAlpha = (0.08 + 0.22 * temp) * fireStrength;
        const floorH = 140 + 110 * temp;
        const floorGrad = ctx.createLinearGradient(0, h, 0, h - floorH);
        floorGrad.addColorStop(0, isLight ? `rgba(255, 102, 20, ${floorAlpha * 0.85})` : `rgba(255, 92, 24, ${floorAlpha})`);
        floorGrad.addColorStop(0.5, isLight ? `rgba(255, 145, 55, ${floorAlpha * 0.35})` : `rgba(255, 130, 40, ${floorAlpha * 0.45})`);
        floorGrad.addColorStop(1, "rgba(0, 0, 0, 0)");
        ctx.fillStyle = floorGrad;
        ctx.fillRect(0, h - floorH, w, floorH);
      }

      // Draw rising fire particles (fade out as user scrolls past hero)
      const activeFireAlpha = fireWeight * (0.2 + 0.8 * temp);
      const flameZoneH = (55 + 145 * temp) * fireWeight;

      if (activeFireAlpha > 0.01) {
        ctx.save();
        ctx.globalCompositeOperation = isLight ? "source-over" : "lighter";

        for (let i = 0; i < flames.length; i += 1) {
          const p = flames[i];
          const wave = flameWave(p.x, elapsed);
          p.life += dt;
          p.x += (p.vx + Math.sin(elapsed * 2 + i) * 14) * dt;
          p.y -= p.vy * (0.45 + 0.9 * temp) * wave * dt;

          const progress = p.life / p.maxLife;
          if (progress >= 1 || p.y < h - flameZoneH * 1.45) {
            flames[i] = spawnFlame(false);
            continue;
          }

          const radius = p.size * (1 - progress * 0.55) * (0.65 + 0.65 * temp);
          const alpha = (1 - progress) * 0.42 * activeFireAlpha;
          if (alpha <= 0.005 || radius <= 1) continue;

          const grad = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, radius);
          if (isLight) {
            grad.addColorStop(0, `rgba(255, 224, 102, ${alpha * 1.1})`);
            grad.addColorStop(0.45, `rgba(255, 109, 20, ${alpha * 0.95})`);
            grad.addColorStop(1, "rgba(220, 38, 18, 0)");
          } else {
            grad.addColorStop(0, `rgba(255, 246, 185, ${alpha})`);
            grad.addColorStop(0.42, `rgba(255, 122, 26, ${alpha * 0.85})`);
            grad.addColorStop(0.78, `rgba(235, 52, 20, ${alpha * 0.45})`);
            grad.addColorStop(1, "rgba(200, 20, 10, 0)");
          }
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }

      // Drifting embers (still visible faintly when temp is low)
      const emberVis = Math.max(fireWeight, appGlowWeight * 0.55);
      if (emberVis > 0.02) {
        for (let i = 0; i < embers.length; i += 1) {
          const e = embers[i];
          e.life += dt;
          e.x += (e.vx + Math.sin(elapsed * 2.3 + i) * 18) * dt;
          e.y -= e.vy * (0.55 + 0.7 * temp) * dt;
          const p = e.life / e.maxLife;
          if (p >= 1 || e.y < -10) {
            embers[i] = spawnEmber(false);
            continue;
          }
          const alpha = Math.sin(p * Math.PI) * 0.75 * emberVis;
          ctx.fillStyle = isLight
            ? `rgba(234, 88, 12, ${alpha})`
            : `rgba(255, 186, 92, ${alpha})`;
          ctx.beginPath();
          ctx.arc(e.x, e.y, e.r, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      // Snow (3 depth layers, wind, pointer push, melts near flames)
      const wind = Math.sin(elapsed * 0.35) * 18;
      const activeFlakeLimit = Math.floor(flakes.length * (1 - 0.62 * temp));
      const meltStartY = h - flameZoneH * 1.15;

      for (let i = 0; i < activeFlakeLimit; i += 1) {
        const f = flakes[i];
        const sway = Math.sin(elapsed * f.swayFreq + f.phase) * f.swayAmp;

        // Pointer repulsion
        if (pointer.active) {
          const dx = f.x - pointer.x;
          const dy = f.y - pointer.y;
          const distSq = dx * dx + dy * dy;
          if (distSq < 11000 && distSq > 1) {
            const dist = Math.sqrt(distSq);
            const force = (1 - dist / 105) * 140;
            f.vxPush += ((dx / dist) * force + pointer.vx * 1.8) * dt;
          }
        }
        f.vxPush *= Math.pow(0.08, dt);

        f.x += (wind * (0.4 + f.layer * 0.3) + sway + f.vxPush) * dt;
        f.y += f.vy * dt;

        if (f.x > w + 12) f.x = -12;
        if (f.x < -12) f.x = w + 12;

        // Melt near flames
        if (fireWeight > 0.05 && f.y > meltStartY) {
          f.melt = clamp01(1 - (f.y - meltStartY) / Math.max(40, flameZoneH * 0.95));
        } else {
          f.melt = 1;
        }

        if (f.y > h + 8 || f.melt <= 0.04) {
          flakes[i] = spawnFlake(false);
          continue;
        }

        const layerAlpha = f.layer === 0 ? 0.28 : f.layer === 1 ? 0.48 : 0.72;
        const alpha = layerAlpha * snowWeight * f.melt;
        const radius = Math.max(0.4, f.r * (0.35 + 0.65 * f.melt));
        ctx.fillStyle = isLight
          ? `rgba(100, 128, 160, ${alpha * 0.72})`
          : `rgba(220, 238, 255, ${alpha})`;
        ctx.beginPath();
        ctx.arc(f.x, f.y, radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    function loop(now) {
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
      lastTs = now;
      stepAndDraw(dt);
      rafId = requestAnimationFrame(loop);
    }

    resize();
    window.addEventListener("resize", resize);

    if (reducedMotion) {
      stepAndDraw(0.016);
      return;
    }

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") {
        if (rafId) cancelAnimationFrame(rafId);
        rafId = null;
      } else {
        lastTs = performance.now();
        if (!rafId) rafId = requestAnimationFrame(loop);
      }
    });

    rafId = requestAnimationFrame(loop);
  }

  initSegmentedControls();
  initButtonRipples();
  initAtmosphereCanvas();
})();
