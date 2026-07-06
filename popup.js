// Visual theme system. Stored separately from the light/dark theme toggle.
let modalVisualAnimationsPaused = false;

(function applyVisualThemeEarly() {
    chrome.storage.local.get('visual_theme', (data) => {
        const vt = data.visual_theme || 'default';
        if (vt === 'default') document.documentElement.removeAttribute('data-visual-theme');
        else document.documentElement.setAttribute('data-visual-theme', vt);
        syncSakuraPetals();
        syncGloomySky();
        syncMoonlightFantasy();
    });
})();

function setVisualTheme(themeName) {
    const nextTheme = themeName || 'default';
    if (nextTheme === 'default') document.documentElement.removeAttribute('data-visual-theme');
    else document.documentElement.setAttribute('data-visual-theme', nextTheme);
    chrome.storage.local.set({ visual_theme: nextTheme });
    syncVtSwatchRing(nextTheme);
    syncSakuraPetals();
    syncGloomySky();
    syncMoonlightFantasy();
}

function syncVtSwatchRing(current) {
    const activeTheme = current || 'default';
    document.querySelectorAll('.vt-swatch').forEach((el) => {
        el.classList.toggle('active', el.dataset.vt === activeTheme);
    });
}

let sakuraCanvas = null;
let sakuraCtx = null;
let sakuraRaf = null;
let sakuraResizeObserver = null;
let sakuraPetals = [];
let sakuraLastTime = 0;
let sakuraBranch = null;

function isSakuraThemeActive() {
    return document.documentElement.getAttribute('data-theme') === 'dark'
        && document.documentElement.getAttribute('data-visual-theme') === 'sakura';
}

function randomRange(min, max) {
    return min + Math.random() * (max - min);
}

function resetSakuraPetal(petal, width, height, startAbove = true) {
    const depth = randomRange(0.55, 1.35);
    petal.depth = depth;
    petal.x = randomRange(-width * 0.12, width * 1.12);
    petal.y = startAbove ? randomRange(-height * 0.28, -18) : randomRange(-20, height);
    petal.baseX = petal.x;
    petal.size = randomRange(5.5, 11.5) * depth;
    petal.fallSpeed = randomRange(16, 42) * depth;
    petal.driftSpeed = randomRange(-11, 15) * depth;
    petal.sway = randomRange(10, 34) * depth;
    petal.secondarySway = randomRange(4, 18) * depth;
    petal.swaySpeed = randomRange(0.45, 1.15);
    petal.spin = randomRange(-1.8, 2.2);
    petal.rotation = randomRange(0, Math.PI * 2);
    petal.phase = randomRange(0, Math.PI * 2);
    petal.phase2 = randomRange(0, Math.PI * 2);
    petal.flip = randomRange(0.42, 1);
    petal.opacity = randomRange(0.34, 0.78);
    petal.gustSensitivity = randomRange(0.55, 1.45);
    petal.flutter = randomRange(0.08, 0.24);
    petal.color = Math.random() > 0.28 ? '#f9a8d4' : (Math.random() > 0.5 ? '#fbcfe8' : '#f472b6');
}

function resizeSakuraCanvas() {
    if (!sakuraCanvas) return;
    const rect = sakuraCanvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    sakuraCanvas.width = Math.max(1, Math.round(rect.width * dpr));
    sakuraCanvas.height = Math.max(1, Math.round(rect.height * dpr));
    sakuraCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function drawSakuraPetal(ctx, petal) {
    ctx.save();
    ctx.translate(petal.renderX ?? petal.x, petal.renderY ?? petal.y);
    ctx.rotate(petal.rotation);
    ctx.scale(1, petal.flip);
    ctx.globalAlpha = petal.opacity;
    ctx.fillStyle = petal.color;
    ctx.shadowColor = 'rgba(244, 114, 182, 0.28)';
    ctx.shadowBlur = 5 * petal.depth;

    const s = petal.size;
    ctx.beginPath();
    ctx.moveTo(0, -s * 0.72);
    ctx.bezierCurveTo(s * 0.72, -s * 0.45, s * 0.58, s * 0.48, 0, s * 0.78);
    ctx.bezierCurveTo(-s * 0.72, s * 0.42, -s * 0.58, -s * 0.5, 0, -s * 0.72);
    ctx.fill();

    ctx.globalAlpha = petal.opacity * 0.45;
    ctx.strokeStyle = '#fff1f7';
    ctx.lineWidth = 0.7;
    ctx.beginPath();
    ctx.moveTo(0, -s * 0.42);
    ctx.quadraticCurveTo(s * 0.1, 0, 0, s * 0.48);
    ctx.stroke();
    ctx.restore();
}

function animateSakuraPetals(timestamp) {
    if (!sakuraCanvas || !sakuraCtx) return;
    const rect = sakuraCanvas.getBoundingClientRect();
    const width = rect.width;
    const height = rect.height;
    const dt = Math.min(0.04, ((timestamp - sakuraLastTime) || 16) / 1000);
    sakuraLastTime = timestamp;

    sakuraCtx.clearRect(0, 0, width, height);
    const softWind = Math.sin(timestamp / 2100) * 7 + Math.sin(timestamp / 5700) * 12;
    const gustDirection = Math.sin(timestamp / 11800) >= 0 ? 1 : -1;
    const gustPulse = Math.pow(Math.max(0, Math.sin(timestamp / 4300 + 1.1)), 4) * 30 * gustDirection;
    const gust = softWind + gustPulse;

    for (const petal of sakuraPetals) {
        petal.phase += petal.swaySpeed * dt;
        petal.phase2 += petal.swaySpeed * 0.43 * dt;
        petal.rotation += petal.spin * dt;

        petal.baseX += (petal.driftSpeed + gust * petal.depth * petal.gustSensitivity) * dt;
        petal.x = petal.baseX + Math.sin(petal.phase) * petal.sway + Math.sin(petal.phase2) * petal.secondarySway;
        petal.y += petal.fallSpeed * (1 + Math.sin(petal.phase * 1.3) * petal.flutter) * dt;
        petal.renderX = petal.x;
        petal.renderY = petal.y;

        petal.rotation += Math.sin(petal.phase2) * petal.flutter * dt * 3;
        petal.flip = 0.52 + Math.abs(Math.sin(petal.phase * 1.7 + petal.phase2)) * 0.58;

        if (petal.renderY > height + 28 || petal.x < -60 || petal.x > width + 60) {
            resetSakuraPetal(petal, width, height, true);
        }
        drawSakuraPetal(sakuraCtx, petal);
    }

    sakuraRaf = requestAnimationFrame(animateSakuraPetals);
}

function startSakuraPetals() {
    if (sakuraCanvas) return;
    const app = document.querySelector('.app-container');
    if (!app) return;

    sakuraCanvas = document.createElement('canvas');
    sakuraCanvas.className = 'sakura-petal-canvas';
    sakuraCanvas.setAttribute('aria-hidden', 'true');
    app.insertBefore(sakuraCanvas, app.firstChild);
    sakuraBranch = document.createElement('div');
    sakuraBranch.className = 'sakura-branch';
    sakuraBranch.setAttribute('aria-hidden', 'true');
    sakuraBranch.innerHTML = `
        <span class="sakura-branch-line"></span>
        <span class="sakura-branch-bloom b1"></span>
        <span class="sakura-branch-bloom b2"></span>
        <span class="sakura-branch-bloom b3"></span>
        <span class="sakura-branch-bloom b4"></span>
        <span class="sakura-branch-bloom b5"></span>
    `;
    app.appendChild(sakuraBranch);
    sakuraCtx = sakuraCanvas.getContext('2d');
    if (!sakuraCtx) return;

    resizeSakuraCanvas();
    const rect = sakuraCanvas.getBoundingClientRect();
    const count = Math.max(24, Math.min(38, Math.round((rect.width * rect.height) / 5600)));
    sakuraPetals = Array.from({ length: count }, () => {
        const petal = {};
        resetSakuraPetal(petal, rect.width, rect.height, false);
        return petal;
    });

    sakuraResizeObserver = new ResizeObserver(resizeSakuraCanvas);
    sakuraResizeObserver.observe(sakuraCanvas);
    sakuraLastTime = performance.now();
    sakuraRaf = requestAnimationFrame(animateSakuraPetals);
}

function stopSakuraPetals() {
    if (sakuraRaf) cancelAnimationFrame(sakuraRaf);
    sakuraRaf = null;
    if (sakuraResizeObserver) sakuraResizeObserver.disconnect();
    sakuraResizeObserver = null;
    if (sakuraCanvas) sakuraCanvas.remove();
    if (sakuraBranch) sakuraBranch.remove();
    sakuraCanvas = null;
    sakuraCtx = null;
    sakuraBranch = null;
    sakuraPetals = [];
}

function syncSakuraPetals() {
    requestAnimationFrame(() => {
        if (isSakuraThemeActive() && !modalVisualAnimationsPaused) startSakuraPetals();
        else stopSakuraPetals();
    });
}

let gloomyCanvas = null;
let gloomyCtx = null;
let gloomyRaf = null;
let gloomyResizeObserver = null;
let gloomyRain = [];
let gloomyClouds = [];
let gloomyLastTime = 0;
let gloomyNextLightningAt = 0;
let gloomyFlashStartedAt = 0;
let gloomyFlashPattern = [];

function isGloomySkyActive() {
    return document.documentElement.getAttribute('data-theme') === 'dark'
        && document.documentElement.getAttribute('data-visual-theme') === 'gloomy-sky';
}

function resizeGloomyCanvas() {
    if (!gloomyCanvas || !gloomyCtx) return;
    const rect = gloomyCanvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    gloomyCanvas.width = Math.max(1, Math.round(rect.width * dpr));
    gloomyCanvas.height = Math.max(1, Math.round(rect.height * dpr));
    gloomyCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function resetGloomyDrop(drop, width, height, randomY = false) {
    drop.depth = randomRange(0.45, 1.25);
    drop.x = randomRange(-width * 0.2, width * 1.05);
    drop.y = randomY ? randomRange(-20, height) : randomRange(-height * 0.3, -10);
    drop.speed = randomRange(310, 650) * drop.depth;
    drop.length = randomRange(10, 25) * drop.depth;
    drop.wind = randomRange(65, 120) * drop.depth;
    drop.opacity = randomRange(0.16, 0.48) * drop.depth;
}

function createGloomyCloud(width, index) {
    const scale = randomRange(0.85, 1.45);
    return {
        x: randomRange(-width * 0.65, width),
        y: 6 + index * 32 + randomRange(-11, 10),
        width: randomRange(155, 270) * scale,
        height: randomRange(34, 58) * scale,
        speed: randomRange(1.4, 4.5),
        opacity: randomRange(0.25, 0.46),
        phase: randomRange(0, Math.PI * 2)
    };
}

function drawGloomyCloud(ctx, cloud, timestamp) {
    const x = cloud.x;
    const y = cloud.y + Math.sin(timestamp / 3500 + cloud.phase) * 4;
    const w = cloud.width;
    const h = cloud.height;
    const gradient = ctx.createRadialGradient(x + w * 0.46, y + h * 0.34, 1, x + w * 0.5, y + h * 0.55, w * 0.58);
    gradient.addColorStop(0, `rgba(189, 205, 217, ${cloud.opacity})`);
    gradient.addColorStop(0.5, `rgba(101, 119, 134, ${cloud.opacity * 0.95})`);
    gradient.addColorStop(0.78, `rgba(48, 64, 77, ${cloud.opacity * 0.9})`);
    gradient.addColorStop(1, 'rgba(21, 32, 42, 0)');
    ctx.shadowColor = `rgba(3, 8, 13, ${cloud.opacity * 0.75})`;
    ctx.shadowBlur = 16;
    ctx.shadowOffsetY = 7;
    ctx.fillStyle = gradient;
    ctx.beginPath();
    ctx.ellipse(x + w * 0.16, y + h * 0.6, w * 0.22, h * 0.32, 0, 0, Math.PI * 2);
    ctx.ellipse(x + w * 0.37, y + h * 0.43, w * 0.28, h * 0.46, 0, 0, Math.PI * 2);
    ctx.ellipse(x + w * 0.59, y + h * 0.38, w * 0.32, h * 0.5, 0, 0, Math.PI * 2);
    ctx.ellipse(x + w * 0.82, y + h * 0.61, w * 0.3, h * 0.31, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowColor = 'transparent';
    ctx.strokeStyle = `rgba(211, 228, 238, ${cloud.opacity * 0.32})`;
    ctx.lineWidth = 0.8;
    ctx.stroke();
}

function getGloomyFlashOpacity(timestamp) {
    if (!gloomyFlashPattern.length || timestamp < gloomyFlashStartedAt) return 0;
    const elapsed = timestamp - gloomyFlashStartedAt;
    let cursor = 0;
    for (const pulse of gloomyFlashPattern) {
        if (elapsed >= cursor && elapsed < cursor + pulse.duration) return pulse.opacity;
        cursor += pulse.duration;
    }
    gloomyFlashPattern = [];
    gloomyNextLightningAt = timestamp + randomRange(7000, 18000);
    return 0;
}

function animateGloomySky(timestamp) {
    if (!gloomyCanvas || !gloomyCtx) return;
    const rect = gloomyCanvas.getBoundingClientRect();
    const width = rect.width;
    const height = rect.height;
    const dt = Math.min(0.04, ((timestamp - gloomyLastTime) || 16) / 1000);
    gloomyLastTime = timestamp;
    gloomyCtx.clearRect(0, 0, width, height);

    if (!gloomyFlashPattern.length && timestamp >= gloomyNextLightningAt) {
        gloomyFlashStartedAt = timestamp;
        gloomyFlashPattern = [
            { duration: 70, opacity: randomRange(0.13, 0.25) },
            { duration: 90, opacity: 0 },
            { duration: 115, opacity: randomRange(0.2, 0.38) },
            { duration: 160, opacity: 0 }
        ];
    }

    gloomyClouds.forEach((cloud) => {
        cloud.x += cloud.speed * dt;
        if (cloud.x > width + cloud.width * 0.45) cloud.x = -cloud.width;
        drawGloomyCloud(gloomyCtx, cloud, timestamp);
    });

    gloomyCtx.lineCap = 'round';
    gloomyRain.forEach((drop) => {
        drop.x += drop.wind * dt;
        drop.y += drop.speed * dt;
        if (drop.y > height + drop.length || drop.x > width + 30) resetGloomyDrop(drop, width, height, false);
        gloomyCtx.strokeStyle = `rgba(151, 198, 225, ${drop.opacity})`;
        gloomyCtx.lineWidth = Math.max(0.55, drop.depth * 0.85);
        gloomyCtx.beginPath();
        gloomyCtx.moveTo(drop.x, drop.y);
        gloomyCtx.lineTo(drop.x - drop.wind * 0.04, drop.y - drop.length);
        gloomyCtx.stroke();
    });

    const flashOpacity = getGloomyFlashOpacity(timestamp);
    if (flashOpacity > 0) {
        const flash = gloomyCtx.createRadialGradient(width * 0.72, 0, 0, width * 0.72, 0, Math.max(width, height));
        flash.addColorStop(0, `rgba(220, 239, 255, ${flashOpacity})`);
        flash.addColorStop(0.5, `rgba(165, 203, 235, ${flashOpacity * 0.45})`);
        flash.addColorStop(1, 'rgba(120, 165, 205, 0)');
        gloomyCtx.fillStyle = flash;
        gloomyCtx.fillRect(0, 0, width, height);
    }
    gloomyRaf = requestAnimationFrame(animateGloomySky);
}

function startGloomySky() {
    if (gloomyCanvas) return;
    const app = document.querySelector('.app-container');
    if (!app) return;
    gloomyCanvas = document.createElement('canvas');
    gloomyCanvas.className = 'gloomy-sky-canvas';
    gloomyCanvas.setAttribute('aria-hidden', 'true');
    app.insertBefore(gloomyCanvas, app.firstChild);
    gloomyCtx = gloomyCanvas.getContext('2d');
    if (!gloomyCtx) return;
    resizeGloomyCanvas();
    const rect = gloomyCanvas.getBoundingClientRect();
    const rainCount = Math.max(55, Math.min(95, Math.round((rect.width * rect.height) / 2800)));
    gloomyRain = Array.from({ length: rainCount }, () => {
        const drop = {};
        resetGloomyDrop(drop, rect.width, rect.height, true);
        return drop;
    });
    gloomyClouds = Array.from({ length: 7 }, (_, index) => createGloomyCloud(rect.width, index));
    gloomyNextLightningAt = performance.now() + randomRange(4000, 10000);
    gloomyResizeObserver = new ResizeObserver(resizeGloomyCanvas);
    gloomyResizeObserver.observe(gloomyCanvas);
    gloomyLastTime = performance.now();
    gloomyRaf = requestAnimationFrame(animateGloomySky);
}

function stopGloomySky() {
    if (gloomyRaf) cancelAnimationFrame(gloomyRaf);
    gloomyRaf = null;
    if (gloomyResizeObserver) gloomyResizeObserver.disconnect();
    gloomyResizeObserver = null;
    if (gloomyCanvas) gloomyCanvas.remove();
    gloomyCanvas = null;
    gloomyCtx = null;
    gloomyRain = [];
    gloomyClouds = [];
    gloomyFlashPattern = [];
}

function syncGloomySky() {
    requestAnimationFrame(() => {
        if (isGloomySkyActive() && !modalVisualAnimationsPaused) startGloomySky();
        else stopGloomySky();
    });
}

let moonlightCanvas = null;
let moonlightCtx = null;
let moonlightRaf = null;
let moonlightResizeObserver = null;
let moonlightMotes = [];
let moonlightLastTime = 0;

function isMoonlightFantasyActive() {
    return document.documentElement.getAttribute('data-theme') === 'dark'
        && document.documentElement.getAttribute('data-visual-theme') === 'moonlight-fantasy';
}

function resizeMoonlightCanvas() {
    if (!moonlightCanvas || !moonlightCtx) return;
    const rect = moonlightCanvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    moonlightCanvas.width = Math.max(1, Math.round(rect.width * dpr));
    moonlightCanvas.height = Math.max(1, Math.round(rect.height * dpr));
    moonlightCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function resetMoonlightMote(mote, width, height, randomY = false) {
    mote.x = randomRange(0, width);
    mote.y = randomY ? randomRange(0, height) : height + randomRange(5, 50);
    mote.radius = randomRange(0.7, 2.2);
    mote.speed = randomRange(5, 15);
    mote.drift = randomRange(-5, 5);
    mote.opacity = randomRange(0.18, 0.62);
    mote.phase = randomRange(0, Math.PI * 2);
}

function animateMoonlightFantasy(timestamp) {
    if (!moonlightCanvas || !moonlightCtx) return;
    const rect = moonlightCanvas.getBoundingClientRect();
    const width = rect.width;
    const height = rect.height;
    const dt = Math.min(0.04, ((timestamp - moonlightLastTime) || 16) / 1000);
    moonlightLastTime = timestamp;
    moonlightCtx.clearRect(0, 0, width, height);

    moonlightMotes.forEach((mote) => {
        mote.phase += dt * 0.8;
        mote.y -= mote.speed * dt;
        mote.x += (mote.drift + Math.sin(mote.phase) * 4) * dt;
        if (mote.y < -10 || mote.x < -15 || mote.x > width + 15) {
            resetMoonlightMote(mote, width, height, false);
        }
        const twinkle = 0.55 + Math.sin(mote.phase * 2.3) * 0.35;
        moonlightCtx.beginPath();
        moonlightCtx.fillStyle = `rgba(224, 195, 255, ${mote.opacity * twinkle})`;
        moonlightCtx.shadowColor = 'rgba(183, 117, 255, 0.9)';
        moonlightCtx.shadowBlur = 8;
        moonlightCtx.arc(mote.x, mote.y, mote.radius, 0, Math.PI * 2);
        moonlightCtx.fill();
    });
    moonlightCtx.shadowBlur = 0;
    moonlightRaf = requestAnimationFrame(animateMoonlightFantasy);
}

function startMoonlightFantasy() {
    if (moonlightCanvas) return;
    const app = document.querySelector('.app-container');
    if (!app) return;
    moonlightCanvas = document.createElement('canvas');
    moonlightCanvas.className = 'moonlight-fantasy-canvas';
    moonlightCanvas.setAttribute('aria-hidden', 'true');
    app.insertBefore(moonlightCanvas, app.firstChild);
    moonlightCtx = moonlightCanvas.getContext('2d');
    if (!moonlightCtx) return;
    resizeMoonlightCanvas();
    const rect = moonlightCanvas.getBoundingClientRect();
    moonlightMotes = Array.from({ length: 28 }, () => {
        const mote = {};
        resetMoonlightMote(mote, rect.width, rect.height, true);
        return mote;
    });
    moonlightResizeObserver = new ResizeObserver(resizeMoonlightCanvas);
    moonlightResizeObserver.observe(moonlightCanvas);
    moonlightLastTime = performance.now();
    moonlightRaf = requestAnimationFrame(animateMoonlightFantasy);
}

function stopMoonlightFantasy() {
    if (moonlightRaf) cancelAnimationFrame(moonlightRaf);
    moonlightRaf = null;
    if (moonlightResizeObserver) moonlightResizeObserver.disconnect();
    moonlightResizeObserver = null;
    if (moonlightCanvas) moonlightCanvas.remove();
    moonlightCanvas = null;
    moonlightCtx = null;
    moonlightMotes = [];
}

function syncMoonlightFantasy() {
    requestAnimationFrame(() => {
        if (isMoonlightFantasyActive() && !modalVisualAnimationsPaused) startMoonlightFantasy();
        else stopMoonlightFantasy();
    });
}

function pauseVisualThemeAnimationsForModal() {
    modalVisualAnimationsPaused = true;
    stopSakuraPetals();
    stopGloomySky();
    stopMoonlightFantasy();
}

function resumeVisualThemeAnimationsAfterModal() {
    if (!modalVisualAnimationsPaused) return;
    modalVisualAnimationsPaused = false;
    syncSakuraPetals();
    syncGloomySky();
    syncMoonlightFantasy();
}

// popup.js

const screenMenu = document.getElementById('screen-menu');
const screenSettings = document.getElementById('screen-settings');
const screenDashboard = document.getElementById('screen-dashboard');
const headerStatus = document.getElementById('header-status');
const themeBtn = document.getElementById('themeBtn');

const syncStatusBox = document.getElementById('sync-status-box');
const syncLoader = document.getElementById('sync-loader');
const syncIcon = document.getElementById('sync-icon-container');
const syncText = document.getElementById('sync-step-text');

const processingUI = document.getElementById('processing-ui');
const syncFeed = document.getElementById('sync-feed');
const progressBar = document.getElementById('sync-progress-bar');
const uiTotal = document.getElementById('ui-total');
const uiSuccess = document.getElementById('ui-success');
const uiFailed = document.getElementById('ui-failed');
const statsContainer = document.querySelector('.stats-container');
const statUpdatedBox = document.getElementById('stat-updated-box');
const statFailedBox = document.getElementById('stat-failed-box');

// Modal Elements
const detailModal = document.getElementById('detail-modal');
const modalCloseBtn = document.getElementById('modal-close');
const modalTitle = document.getElementById('modal-title');
const modalCover = document.getElementById('modal-cover');
const modalMalLink = document.getElementById('modal-mal-link');
const modalAniListLink = document.getElementById('modal-anilist-link');
const modalDesc = document.getElementById('modal-desc');
const modalEpsInput = document.getElementById('modal-eps-input');
const modalEpsTotal = document.getElementById('modal-eps-total');
const btnSaveEps = document.getElementById('btn-save-eps');
const modalScore = document.getElementById('modal-score');
const modalPop = document.getElementById('modal-pop');
const modalPopLabel = document.getElementById('modal-pop-label');
const modalBroadcast = document.getElementById('modal-broadcast');
const modalDelayMarquee = document.getElementById('modal-delay-marquee');
const modalDelayMarqueeText = document.getElementById('modal-delay-marquee-text');
const btnFixMatch = document.getElementById('btn-fix-match');
const appContainer = document.querySelector('.app-container');
const modalControlsRow = document.querySelector('#detail-modal .controls-header-row');
const sequelStartPanel = document.getElementById('sequel-start-panel');
const sequelStartTitle = sequelStartPanel?.querySelector('.sequel-start-title');
const sequelStartSub = sequelStartPanel?.querySelector('.sequel-start-sub');
const btnStartSequel = document.getElementById('btn-start-sequel');
const modalTitleTooltip = document.createElement('div');
modalTitleTooltip.className = 'modal-title-tooltip';
modalTitleTooltip.setAttribute('aria-hidden', 'true');
modalTitleTooltip.innerHTML = `
    <svg class="modal-title-tooltip-svg" aria-hidden="true">
        <line class="modal-title-tooltip-line modal-title-tooltip-diagonal" x1="0" y1="0" x2="0" y2="0"></line>
        <path class="modal-title-tooltip-line modal-title-tooltip-path-a" d=""></path>
        <path class="modal-title-tooltip-line modal-title-tooltip-path-b" d=""></path>
    </svg>
    <div class="modal-title-tooltip-surface">
        <span class="modal-title-tooltip-text"></span>
    </div>
`;
if (appContainer) appContainer.appendChild(modalTitleTooltip);
const modalTitleTooltipDiagonal = modalTitleTooltip.querySelector('.modal-title-tooltip-diagonal');
const modalTitleTooltipPathA = modalTitleTooltip.querySelector('.modal-title-tooltip-path-a');
const modalTitleTooltipPathB = modalTitleTooltip.querySelector('.modal-title-tooltip-path-b');
const modalTitleTooltipSurface = modalTitleTooltip.querySelector('.modal-title-tooltip-surface');
const modalTitleTooltipText = modalTitleTooltip.querySelector('.modal-title-tooltip-text');

// Search Modal Elements
const searchModal = document.getElementById('search-modal');
const searchModalClose = document.getElementById('search-modal-close');
const searchModalTitle = document.getElementById('search-modal-title');
const searchBtnTitle = document.getElementById('override-btn-title');
const searchBtnId = document.getElementById('override-btn-id');
const inputTitle = document.getElementById('override-search-title');
const inputId = document.getElementById('override-search-id');
const overrideResults = document.getElementById('override-results');
const overrideConfirmDialog = document.getElementById('override-confirm-dialog');
const cachedEntryConfirmDialog = document.getElementById('cached-entry-confirm-dialog');
const cachedEntryConfirmText = document.getElementById('cached-entry-confirm-text');
const btnCachedEntryClose = document.getElementById('btn-cached-entry-close');
const btnCachedEntryCancel = document.getElementById('btn-cached-entry-cancel');
const btnCachedEntryShow = document.getElementById('btn-cached-entry-show');

const btnOpenAccounts = document.getElementById('btn-open-accounts');
const btnSettingsBack = document.getElementById('btn-settings-back');
const btnAddEntry = document.getElementById('btn-add-entry');
const screenSeasonal = document.getElementById('screen-seasonal');
const btnSeasonalLineup = document.getElementById('btn-seasonal-lineup');
const btnSeasonalRefresh = document.getElementById('btn-seasonal-refresh');
const btnSeasonalBack = document.getElementById('btn-seasonal-back');
const btnSeasonalFilter = document.getElementById('btn-seasonal-filter');
const seasonalFilterDropdown = document.getElementById('seasonal-filter-dropdown');
const seasonalTitle = document.getElementById('seasonal-title');
const seasonalSubtitle = document.getElementById('seasonal-subtitle');
const seasonalStage = document.getElementById('seasonal-stage');
const seasonalDatePill = document.getElementById('seasonal-date-pill');
const seasonalGrid = document.getElementById('seasonal-grid');
const seasonalFocus = document.getElementById('seasonal-focus');

// Settings Elements
const settingsMalStatus = document.getElementById('settings-mal-status');
const settingsMalAction = document.getElementById('settings-mal-action');
const settingsAlStatus = document.getElementById('settings-al-status');
const settingsAlAction = document.getElementById('settings-al-action');
const cloudSyncStatus = document.getElementById('cloud-sync-status');
const cloudConnectActions = document.getElementById('cloud-connect-actions');
const cloudConnectedActions = document.getElementById('cloud-connected-actions');
const btnCloudConnectMal = document.getElementById('btn-cloud-connect-mal');
const btnCloudConnectAniList = document.getElementById('btn-cloud-connect-anilist');
const btnCloudSyncNow = document.getElementById('btn-cloud-sync-now');
const btnCloudDisconnect = document.getElementById('btn-cloud-disconnect');
const autoCompletionDropdown = document.getElementById('auto-completion-dropdown');
const autoCompletionTrigger = document.getElementById('auto-completion-trigger');
const autoCompletionOptions = Array.from(document.querySelectorAll('#auto-completion-menu .settings-dropdown-option'));
const newEpisodeAlertDropdown = document.getElementById('new-episode-alert-dropdown');
const newEpisodeAlertTrigger = document.getElementById('new-episode-alert-trigger');
const newEpisodeAlertOptions = Array.from(document.querySelectorAll('#new-episode-alert-menu .settings-dropdown-option'));
const statsSourceDropdown = document.getElementById('stats-source-dropdown');
const statsSourceTrigger = document.getElementById('stats-source-trigger');
const statsSourceOptions = Array.from(document.querySelectorAll('#stats-source-menu .settings-dropdown-option'));
const btnExportMemory = document.getElementById('btn-export-memory');
const btnImportMemory = document.getElementById('btn-import-memory');
const importMemoryFile = document.getElementById('import-memory-file');
const auditLogSummary = document.getElementById('audit-log-summary');
const auditLogLatest = document.getElementById('audit-log-latest');
const auditLogList = document.getElementById('audit-log-list');
const btnToggleAuditLog = document.getElementById('btn-toggle-audit-log');
const btnClearAuditLog = document.getElementById('btn-clear-audit-log');
const btnClearData = document.getElementById('btn-clear-data');
const clearDataConfirmDialog = document.getElementById('clear-data-confirm-dialog');
const btnClearDataNo = document.getElementById('btn-clear-data-no');
const btnClearDataYes = document.getElementById('btn-clear-data-yes');
const settingsScrollArea = document.getElementById('settings-scroll-area');
const btnOverrideConfirmClose = document.getElementById('btn-override-confirm-close');
const modalDeleteEntryBtn = document.getElementById('modal-delete-entry');
const modalDeleteConfirmDialog = document.getElementById('modal-delete-confirm-dialog');
const btnModalDeleteCancel = document.getElementById('btn-modal-delete-cancel');
const btnModalHideEntry = document.getElementById('btn-modal-hide-entry');
const btnModalDeleteConfirm = document.getElementById('btn-modal-delete-confirm');

let malConnectedGlobal = false;
let alConnectedGlobal = false;
let autoCompletionThresholdValue = 80;
let newEpisodeAlertSource = 'japanese';
let statsSourcePreference = 'anilist';
let searchMode = 'override';

let firstPillShown = false;
let isCheckmarkPhase = false;
let currentActivePill = null;
let activeModalDetailsRequestId = 0;
let modalStatRotationTimer = null;
let modalStatRotationIndex = 0;
let modalContainerReleaseTimer = null;
let modalContainerReleaseToken = 0;
let detailModalCleanupTimer = null;
let searchCache = null;
let loaderTimePassed = false;
let dashboardIsProcessing = false;
let screenAnimationLockUntil = 0;
let seasonalLineupCache = null;
let seasonalCountdownTimer = null;
let selectedSeasonalId = null;
let seasonalPlanDrag = null;
let seasonalSheetOverscroll = 0;
let seasonalGlowTimeout = null;
let seasonalGridScrollTargetIndex = null;
let seasonalGridScrollResetTimer = null;
let seasonalGridLastWheelAt = 0;
let seasonalGridKeyScrollLocked = false;
const SEASONAL_PLANNED_IDS_KEY = 'seasonal_planned_ids';
const SEASONAL_FILTERS_KEY = 'seasonal_filters';
let seasonalPlannedIds = new Set();
let seasonalRemovedIds = new Set();
let seasonalFilters = {
    scope: 'all',
    format: 'all',
    platforms: ['all', 'crunchyroll', 'netflix', 'hidive', 'disney', 'prime', 'tencent', 'oceanveil'],
    matureOnly: false
};
let auditLogExpanded = false;
const pillDebugState = new Map();
const pillDebugLogTimer = null;
let latestSyncPhase = '';
const loaderContainer = document.getElementById('loader-container');

chrome.storage.local.get([SEASONAL_PLANNED_IDS_KEY, SEASONAL_FILTERS_KEY], (data) => {
    const ids = Array.isArray(data?.[SEASONAL_PLANNED_IDS_KEY]) ? data[SEASONAL_PLANNED_IDS_KEY] : [];
    seasonalPlannedIds = new Set(ids.map((id) => String(id)).filter(Boolean));
    if (data?.[SEASONAL_FILTERS_KEY]) {
        seasonalFilters = { ...seasonalFilters, ...data[SEASONAL_FILTERS_KEY] };
        const allPlatformsList = ['crunchyroll', 'netflix', 'hidive', 'disney', 'prime', 'tencent', 'oceanveil'];
        if (seasonalFilters.platforms.includes('all')) {
            allPlatformsList.forEach(p => {
                if (!seasonalFilters.platforms.includes(p)) seasonalFilters.platforms.push(p);
            });
        }
        const hasAllIndiv = allPlatformsList.every(p => seasonalFilters.platforms.includes(p));
        if (hasAllIndiv && !seasonalFilters.platforms.includes('all')) {
            seasonalFilters.platforms.push('all');
        }
    }
});

function animateSearchButtonPress(btn) {
    if (!btn) return;
    btn.classList.remove('kb-press');
    void btn.offsetWidth;
    btn.classList.add('kb-press');
    setTimeout(() => btn.classList.remove('kb-press'), 150);
}

const scrollJumpButton = document.createElement('button');
scrollJumpButton.type = 'button';
scrollJumpButton.className = 'scroll-jump-button';
scrollJumpButton.innerHTML = `
    <span class="scroll-jump-button-icon">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M12 5v14"></path>
            <path d="m6 13 6 6 6-6"></path>
        </svg>
    </span>
    <span class="scroll-jump-button-label">Go down</span>
`;
if (appContainer) appContainer.appendChild(scrollJumpButton);

let activeScrollJumpTarget = null;
let scrollJumpHideTimer = null;

function setScrollJumpButtonDirection(direction) {
    const iconPathA = scrollJumpButton.querySelector('svg path:first-child');
    const iconPathB = scrollJumpButton.querySelector('svg path:last-child');
    const label = scrollJumpButton.querySelector('.scroll-jump-button-label');
    if (direction === 'up') {
        iconPathA?.setAttribute('d', 'M12 19V5');
        iconPathB?.setAttribute('d', 'm6 11 6-6 6 6');
        if (label) label.innerText = 'Go up';
    } else {
        iconPathA?.setAttribute('d', 'M12 5v14');
        iconPathB?.setAttribute('d', 'm6 13 6 6 6-6');
        if (label) label.innerText = 'Go down';
    }
}

function hideScrollJumpButton(delay = 0) {
    clearTimeout(scrollJumpHideTimer);
    scrollJumpHideTimer = setTimeout(() => {
        scrollJumpButton.classList.remove('visible');
        activeScrollJumpTarget = null;
    }, delay);
}

function showScrollJumpButton(element, direction) {
    if (!appContainer || !element) return;
    activeScrollJumpTarget = { element, direction };
    setScrollJumpButtonDirection(direction);

    const appRect = appContainer.getBoundingClientRect();
    const rect = element.getBoundingClientRect();
    const buttonWidth = scrollJumpButton.offsetWidth || 82;
    const topOffset = direction === 'down'
        ? Math.max(8, rect.top - appRect.top + 8)
        : Math.max(8, rect.bottom - appRect.top - 38);
    const leftOffset = Math.max(8, Math.min(appRect.width - buttonWidth - 8, rect.right - appRect.left - buttonWidth - 10));

    scrollJumpButton.style.left = `${leftOffset}px`;
    scrollJumpButton.style.top = `${topOffset}px`;
    scrollJumpButton.classList.add('visible');
    hideScrollJumpButton(5000);
}

scrollJumpButton.addEventListener('click', () => {
    if (!activeScrollJumpTarget?.element) return;
    const { element, direction } = activeScrollJumpTarget;
    const top = direction === 'up' ? 0 : element.scrollHeight;
    element.scrollTo({ top, behavior: 'smooth' });
    hideScrollJumpButton(800);
});

function setupAutoHideScrollbar(element) {
    if (!element || element.dataset.autoHideScrollbar === 'true') return;
    element.dataset.autoHideScrollbar = 'true';
    element.classList.add('scrollbar-auto-hide');

    let hideTimer = null;
    let holdTimer = null;
    let holdPointerId = null;
    const hideDelay = 3000;
    const showScrollbar = () => {
        clearTimeout(hideTimer);
        element.classList.add('scrollbar-visible');
    };
    const hideScrollbar = (delay = hideDelay) => {
        clearTimeout(hideTimer);
        hideTimer = setTimeout(() => {
            if (element.contains(document.activeElement)) return;
            element.classList.remove('scrollbar-visible');
            element.classList.remove('scrollbar-hold-active');
        }, delay);
    };
    const clearHold = () => {
        clearTimeout(holdTimer);
        holdTimer = null;
        holdPointerId = null;
        element.classList.remove('scrollbar-hold-active');
    };
    const isNearScrollbar = (event) => {
        const rect = element.getBoundingClientRect();
        const edgeWidth = 16;
        return event.clientX >= rect.right - edgeWidth && event.clientX <= rect.right + 2 && event.clientY >= rect.top && event.clientY <= rect.bottom;
    };
    const getJumpDirection = () => {
        const maxScroll = Math.max(0, element.scrollHeight - element.clientHeight);
        if (maxScroll <= 0) return null;
        if (element.scrollTop <= Math.min(24, maxScroll * 0.12)) return 'down';
        if (element.scrollTop >= maxScroll - Math.min(24, maxScroll * 0.12)) return 'up';
        return element.scrollTop < maxScroll / 2 ? 'down' : 'up';
    };

    element.addEventListener('scroll', () => {
        showScrollbar();
        hideScrollbar();
        hideScrollJumpButton(0);
    }, { passive: true });
    element.addEventListener('wheel', () => {
        showScrollbar();
        hideScrollbar();
    }, { passive: true });
    element.addEventListener('touchmove', () => {
        showScrollbar();
        hideScrollbar();
    }, { passive: true });
    element.addEventListener('pointerdown', (event) => {
        if (!element.classList.contains('scrollbar-visible') || !isNearScrollbar(event)) return;
        const direction = getJumpDirection();
        if (!direction) return;
        clearHold();
        holdPointerId = event.pointerId;
        showScrollbar();
        element.classList.add('scrollbar-hold-active');
        holdTimer = setTimeout(() => {
            if (holdPointerId !== event.pointerId) return;
            showScrollJumpButton(element, direction);
        }, 2000);
    });
    element.addEventListener('pointerup', clearHold);
    element.addEventListener('pointercancel', clearHold);
    element.addEventListener('pointerleave', clearHold);
    element.addEventListener('focusout', () => hideScrollbar(300));
    hideScrollbar(0);
}

function setupAutoHideScrollbars() {
    [
        settingsScrollArea,
        syncFeed,
        seasonalGrid,
        overrideResults,
        modalDesc,
        auditLogList
    ].forEach(setupAutoHideScrollbar);
}

setupAutoHideScrollbars();

// --- STATUS DIAL VARIABLES ---
const btnStatusToggle = document.getElementById('btn-status-toggle');
const dialWrapper = document.getElementById('status-dial-wrapper');
const statusRadios = Array.from(document.querySelectorAll('input[name="status-radio"]'));
const statusLabels = document.querySelectorAll('.wheel-label');

let isDialOpen = false;
let initialStatus = '';
let lastScrollTime = 0;
let statusCommitTimer = null;
let dialEdgeBumpTimer = null;

const statusTextMap = {
    'select': 'Select',
    'watching': 'Watching',
    'completed': 'Completed',
    'on_hold': 'On Hold',
    'dropped': 'Dropped',
    'plan_to_watch': 'Plan to Watch',
    'rewatching': 'Rewatching'
};

function getThresholdLabel(value) {
    if (value === 100) return '100% of the episode';
    if (value === 50) return '50% of the episode';
    if (value === 0) return 'Instant';
    return '80% of the episode';
}

function applyAutoCompletionUI(value) {
    autoCompletionThresholdValue = value;
    if (autoCompletionTrigger) {
        const label = autoCompletionTrigger.querySelector('.settings-dropdown-label');
        if (label) label.innerText = getThresholdLabel(value);
        else autoCompletionTrigger.innerText = getThresholdLabel(value);
    }
    autoCompletionOptions.forEach((opt) => {
        opt.classList.toggle('active', Number(opt.dataset.value) === value);
    });
}

const TITLE_TOOLTIP_DIAG_X = 40;
const TITLE_TOOLTIP_DIAG_Y = 28;
const TITLE_TOOLTIP_RADIUS = 7;
let modalTitleTooltipToken = 0;
let modalTitleTooltipAnimations = [];
let modalTitleTooltipOriginX = 0;
let modalTitleTooltipCornerX = TITLE_TOOLTIP_DIAG_X;

function waitTitleTooltipFrame() {
    return new Promise((resolve) => requestAnimationFrame(resolve));
}

function waitTitleTooltipMs(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function cancelModalTitleTooltipAnimations() {
    modalTitleTooltipAnimations.forEach((animation) => animation.cancel());
    modalTitleTooltipAnimations = [];
}

function resetModalTitleTooltipLines() {
    modalTitleTooltipDiagonal?.setAttribute('x1', String(modalTitleTooltipOriginX));
    modalTitleTooltipDiagonal?.setAttribute('y1', '0');
    modalTitleTooltipDiagonal?.setAttribute('x2', String(modalTitleTooltipOriginX));
    modalTitleTooltipDiagonal?.setAttribute('y2', '0');
    modalTitleTooltipPathA?.setAttribute('d', '');
    modalTitleTooltipPathB?.setAttribute('d', '');
    [modalTitleTooltipPathA, modalTitleTooltipPathB].forEach((path) => {
        if (!path) return;
        path.style.strokeDasharray = '';
        path.style.strokeDashoffset = '';
    });
}

function forceHideModalTitleTooltip() {
    if (!modalTitleTooltip) return;
    modalTitleTooltipToken++;
    cancelModalTitleTooltipAnimations();
    resetModalTitleTooltipLines();
    modalTitleTooltip.classList.remove('visible', 'surface-visible', 'text-visible');
    modalTitleTooltip.setAttribute('aria-hidden', 'true');
}

function getModalTitleTooltipBox() {
    const boxWidth = modalTitleTooltipSurface?.offsetWidth || 320;
    const boxHeight = modalTitleTooltipSurface?.offsetHeight || 48;
    return {
        x: 0,
        y: TITLE_TOOLTIP_DIAG_Y,
        width: boxWidth,
        height: boxHeight
    };
}

function setModalTitleTooltipBoxPaths() {
    const box = getModalTitleTooltipBox();
    const right = box.x + box.width;
    const bottom = box.y + box.height;
    const radius = Math.min(TITLE_TOOLTIP_RADIUS, Math.floor(box.width / 2), Math.floor(box.height / 2));
    const cornerX = Math.max(box.x + radius, Math.min(modalTitleTooltipCornerX, right - radius));
    modalTitleTooltipPathA.setAttribute('d', `M ${cornerX} ${box.y} H ${right - radius} Q ${right} ${box.y} ${right} ${box.y + radius} V ${bottom - radius} Q ${right} ${bottom} ${right - radius} ${bottom}`);
    modalTitleTooltipPathB.setAttribute('d', `M ${cornerX} ${box.y} H ${box.x + radius} Q ${box.x} ${box.y} ${box.x} ${box.y + radius} V ${bottom - radius} Q ${box.x} ${bottom} ${box.x + radius} ${bottom} H ${right - radius}`);

    [modalTitleTooltipPathA, modalTitleTooltipPathB].forEach((path) => {
        const length = path.getTotalLength();
        path.style.strokeDasharray = `${length}`;
        path.style.strokeDashoffset = `${length}`;
    });
}

function animateModalTitleLine(line, fromX, fromY, toX, toY, duration, token) {
    if (!line) return Promise.resolve(false);
    return new Promise((resolve) => {
        const startedAt = performance.now();
        const step = (now) => {
            if (token !== modalTitleTooltipToken) {
                resolve(false);
                return;
            }
            const progress = Math.min(1, (now - startedAt) / duration);
            const x = fromX + ((toX - fromX) * progress);
            const y = fromY + ((toY - fromY) * progress);
            line.setAttribute('x2', x.toFixed(2));
            line.setAttribute('y2', y.toFixed(2));
            if (progress < 1) requestAnimationFrame(step);
            else resolve(true);
        };
        line.setAttribute('x1', '0');
        if (line === modalTitleTooltipDiagonal) line.setAttribute('x1', String(modalTitleTooltipOriginX));
        line.setAttribute('y1', '0');
        line.setAttribute('x2', fromX.toFixed(2));
        line.setAttribute('y2', fromY.toFixed(2));
        requestAnimationFrame(step);
    });
}

function getModalTitleLineNumber(line, attr, fallback = 0) {
    const value = Number(line?.getAttribute(attr));
    return Number.isFinite(value) ? value : fallback;
}

function animateModalTitlePaths(toOffset, duration, token) {
    const paths = [modalTitleTooltipPathA, modalTitleTooltipPathB].filter(Boolean);
    const animations = paths.map((path) => {
        const fromOffset = Number(path.style.strokeDashoffset || 0);
        const animation = path.animate(
            [
                { strokeDashoffset: fromOffset },
                { strokeDashoffset: toOffset(path) }
            ],
            { duration, easing: 'linear', fill: 'forwards' }
        );
        modalTitleTooltipAnimations.push(animation);
        return animation.finished.then(() => {
            if (token !== modalTitleTooltipToken) return false;
            path.style.strokeDashoffset = `${toOffset(path)}`;
            return true;
        }).catch(() => false);
    });
    return Promise.all(animations);
}

async function hideModalTitleTooltip() {
    if (!modalTitleTooltip) return;
    const token = ++modalTitleTooltipToken;
    cancelModalTitleTooltipAnimations();

    modalTitleTooltip.classList.remove('text-visible');
    await waitTitleTooltipMs(170);
    if (token !== modalTitleTooltipToken) return;

    modalTitleTooltip.classList.remove('surface-visible');
    const hasBox = Boolean(modalTitleTooltipPathA?.getAttribute('d') || modalTitleTooltipPathB?.getAttribute('d'));
    if (hasBox) {
        await animateModalTitlePaths((path) => path.getTotalLength(), 650, token);
        if (token !== modalTitleTooltipToken) return;
        modalTitleTooltipPathA?.setAttribute('d', '');
        modalTitleTooltipPathB?.setAttribute('d', '');
    }

    await animateModalTitleLine(
        modalTitleTooltipDiagonal,
        getModalTitleLineNumber(modalTitleTooltipDiagonal, 'x2', TITLE_TOOLTIP_DIAG_X),
        getModalTitleLineNumber(modalTitleTooltipDiagonal, 'y2', TITLE_TOOLTIP_DIAG_Y),
        modalTitleTooltipOriginX,
        0,
        220,
        token
    );
    if (token !== modalTitleTooltipToken) return;

    resetModalTitleTooltipLines();
    modalTitleTooltip.classList.remove('visible');
    modalTitleTooltip.setAttribute('aria-hidden', 'true');
}

function positionModalTitleTooltip() {
    if (!modalTitleTooltip || !modalTitle?.classList.contains('title-truncated')) return;
    const titleRect = modalTitle.getBoundingClientRect();
    const containerRect = appContainer.getBoundingClientRect();
    const boxWidth = Math.max(220, Math.min(340, containerRect.width - 64));
    modalTitleTooltipSurface.style.width = `${boxWidth}px`;
    const titleCenter = titleRect.left - containerRect.left + (titleRect.width / 2);
    const maxLeft = containerRect.width - boxWidth - 12;
    const left = Math.max(12, Math.min(titleCenter - (boxWidth / 2), maxLeft));
    const top = titleRect.bottom - containerRect.top + 2;
    const boxHeight = modalTitleTooltipSurface.offsetHeight || 48;
    modalTitleTooltipOriginX = Math.max(12, Math.min(titleCenter - left, boxWidth - 12));
    modalTitleTooltipCornerX = Math.max(14, Math.min(modalTitleTooltipOriginX + TITLE_TOOLTIP_DIAG_X, boxWidth - 14));
    if (modalTitleTooltipCornerX <= modalTitleTooltipOriginX + 8) {
        modalTitleTooltipCornerX = Math.max(14, modalTitleTooltipOriginX - TITLE_TOOLTIP_DIAG_X);
    }
    modalTitleTooltip.style.width = `${boxWidth}px`;
    modalTitleTooltip.style.height = `${TITLE_TOOLTIP_DIAG_Y + boxHeight + 14}px`;
    modalTitleTooltip.style.left = `${left}px`;
    modalTitleTooltip.style.top = `${top}px`;
}

async function showModalTitleTooltip() {
    if (!modalTitleTooltip || !modalTitle?.classList.contains('title-truncated')) return;
    const token = ++modalTitleTooltipToken;
    cancelModalTitleTooltipAnimations();
    positionModalTitleTooltip();
    resetModalTitleTooltipLines();
    modalTitleTooltip.classList.add('visible');
    modalTitleTooltip.setAttribute('aria-hidden', 'false');
    modalTitleTooltip.classList.remove('surface-visible', 'text-visible');
    await waitTitleTooltipFrame();
    if (token !== modalTitleTooltipToken) return;

    const diagonalDrawn = await animateModalTitleLine(modalTitleTooltipDiagonal, modalTitleTooltipOriginX, 0, modalTitleTooltipCornerX, TITLE_TOOLTIP_DIAG_Y, 220, token);
    if (!diagonalDrawn || token !== modalTitleTooltipToken) return;

    setModalTitleTooltipBoxPaths();
    modalTitleTooltip.classList.add('surface-visible');
    await animateModalTitlePaths(() => 0, 430, token);
    if (token !== modalTitleTooltipToken) return;

    modalTitleTooltip.classList.add('text-visible');
}

function updateModalTitleTooltipState(fullTitle) {
    if (!modalTitle || !modalTitleTooltip) return;
    modalTitle.classList.remove('title-truncated');
    modalTitle.removeAttribute('aria-describedby');
    hideModalTitleTooltip();

    requestAnimationFrame(() => {
        const isTruncated = modalTitle.scrollHeight > modalTitle.clientHeight + 1
            || modalTitle.scrollWidth > modalTitle.clientWidth + 1;
        if (!isTruncated) return;

        modalTitle.classList.add('title-truncated');
        if (modalTitleTooltipText) modalTitleTooltipText.innerText = fullTitle;
        modalTitleTooltip.id = 'modal-title-tooltip';
        modalTitle.setAttribute('aria-describedby', 'modal-title-tooltip');
    });
}

modalTitle?.addEventListener('mouseenter', () => {
    if (!modalTitle.classList.contains('title-truncated')) return;
    showModalTitleTooltip();
});
modalTitle?.addEventListener('mouseleave', hideModalTitleTooltip);
modalTitle?.addEventListener('focus', () => {
    if (!modalTitle.classList.contains('title-truncated')) return;
    showModalTitleTooltip();
});
modalTitle?.addEventListener('blur', hideModalTitleTooltip);

function getNewEpisodeAlertLabel(value) {
    return value === 'crunchyroll' ? 'Crunchyroll Broadcast' : 'Official Japanese Broadcast';
}

function applyNewEpisodeAlertUI(value) {
    newEpisodeAlertSource = value === 'crunchyroll' ? 'crunchyroll' : 'japanese';
    if (newEpisodeAlertTrigger) {
        const label = newEpisodeAlertTrigger.querySelector('.settings-dropdown-label');
        if (label) label.innerText = getNewEpisodeAlertLabel(newEpisodeAlertSource);
        else newEpisodeAlertTrigger.innerText = getNewEpisodeAlertLabel(newEpisodeAlertSource);
    }
    newEpisodeAlertOptions.forEach((opt) => {
        opt.classList.toggle('active', opt.dataset.value === newEpisodeAlertSource);
    });
}

// ==========================================
// --- SESSION MEMORY & UI RESTORATION ---
// ==========================================
chrome.storage.local.get(['uiState', 'theme_pref', 'autoSyncEnabled', 'auto_completion_threshold', 'new_episode_alert_source'], (data) => {
    // 1. Restore Theme Instantly
    if (data.theme_pref === 'light') {
        document.documentElement.setAttribute('data-theme', 'light');
        themeBtn.checked = false;
    } else {
        document.documentElement.setAttribute('data-theme', 'dark');
        themeBtn.checked = true;
    }
    const threshold = Number.isFinite(Number(data.auto_completion_threshold)) ? Number(data.auto_completion_threshold) : 80;
    applyAutoCompletionUI(threshold);
    applyNewEpisodeAlertUI(data.new_episode_alert_source || 'japanese');

    // 2. Fetch Background State
    chrome.runtime.sendMessage({ action: "GET_BACKGROUND_STATE" }, (bg) => {
        if (!bg) return;

        let ui = data.uiState || { screen: 'menu', lastActive: Date.now() };
        let timeDiff = Date.now() - ui.lastActive;

        if (timeDiff > 10 * 60 * 1000 && !bg.isProcessing) {
            ui.screen = 'menu';
        }

        if (bg.isProcessing) {
            ui.screen = 'dashboard';
        } else if (ui.screen === 'dashboard' && bg.syncSession.feed.length === 0) {
            ui.screen = 'menu';
        }

        applyScreenState(ui.screen, true);

        if (ui.screen === 'dashboard') {
            restoreDashboardState(bg.syncSession, bg.isProcessing);
        } else if (ui.screen === 'seasonal') {
            showSeasonalLineup({ skipState: true });
        }

        // Restore Live Tracker UI without animations
        if (data.autoSyncEnabled) {
            autoSyncToggle.checked = true;
            toggleLiveUI(true, true);
            if (bg.activeTrackingState && bg.activeTrackingState.animeData) {
                updateLivePill(bg.activeTrackingState.animeData, bg.activeTrackingState.eps, bg.activeTrackingState.currentTime, bg.activeTrackingState.duration, 0, bg.activeTrackingState.hasUpdatedMal);
            }
        }
    });
});

function applyScreenState(screen, skipAnim = false) {
    let tempStyle = null;
    if (skipAnim) {
        tempStyle = document.createElement('style');
        tempStyle.innerHTML = '* { transition: none !important; animation: none !important; }';
        document.head.appendChild(tempStyle);
        screenAnimationLockUntil = Date.now() + 70;
    }

    document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
    document.body.classList.toggle('seasonal-expanded', screen === 'seasonal');

    if (screen === 'menu') {
        dashboardIsProcessing = false;
        screenMenu.classList.add('active');
        headerStatus.innerText = 'IDLE';
        headerStatus.style.background = 'var(--mal-blue)';
    } else if (screen === 'dashboard') {
        screenDashboard.classList.add('active');
        headerStatus.innerText = 'SYNCING';
        headerStatus.style.background = 'var(--cr-orange)';
    } else if (screen === 'settings') {
        screenSettings.classList.add('active');
        headerStatus.innerText = 'SETTINGS';
        headerStatus.style.background = 'var(--mal-blue)';
    } else if (screen === 'seasonal') {
        screenSeasonal.classList.add('active');
        headerStatus.innerText = 'LINEUP';
        headerStatus.style.background = 'var(--cr-orange)';
    }

    if (skipAnim) {
        void document.body.offsetHeight;
        setTimeout(() => { if (tempStyle) tempStyle.remove(); }, 50);
    }
}

function saveUIState(screenName) {
    chrome.storage.local.set({ uiState: { screen: screenName, lastActive: Date.now() } });
}

function restoreDashboardState(session, isProcessing) {
    if (session.feed.length === 0) return;
    dashboardIsProcessing = Boolean(isProcessing);

    syncStatusBox.style.display = 'none';
    processingUI.style.display = 'flex';
    firstPillShown = true;

    uiTotal.innerText = session.stats.total || 0;
    uiSuccess.innerText = session.stats.updated || 0;
    uiFailed.innerText = session.stats.failed || 0;
    syncCounterClickState();

    const processed = (session.stats.updated || 0) + (session.stats.skipped || 0) + (session.stats.failed || 0);
    const visualTotal = session.stats.feedTotal || session.stats.total || session.feed.length || 0;
    const visualProcessed = Math.max(processed, session.feed.length || 0);
    if (visualTotal > 0) progressBar.style.width = `${Math.min(100, (visualProcessed / visualTotal) * 100)}%`;

    syncFeed.innerHTML = '';
    pillDebugState.clear();
    // Append standard order
    session.feed.forEach(pillData => appendPill(pillData, !isProcessing));

    if (!isProcessing && processed >= session.stats.total) {
        headerStatus.innerText = 'COMPLETE';
        headerStatus.style.background = 'var(--success)';
        progressBar.style.width = '100%';
        progressBar.style.backgroundColor = 'var(--success)';
        progressBar.style.backgroundImage = 'none';
        document.querySelector('.progress-wrapper').classList.add('hidden');
    }
}

function getVisiblePillCount() {
    return syncFeed ? syncFeed.querySelectorAll('.anime-pill').length : 0;
}

function updateSyncProgress(stats = {}) {
    if (!progressBar) return;

    const processed = (stats.updated || 0) + (stats.skipped || 0) + (stats.failed || 0);
    const visualTotal = stats.feedTotal || stats.total || getVisiblePillCount();
    const visualProcessed = Math.max(processed, getVisiblePillCount());

    if (visualTotal > 0) {
        progressBar.style.width = `${Math.min(100, (visualProcessed / visualTotal) * 100)}%`;
    }
}
// --- TOAST NOTIFICATION SYSTEM ---
function showToast(type, message) {
    const container = document.getElementById('toast-container');
    const toast = document.createElement('li');
    toast.className = `notification-item ${type}`;

    // Select Icon based on type
    let iconSvg = '';
    if (type === 'success') {
        iconSvg = `<path stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8.5 11.5 11 14l4-4m6 2a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z"></path>`;
    } else if (type === 'error') {
        iconSvg = `<path stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="m15 9-6 6m0-6 6 6m6-3a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z"></path>`;
    } else if (type === 'warning') {
        iconSvg = `<path stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 9v4m0 4h.01M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z"></path>`;
    } else {
        iconSvg = `<path stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M10 11h2v5m-2 0h4m-2.592-8.5h.01M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z"></path>`;
    }

    toast.innerHTML = `
        <div class="notification-content">
            <div class="notification-icon"><svg aria-hidden="true" fill="none" viewBox="0 0 24 24">${iconSvg}</svg></div>
            <div class="notification-text">${message}</div>
        </div>
        <div class="notification-icon notification-close">
            <svg aria-hidden="true" fill="none" viewBox="0 0 24 24"><path stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18 17.94 6M18 18 6.06 6"></path></svg>
        </div>
        <div class="notification-progress-bar"></div>
    `;

    container.appendChild(toast);

    // Auto-remove after animation (5s)
    const timeout = setTimeout(() => {
        toast.classList.add('fade-out');
        setTimeout(() => toast.remove(), 400);
    }, 5000);

    // Manual close
    toast.querySelector('.notification-close').addEventListener('click', () => {
        clearTimeout(timeout);
        toast.classList.add('fade-out');
        setTimeout(() => toast.remove(), 400);
    });
}

// Add to your existing chrome.runtime.onMessage.addListener in popup.js
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    // ... existing listeners ...
    if (msg.action === "GLOBAL_TOAST") {
        showToast(msg.payload.type, msg.payload.message);
    }
});

chrome.storage.local.get("pendingGlobalToasts", (data) => {
    const pending = Array.isArray(data.pendingGlobalToasts) ? data.pendingGlobalToasts : [];
    pending.forEach((toast) => showToast(toast.type || 'info', toast.message || 'Sync warning.'));
    if (pending.length > 0) chrome.storage.local.remove("pendingGlobalToasts");
});
// ==========================================
// --- STANDARD UI LOGIC ---
// ==========================================

themeBtn.addEventListener('change', () => {
    const newTheme = themeBtn.checked ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', newTheme);
    chrome.storage.local.set({ theme_pref: newTheme });
    syncSakuraPetals();
    syncGloomySky();
    syncMoonlightFantasy();
});
function updateSettingsUI(malUser, alUser) {
    if (malConnectedGlobal) {
        settingsMalStatus.innerText = malUser || "Connected";
        settingsMalStatus.style.color = "var(--cr-orange)";
        settingsMalAction.innerText = "Logout";
        settingsMalAction.style.background = "rgba(255, 77, 77, 0.1)";
        settingsMalAction.style.borderColor = "var(--danger)";
        settingsMalAction.style.color = "var(--danger)";
    } else {
        settingsMalStatus.innerText = "Not Connected";
        settingsMalStatus.style.color = "var(--text-muted)";
        settingsMalAction.innerText = "Login";
        settingsMalAction.style.background = "var(--card-bg)";
        settingsMalAction.style.borderColor = "var(--border-color)";
        settingsMalAction.style.color = "var(--text-main)";
    }

    if (alConnectedGlobal) {
        settingsAlStatus.innerText = alUser || "Connected";
        settingsAlStatus.style.color = "var(--cr-orange)";
        settingsAlAction.innerText = "Logout";
        settingsAlAction.style.background = "rgba(255, 77, 77, 0.1)";
        settingsAlAction.style.borderColor = "var(--danger)";
        settingsAlAction.style.color = "var(--danger)";
    } else {
        settingsAlStatus.innerText = "Not Connected";
        settingsAlStatus.style.color = "var(--text-muted)";
        settingsAlAction.innerText = "Login";
        settingsAlAction.style.background = "var(--card-bg)";
        settingsAlAction.style.borderColor = "var(--border-color)";
        settingsAlAction.style.color = "var(--text-main)";
    }
}

function updateStatsSourceUI(source) {
    const activeSource = source === 'mal' ? 'mal' : 'anilist';
    statsSourcePreference = activeSource;
    if (statsSourceTrigger) {
        const label = statsSourceTrigger.querySelector('.settings-dropdown-label');
        if (label) label.innerText = activeSource === 'mal' ? 'MyAnimeList Statistics' : 'AniList Statistics';
    }
    statsSourceOptions.forEach((option) => {
        option.classList.toggle('active', option.dataset.value === activeSource);
    });
}

function loadStatsSourcePreference() {
    chrome.storage.local.get('stats_source_pref', (data) => {
        updateStatsSourceUI(data?.stats_source_pref || 'anilist');
    });
}

function saveStatsSourcePreference(source) {
    const nextSource = source === 'mal' ? 'mal' : 'anilist';
    chrome.storage.local.set({ stats_source_pref: nextSource }, () => {
        updateStatsSourceUI(nextSource);
        showToast('success', nextSource === 'mal' ? 'MyAnimeList statistics enabled.' : 'AniList statistics enabled.');
    });
}

function fetchAuthStates(callback) {
    chrome.runtime.sendMessage({ action: "check_auth" }, (res) => {
        if (res) {
            malConnectedGlobal = res.mal_connected;
            alConnectedGlobal = res.anilist_connected;
            updateSettingsUI(res.mal_username, res.anilist_username);
        }
        if (typeof callback === 'function') callback(res);
    });
}

let cloudStatusRefreshTimer = null;

function scheduleCloudStatusRefresh(state) {
    if (cloudStatusRefreshTimer) clearTimeout(cloudStatusRefreshTimer);
    cloudStatusRefreshTimer = null;
    if (!state?.syncing) return;
    cloudStatusRefreshTimer = setTimeout(() => fetchCloudStatus(), 1000);
}

function updateCloudSyncUI(state) {
    if (!cloudSyncStatus) return;
    const connected = !!state?.connected;
    const connecting = state?.phase === 'connecting';
    cloudConnectActions.style.display = connected || connecting ? 'none' : 'flex';
    cloudConnectedActions.style.display = connected ? 'flex' : 'none';
    if (btnCloudSyncNow) btnCloudSyncNow.disabled = !!state?.syncing;

    if (connecting) {
        const provider = state.provider === 'mal' ? 'MAL' : 'AniList';
        cloudSyncStatus.innerText = `Verifying ${provider} and registering this device... You can close this popup.`;
        cloudSyncStatus.style.color = 'var(--cr-orange)';
        scheduleCloudStatusRefresh(state);
        return;
    }
    if (!connected) {
        cloudSyncStatus.innerText = state?.error || 'Not connected. Choose a linked account to identify your devices.';
        cloudSyncStatus.style.color = state?.error ? 'var(--danger)' : 'var(--text-muted)';
        scheduleCloudStatusRefresh(state);
        return;
    }
    const provider = state.provider === 'mal' ? 'MAL' : 'AniList';
    if (state.phase === 'initial_sync') {
        cloudSyncStatus.innerText = `${provider}: ${state.username || 'Linked'} - Connected. Initial sync is running in the background; you can close this popup.`;
        cloudSyncStatus.style.color = 'var(--cr-orange)';
        scheduleCloudStatusRefresh(state);
        return;
    }
    if (state.phase === 'syncing') {
        cloudSyncStatus.innerText = `${provider}: ${state.username || 'Linked'} - Syncing in the background...`;
        cloudSyncStatus.style.color = 'var(--cr-orange)';
        scheduleCloudStatusRefresh(state);
        return;
    }
    const lastSync = state.lastSyncedAt ? new Date(state.lastSyncedAt).toLocaleString() : 'waiting for first sync';
    cloudSyncStatus.innerText = state.error
        ? `${provider}: ${state.username || 'Linked'} - Sync failed: ${state.error}`
        : `${provider}: ${state.username || 'Linked'} - Last sync: ${lastSync}`;
    cloudSyncStatus.style.color = state.error ? 'var(--danger)' : 'var(--success)';
    scheduleCloudStatusRefresh(state);
}

function fetchCloudStatus(callback) {
    chrome.runtime.sendMessage({ action: 'cloud_status' }, (state) => {
        updateCloudSyncUI(state);
        if (typeof callback === 'function') callback(state);
    });
}

function connectCloudWith(provider, button) {
    const originalText = button.innerText;
    button.disabled = true;
    button.innerText = 'Registering...';
    updateCloudSyncUI({
        success: true,
        connected: false,
        provider,
        phase: 'connecting',
        syncing: true
    });
    chrome.runtime.sendMessage({ action: 'cloud_connect', provider }, (state) => {
        button.disabled = false;
        button.innerText = originalText;
        updateCloudSyncUI(state);
        if (!state?.success) showToast('error', state?.error || 'Cloud connection failed.');
        else showToast('success', 'Device connected. Initial sync is continuing in the background.');
    });
}

if (btnCloudConnectMal) btnCloudConnectMal.addEventListener('click', () => connectCloudWith('mal', btnCloudConnectMal));
if (btnCloudConnectAniList) btnCloudConnectAniList.addEventListener('click', () => connectCloudWith('anilist', btnCloudConnectAniList));
if (btnCloudSyncNow) {
    btnCloudSyncNow.addEventListener('click', () => {
        btnCloudSyncNow.disabled = true;
        btnCloudSyncNow.innerText = 'Syncing...';
        chrome.runtime.sendMessage({ action: 'cloud_sync' }, (state) => {
            btnCloudSyncNow.disabled = false;
            btnCloudSyncNow.innerText = 'Sync Now';
            updateCloudSyncUI(state);
            if (!state?.success) showToast('error', state?.error || 'Cloud sync failed.');
            else showToast('success', state.source === 'server' ? 'Cloud data restored.' : 'Cloud data updated.');
        });
    });
}
if (btnCloudDisconnect) {
    btnCloudDisconnect.addEventListener('click', () => {
        chrome.runtime.sendMessage({ action: 'cloud_disconnect' }, (state) => {
            updateCloudSyncUI(state);
            if (!state?.success) showToast('error', state?.error || 'Cloud disconnect failed.');
            else showToast('success', 'This device was disconnected from cloud sync.');
        });
    });
}

fetchCloudStatus((state) => {
    if (!state?.connected || state.syncing) return;
    chrome.runtime.sendMessage({ action: 'cloud_sync' }, (refreshedState) => {
        if (refreshedState) updateCloudSyncUI(refreshedState);
    });
});

function getToastEntryName(title) {
    const cleanTitle = String(title || 'Entry').trim() || 'Entry';
    return cleanTitle.length > 34 ? `${cleanTitle.slice(0, 34).trim()}.....` : cleanTitle;
}

const FORCE_SYNC_ICON = `<svg aria-hidden="true" fill="none" viewBox="0 0 24 24">
    <path d="M20 11a8.1 8.1 0 0 0-15.5-2M4 5v4h4M4 13a8.1 8.1 0 0 0 15.5 2M20 19v-4h-4" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;
const FORCE_SYNC_CHECK_ICON = `<svg aria-hidden="true" fill="none" viewBox="0 0 24 24">
    <path d="M20 6 9 17l-5-5" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>
</svg>`;

function setSyncMode(mode) {
    chrome.storage.local.set({ sync_mode: mode }, () => {
        currentSavedMode = mode;
        const selectedRadio = document.querySelector(`input[name="sync-mode-radio"][value="${mode}"]`);
        if (selectedRadio) selectedRadio.checked = true;
        radioSaveBtns.forEach(b => b.classList.remove('show'));
    });
}

function autoSelectSyncModeFromConnections() {
    if (malConnectedGlobal && !alConnectedGlobal && currentSavedMode !== 'mal') {
        setSyncMode('mal');
    }
    if (alConnectedGlobal && !malConnectedGlobal && currentSavedMode !== 'anilist') {
        setSyncMode('anilist');
    }
}

// --- SYNC MODE RADIO LOGIC ---
let currentSavedMode = 'mal';
const syncModeRadios = document.querySelectorAll('input[name="sync-mode-radio"]');
const radioSaveBtns = document.querySelectorAll('.radio-save-btn');

chrome.storage.local.get(['sync_mode'], (data) => {
    if (data.sync_mode) {
        currentSavedMode = data.sync_mode;
        const savedRadio = document.querySelector(`input[name="sync-mode-radio"][value="${currentSavedMode}"]`);
        if (savedRadio) savedRadio.checked = true;
    }
});

syncModeRadios.forEach(radio => {
    radio.addEventListener('change', (e) => {
        const selectedMode = e.target.value;
        // Hide all save buttons initially
        radioSaveBtns.forEach(btn => btn.classList.remove('show'));

        // If the newly selected mode isn't the saved one, show its specific save button
        if (selectedMode !== currentSavedMode) {
            const targetBtn = document.querySelector(`.radio-save-btn[data-target="${selectedMode}"]`);
            if (targetBtn) targetBtn.classList.add('show');
        }
    });
});

radioSaveBtns.forEach(btn => {
    btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation(); // Prevents clicking the label text from double-firing

        const targetMode = e.target.getAttribute('data-target');
        chrome.storage.local.set({ sync_mode: targetMode }, () => {
            currentSavedMode = targetMode;
            btn.classList.remove('show');
        });
    });
});

btnOpenAccounts.addEventListener('click', () => {
    applyScreenState('settings');
    saveUIState('settings');
    maybeStartQuickStartTour('settings', 300);
    chrome.storage.local.get('visual_theme', (data) => {
        syncVtSwatchRing(data.visual_theme || 'default');
    });
    loadStatsSourcePreference();
});

btnSettingsBack.addEventListener('click', () => {
    applyScreenState('menu');
    saveUIState('menu');
    fetchAuthStates();
});

document.querySelectorAll('.vt-swatch').forEach((swatch) => {
    swatch.addEventListener('click', () => {
        setVisualTheme(swatch.dataset.vt || 'default');
    });
});

chrome.storage.local.get('visual_theme', (data) => {
    syncVtSwatchRing(data.visual_theme || 'default');
});

// ==========================================
// --- QUICK START GUIDED TOUR ---
// ==========================================
const QUICK_START_DEFAULT = true;
const quickStartOverlay = document.getElementById('quick-start-overlay');
const tourDimTop = document.getElementById('tour-dim-top');
const tourDimRight = document.getElementById('tour-dim-right');
const tourDimBottom = document.getElementById('tour-dim-bottom');
const tourDimLeft = document.getElementById('tour-dim-left');
const tourFocusRing = document.getElementById('tour-focus-ring');
const quickStartTooltip = document.getElementById('quick-start-tooltip');
const quickStartTitle = document.getElementById('quick-start-title');
const quickStartText = document.getElementById('quick-start-text');
const quickStartCount = document.getElementById('quick-start-count');
const quickStartNext = document.getElementById('quick-start-next');
const quickStartSkip = document.getElementById('quick-start-skip');
let quickStartIndex = 0;
let quickStartTarget = null;
let quickStartActive = false;
let quickStartTourName = 'menu';
let quickStartSteps = [];
let quickStartEnabled = QUICK_START_DEFAULT;
let quickStartRaf = null;
let quickStartRingAnimatingUntil = 0;
const QUICK_START_SPOTLIGHT_ANIMATION_MS = 3000;
const QUICK_START_TOUR_DELAY_MS = {
    search: 3000,
    modal: 900,
    settings: 900
};

const quickStartTours = {
    menu: [
        {
            target: '.toggle-container',
            title: 'Auto-Sync',
            text: 'Turn this on before watching. Then open a Crunchyroll episode and press play so CR Sync can detect the video.'
        },
        {
            target: '#btn-history',
            title: 'Sync Watch History',
            text: 'Scan your Crunchyroll history and sync watched progress to your selected tracking service.'
        },
        {
            target: '#btn-watchlist',
            title: 'Sync Watchlist',
            text: 'Scan your Crunchyroll watchlist and show the anime in the dashboard.'
        },
        {
            target: '#btn-add-entry',
            title: 'Add New Entry',
            text: 'Manually add an anime when it is missing or you want to manage it yourself.'
        },
        {
            target: '#btn-open-accounts',
            title: 'Accounts & Settings',
            text: 'Open this when you want to connect accounts or change extension behavior.'
        }
    ],
    settings: [
        {
            target: '#settings-mal-action',
            spotlight: (target) => target.closest('[style*="background: rgba(150,150,150,0.1)"]') || target,
            title: 'MyAnimeList',
            text: 'Log in or log out of MAL here.'
        },
        {
            target: '#settings-al-action',
            spotlight: (target) => target.closest('[style*="background: rgba(150,150,150,0.1)"]') || target,
            title: 'AniList',
            text: 'Log in or log out of AniList here.'
        },
        {
            target: '.sync-radio-input',
            title: 'Sync Destination',
            text: 'Choose whether updates go to MAL, AniList, or both. Press Save after changing it.'
        },
        {
            target: '#auto-completion-dropdown',
            spotlight: (target) => target.parentElement || target,
            title: 'Completion Rule',
            text: 'Choose when Auto-Sync should mark an episode as watched.'
        },
        {
            target: '#btn-export-memory',
            spotlight: (target) => target.closest('[style*="background: var(--card-bg)"]') || target,
            title: 'Backup Memory',
            text: 'Export your matched anime cache before reinstalling or moving browsers.'
        },
        {
            target: '#btn-import-memory',
            spotlight: (target) => target.closest('[style*="background: var(--card-bg)"]') || target,
            title: 'Restore Memory',
            text: 'Import a saved memory backup.'
        }
    ],
    dashboard: [
        {
            target: () => document.querySelector('#sync-feed .anime-pill'),
            title: 'Anime Row',
            text: 'Click an anime row to open details, edit progress, set status, rate it, or fix the match.'
        },
        {
            target: '#pill-filter',
            title: 'Feed Filters',
            text: 'Filter the dashboard by all items, new episodes, or completed entries.'
        }
    ],
    modal: [
        {
            target: '#modal-eps-input',
            spotlight: (target) => target.closest('.controls-header-row > div') || target.closest('.ep-edit-container') || target,
            title: 'Episode Progress',
            text: 'Change the watched episode count here, then press Save when it appears.'
        },
        {
            target: '#btn-status-toggle',
            spotlight: (target) => target.closest('.controls-header-row > div') || target,
            title: 'Watch Status',
            text: 'Open this to change Watching, Completed, On Hold, Dropped, or Plan to Watch.'
        },
        {
            target: '.menu-tooltip',
            spotlight: (target) => target.closest('.controls-header-row > div') || target,
            title: 'Rating',
            text: 'Open the rating wheel to score the anime from 1 to 10.'
        },
        {
            target: '#btn-fix-match',
            title: 'Fix Match',
            text: 'Use this if the anime matched incorrectly or you want to search manually.'
        },
        {
            target: '#modal-delete-entry',
            title: 'Remove Entry',
            text: 'Remove this anime from local memory and your selected account when needed.'
        }
    ],
    search: [
        {
            target: '#override-search-title',
            spotlight: (target) => target.closest('.input-group') || target,
            title: 'Search by Title',
            text: 'Type an anime title and press the search button or Enter.'
        },
        {
            target: '#override-search-id',
            spotlight: (target) => target.closest('.input-group') || target,
            title: 'Search by ID',
            text: 'Use a MAL or AniList ID when title search gives the wrong result.'
        },
        {
            target: '#override-results',
            title: 'Pick a Result',
            text: 'Click the best matching result to link it to the current entry.'
        }
    ]
};

function getQuickStartTarget(step) {
    return typeof step.target === 'function' ? step.target() : document.querySelector(step.target);
}

function getQuickStartSpotlightTarget(step, target) {
    if (!step.spotlight) return target;
    if (typeof step.spotlight === 'function') return step.spotlight(target) || target;
    return document.querySelector(step.spotlight) || target;
}

function positionQuickStartTooltip(target) {
    if (!target || !quickStartTooltip) return;

    const containerRect = appContainer.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    const tooltipRect = quickStartTooltip.getBoundingClientRect();
    const gap = 10;
    let left = targetRect.left - containerRect.left;
    let top = targetRect.bottom - containerRect.top + gap;

    if (left + tooltipRect.width > containerRect.width - 10) {
        left = containerRect.width - tooltipRect.width - 10;
    }
    if (left < 10) left = 10;

    if (top + tooltipRect.height > containerRect.height - 10) {
        top = targetRect.top - containerRect.top - tooltipRect.height - gap;
    }
    if (top < 10) top = 10;

    quickStartTooltip.style.left = `${left}px`;
    quickStartTooltip.style.top = `${top}px`;
}

function getQuickStartRect(target) {
    if (!target || !quickStartOverlay) return;

    const containerRect = appContainer.getBoundingClientRect();
    const targetRect = target.getBoundingClientRect();
    const pad = 7;
    return {
        containerRect,
        left: Math.max(0, targetRect.left - containerRect.left - pad),
        top: Math.max(0, targetRect.top - containerRect.top - pad),
        right: Math.min(containerRect.width, targetRect.right - containerRect.left + pad),
        bottom: Math.min(containerRect.height, targetRect.bottom - containerRect.top + pad)
    };
}

function applyQuickStartRect(rect, ringRect = rect) {
    const { containerRect, left, top, right, bottom } = rect;
    const clampedLeft = Math.max(0, left);
    const clampedTop = Math.max(0, top);
    const clampedRight = Math.min(containerRect.width, right);
    const clampedBottom = Math.min(containerRect.height, bottom);

    tourDimTop.style.cssText = `left:0; top:0; width:100%; height:${clampedTop}px;`;
    tourDimRight.style.cssText = `left:${clampedRight}px; top:${clampedTop}px; width:${Math.max(0, containerRect.width - clampedRight)}px; height:${Math.max(0, clampedBottom - clampedTop)}px;`;
    tourDimBottom.style.cssText = `left:0; top:${clampedBottom}px; width:100%; height:${Math.max(0, containerRect.height - clampedBottom)}px;`;
    tourDimLeft.style.cssText = `left:0; top:${clampedTop}px; width:${clampedLeft}px; height:${Math.max(0, clampedBottom - clampedTop)}px;`;

    if (!tourFocusRing) return;

    const ringWidth = Math.max(0, ringRect.right - ringRect.left);
    const ringHeight = Math.max(0, ringRect.bottom - ringRect.top);
    const ringRadius = Math.min(16, Math.max(8, Math.min(ringWidth, ringHeight) / 3));

    tourFocusRing.style.left = `${ringRect.left}px`;
    tourFocusRing.style.top = `${ringRect.top}px`;
    tourFocusRing.style.width = `${ringWidth}px`;
    tourFocusRing.style.height = `${ringHeight}px`;
    tourFocusRing.style.borderRadius = `${ringRadius}px`;
}

function positionQuickStartSpotlight(target, animateRing = false) {
    const rect = getQuickStartRect(target);
    if (!rect) return;
    const { containerRect, left, top, right, bottom } = rect;

    if (!tourFocusRing) return;

    const finalWidth = Math.max(0, right - left);
    const finalHeight = Math.max(0, bottom - top);

    if (animateRing) {
        quickStartRingAnimatingUntil = Date.now() + QUICK_START_SPOTLIGHT_ANIMATION_MS + 120;
        const centerX = left + finalWidth / 2;
        const centerY = top + finalHeight / 2;
        const startWidth = Math.min(containerRect.width * 1.25, finalWidth * 1.45 + 56);
        const startHeight = Math.min(containerRect.height * 1.15, finalHeight * 2.15 + 56);
        const startRect = {
            containerRect,
            left: centerX - startWidth / 2,
            top: centerY - startHeight / 2,
            right: centerX + startWidth / 2,
            bottom: centerY + startHeight / 2
        };

        [tourDimTop, tourDimRight, tourDimBottom, tourDimLeft].forEach((el) => el.classList.remove('animating'));
        tourFocusRing.classList.remove('animating');
        tourFocusRing.classList.add('active');
        applyQuickStartRect(startRect, rect);
        void tourDimTop.offsetWidth;
        [tourDimTop, tourDimRight, tourDimBottom, tourDimLeft].forEach((el) => el.classList.add('animating'));
        requestAnimationFrame(() => {
            applyQuickStartRect(rect, rect);
        });
        return;
    }

    [tourDimTop, tourDimRight, tourDimBottom, tourDimLeft].forEach((el) => el.classList.remove('animating'));
    tourFocusRing.classList.remove('animating');
    tourFocusRing.classList.add('active');
    applyQuickStartRect(rect, rect);
}

function updateQuickStartPosition() {
    if (!quickStartActive || !quickStartTarget) return;
    positionQuickStartSpotlight(quickStartTarget);
    positionQuickStartTooltip(quickStartTarget);
}

function scheduleQuickStartPositionUpdate() {
    if (!quickStartActive || quickStartRaf) return;
    if (Date.now() < quickStartRingAnimatingUntil) return;
    quickStartRaf = requestAnimationFrame(() => {
        quickStartRaf = null;
        updateQuickStartPosition();
    });
}

function clearQuickStartSpotlight() {
    if (tourFocusRing) {
        tourFocusRing.classList.remove('active', 'animating');
        tourFocusRing.removeAttribute('style');
    }
    [tourDimTop, tourDimRight, tourDimBottom, tourDimLeft].forEach((el) => {
        el.classList.remove('animating');
        el.removeAttribute('style');
    });
    quickStartTarget = null;
}

function renderQuickStartStep() {
    if (!quickStartActive) return;

    clearQuickStartSpotlight();
    const step = quickStartSteps[quickStartIndex];
    const target = getQuickStartTarget(step);

    if (!target) {
        finishQuickStart(false);
        return;
    }

    quickStartTarget = getQuickStartSpotlightTarget(step, target);
    quickStartTarget.scrollIntoView({ block: 'center', inline: 'nearest' });
    quickStartOverlay.classList.add('active');
    quickStartTooltip.classList.add('active');
    quickStartTitle.innerText = step.title;
    quickStartText.innerText = step.text;
    quickStartCount.innerText = `${quickStartIndex + 1}/${quickStartSteps.length}`;
    quickStartNext.innerText = quickStartIndex === quickStartSteps.length - 1 ? 'Done' : 'Next';

    requestAnimationFrame(() => {
        positionQuickStartSpotlight(quickStartTarget, true);
        positionQuickStartTooltip(quickStartTarget);
    });
    setTimeout(updateQuickStartPosition, QUICK_START_SPOTLIGHT_ANIMATION_MS + 160);
}

function finishQuickStart(markSeen = true) {
    quickStartActive = false;
    appContainer.classList.remove('tour-scroll-lock');
    clearQuickStartSpotlight();
    quickStartOverlay.classList.remove('active');
    quickStartTooltip.classList.remove('active');
    if (markSeen) chrome.storage.local.set({ [`quickStartSeen_${quickStartTourName}`]: true });
}

function startQuickStartTour(tourName = 'menu', force = false) {
    if (!quickStartOverlay || !quickStartTooltip) return;
    if (!quickStartEnabled && !force) return;
    const steps = quickStartTours[tourName] || [];
    if (steps.length === 0) return;

    chrome.storage.local.get([`quickStartSeen_${tourName}`], (data) => {
        if (data[`quickStartSeen_${tourName}`] && !force) return;
        quickStartTourName = tourName;
        quickStartSteps = steps;
        quickStartActive = true;
        quickStartIndex = 0;
        appContainer.classList.add('tour-scroll-lock');
        renderQuickStartStep();
    });
}

quickStartNext.addEventListener('click', () => {
    if (quickStartIndex >= quickStartSteps.length - 1) {
        finishQuickStart(true);
        return;
    }
    quickStartIndex++;
    renderQuickStartStep();
});

quickStartSkip.addEventListener('click', () => finishQuickStart(true));
window.addEventListener('resize', () => {
    scheduleQuickStartPositionUpdate();
});
document.addEventListener('scroll', scheduleQuickStartPositionUpdate, true);
function blockQuickStartScroll(e) {
    if (!quickStartActive) return;
    if (quickStartTooltip && quickStartTooltip.contains(e.target)) return;
    e.preventDefault();
    e.stopPropagation();
}
document.addEventListener('wheel', blockQuickStartScroll, { capture: true, passive: false });
document.addEventListener('touchmove', blockQuickStartScroll, { capture: true, passive: false });
new MutationObserver(scheduleQuickStartPositionUpdate).observe(appContainer, {
    attributes: true,
    childList: true,
    subtree: true
});

function maybeStartQuickStartTour(tourName, delay = 250) {
    const bufferedDelay = Math.max(delay, QUICK_START_TOUR_DELAY_MS[tourName] || 0);
    setTimeout(() => startQuickStartTour(tourName), bufferedDelay);
}

chrome.storage.local.get(['quickStart', 'quickStartSeen'], (data) => {
    quickStartEnabled = data.quickStart !== undefined ? data.quickStart : QUICK_START_DEFAULT;
    if (data.quickStartSeen) {
        chrome.storage.local.set({ quickStartSeen_menu: true });
        chrome.storage.local.remove('quickStartSeen');
    }
    if (quickStartEnabled && !data.quickStartSeen) {
        maybeStartQuickStartTour('menu', 450);
    }
});

settingsMalAction.addEventListener('click', () => {
    if (malConnectedGlobal) {
        chrome.runtime.sendMessage({ action: "logout_mal" }, () => fetchAuthStates());
    } else {
        settingsMalAction.innerText = "...";
        chrome.runtime.sendMessage({ action: "authenticate_mal" }, (res) => {
            fetchAuthStates(() => {
                autoSelectSyncModeFromConnections();
                if (!res || !res.success) settingsMalAction.innerText = "Login";
            });
        });
    }
});

settingsAlAction.addEventListener('click', () => {
    if (alConnectedGlobal) {
        chrome.runtime.sendMessage({ action: "logout_anilist" }, () => fetchAuthStates());
    } else {
        settingsAlAction.innerText = "...";
        chrome.runtime.sendMessage({ action: "authenticate_anilist" }, (res) => {
            fetchAuthStates(() => {
                autoSelectSyncModeFromConnections();
                if (!res || !res.success) settingsAlAction.innerText = "Login";
            });
        });
    }
});

fetchAuthStates();
loadStatsSourcePreference();

if (autoCompletionDropdown && autoCompletionTrigger) {
    const setThresholdDropdownOpen = (isOpen) => {
        autoCompletionDropdown.classList.toggle('open', isOpen);
        autoCompletionTrigger.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    };

    autoCompletionTrigger.addEventListener('click', () => {
        const willOpen = !autoCompletionDropdown.classList.contains('open');
        setThresholdDropdownOpen(willOpen);
    });

    autoCompletionOptions.forEach((opt) => {
        opt.addEventListener('click', () => {
            const next = parseInt(opt.dataset.value, 10);
            if (!Number.isFinite(next)) return;
            applyAutoCompletionUI(next);
            setThresholdDropdownOpen(false);
            chrome.storage.local.set({ auto_completion_threshold: next }, () => {
                showToast('success', `Auto completion set to ${next === 0 ? 'Instant' : `${next}%`}.`);
            });
        });
    });

    document.addEventListener('click', (e) => {
        if (!autoCompletionDropdown.contains(e.target)) {
            setThresholdDropdownOpen(false);
        }
    });
}

if (newEpisodeAlertDropdown && newEpisodeAlertTrigger) {
    const setNewEpisodeDropdownOpen = (isOpen) => {
        newEpisodeAlertDropdown.classList.toggle('open', isOpen);
        newEpisodeAlertTrigger.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    };

    newEpisodeAlertTrigger.addEventListener('click', () => {
        const willOpen = !newEpisodeAlertDropdown.classList.contains('open');
        setNewEpisodeDropdownOpen(willOpen);
    });

    newEpisodeAlertOptions.forEach((opt) => {
        opt.addEventListener('click', () => {
            const next = opt.dataset.value === 'crunchyroll' ? 'crunchyroll' : 'japanese';
            applyNewEpisodeAlertUI(next);
            setNewEpisodeDropdownOpen(false);
            chrome.storage.local.set({ new_episode_alert_source: next }, () => {
                showToast('success', `New episode alert set to ${getNewEpisodeAlertLabel(next)}.`);
            });
        });
    });

    document.addEventListener('click', (e) => {
        if (!newEpisodeAlertDropdown.contains(e.target)) {
            setNewEpisodeDropdownOpen(false);
        }
    });
}

if (statsSourceDropdown && statsSourceTrigger) {
    const setStatsSourceDropdownOpen = (isOpen) => {
        statsSourceDropdown.classList.toggle('open', isOpen);
        statsSourceTrigger.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    };

    statsSourceTrigger.addEventListener('click', () => {
        const willOpen = !statsSourceDropdown.classList.contains('open');
        setStatsSourceDropdownOpen(willOpen);
    });

    statsSourceOptions.forEach((opt) => {
        opt.addEventListener('click', () => {
            const next = opt.dataset.value === 'mal' ? 'mal' : 'anilist';
            saveStatsSourcePreference(next);
            setStatsSourceDropdownOpen(false);
        });
    });

    document.addEventListener('click', (e) => {
        if (!statsSourceDropdown.contains(e.target)) {
            setStatsSourceDropdownOpen(false);
        }
    });
}

function getAuditTypeStyle(type) {
    if (type === 'success') return { color: 'var(--success)', label: 'OK' };
    if (type === 'error') return { color: 'var(--danger)', label: 'FAIL' };
    if (type === 'warning') return { color: '#e6c200', label: 'WARN' };
    return { color: 'var(--cr-orange)', label: 'INFO' };
}

function formatAuditTime(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function isCloudAuditEntry(entry = {}) {
    const haystack = `${entry.action || ''} ${entry.target || ''} ${entry.title || ''} ${entry.details || ''} ${entry.error || ''}`.toLowerCase();
    return haystack.includes('cloud');
}

function getAuditRowHtml(entry) {
    const style = getAuditTypeStyle(entry.type);
    const details = entry.details ? `<div style="font-size: 11px; color: var(--text-muted); margin-top: 3px;">${escapeHtml(entry.details)}</div>` : '';
    const error = entry.error ? `<div style="font-size: 10.5px; color: var(--danger); margin-top: 3px;">${escapeHtml(entry.error)}</div>` : '';
    return `
        <div style="background: rgba(150,150,150,0.08); border: 1px solid var(--border-color); border-radius: 8px; padding: 9px;">
            <div style="display: flex; justify-content: space-between; gap: 8px; align-items: flex-start;">
                <div style="min-width: 0;">
                    <div style="font-size: 12px; font-weight: 800; color: var(--text-main); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">${escapeHtml(entry.title || 'Unknown title')}</div>
                    <div style="font-size: 11px; color: var(--text-muted); margin-top: 3px;">${escapeHtml(entry.action || 'Activity')} · ${escapeHtml(entry.target || 'Local')}</div>
                </div>
                <div style="text-align: right; flex-shrink: 0;">
                    <div style="font-size: 10px; font-weight: 900; color: ${style.color};">${style.label}</div>
                    <div style="font-size: 10px; color: var(--text-muted); margin-top: 3px;">${escapeHtml(formatAuditTime(entry.at))}</div>
                </div>
            </div>
            ${details}
            ${error}
        </div>
    `;
}

function renderAuditLog(entries = []) {
    if (!auditLogLatest || !auditLogList || !auditLogSummary) return;
    const rows = Array.isArray(entries) ? entries.filter((entry) => !isCloudAuditEntry(entry)) : [];
    const hiddenCount = Math.max(0, rows.length - 1);
    auditLogSummary.innerText = rows.length
        ? `Latest shown${hiddenCount ? ` · ${hiddenCount} more` : ''}`
        : 'No activity recorded yet';

    if (btnToggleAuditLog) {
        btnToggleAuditLog.style.display = hiddenCount ? 'flex' : 'none';
        btnToggleAuditLog.innerText = auditLogExpanded ? 'Hide' : 'Show';
        btnToggleAuditLog.title = auditLogExpanded ? 'Hide full activity log' : 'Show full activity log';
        btnToggleAuditLog.setAttribute('aria-expanded', auditLogExpanded ? 'true' : 'false');
    }

    if (!rows.length) {
        auditLogLatest.innerHTML = `
            <div style="font-size: 11px; color: var(--text-muted); padding: 10px; border: 1px dashed var(--border-color); border-radius: 8px; text-align: center;">
                Sync, edit, or cloud actions will appear here.
            </div>
        `;
        auditLogList.classList.remove('expanded');
        auditLogList.innerHTML = '';
        return;
    }

    auditLogLatest.innerHTML = getAuditRowHtml(rows[0]);
    auditLogList.innerHTML = hiddenCount ? rows.slice(1, 50).map(getAuditRowHtml).join('') : '';
    auditLogList.classList.toggle('expanded', auditLogExpanded && hiddenCount > 0);
}

function refreshAuditLog() {
    chrome.storage.local.get('auditLog', (data) => renderAuditLog(data.auditLog || []));
}

function downloadJson(filename, payload) {
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 500);
}

function addPopupAuditLogEntry(entry) {
    if (isCloudAuditEntry(entry)) return;
    chrome.storage.local.get('auditLog', (data) => {
        const current = Array.isArray(data.auditLog) ? data.auditLog : [];
        const nextEntry = {
            id: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
            at: new Date().toISOString(),
            type: entry.type || 'info',
            action: entry.action || 'Activity',
            target: entry.target || 'Local',
            title: entry.title || 'Extension data',
            details: entry.details || '',
            error: entry.error || ''
        };
        chrome.storage.local.set({ auditLog: [nextEntry, ...current].slice(0, 50) });
    });
}

refreshAuditLog();

chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === 'local') {
        if (changes.auditLog) {
            renderAuditLog(changes.auditLog.newValue || []);
        }
        if (changes.mal_access_token || changes.anilist_access_token || changes.mal_username || changes.anilist_username) {
            fetchAuthStates();
        }
    }
});

if (btnToggleAuditLog) {
    btnToggleAuditLog.addEventListener('click', () => {
        auditLogExpanded = !auditLogExpanded;
        refreshAuditLog();
    });
}

if (btnExportMemory) {
    btnExportMemory.addEventListener('click', () => {
        chrome.storage.local.get(['syncMemory'], (data) => {
            const payload = {
                exportedAt: new Date().toISOString(),
                syncMemory: data.syncMemory || {}
            };
            downloadJson(`cr-sync-memory-${new Date().toISOString().slice(0, 10)}.json`, payload);
            addPopupAuditLogEntry({
                type: 'info',
                action: 'Memory exported',
                target: 'Local',
                title: 'Sync memory backup',
                details: `${Object.keys(payload.syncMemory || {}).length} entries`
            });
            showToast('success', 'Sync memory exported.');
        });
    });
}

if (btnClearAuditLog) {
    btnClearAuditLog.addEventListener('click', () => {
        chrome.storage.local.set({ auditLog: [] }, () => {
            auditLogExpanded = false;
            renderAuditLog([]);
            showToast('success', 'Activity log cleared.');
        });
    });
}

if (btnImportMemory && importMemoryFile) {
    btnImportMemory.addEventListener('click', () => importMemoryFile.click());

    importMemoryFile.addEventListener('change', () => {
        const file = importMemoryFile.files && importMemoryFile.files[0];
        if (!file) return;

        const reader = new FileReader();
        reader.onload = () => {
            try {
                const raw = JSON.parse(reader.result);
                const importedMemory = raw && typeof raw === 'object'
                    ? (raw.syncMemory && typeof raw.syncMemory === 'object' ? raw.syncMemory : raw)
                    : null;

                if (!importedMemory || typeof importedMemory !== 'object' || Array.isArray(importedMemory)) {
                    throw new Error('Invalid format');
                }

                chrome.storage.local.set({ syncMemory: importedMemory }, () => {
                    addPopupAuditLogEntry({
                        type: 'warning',
                        action: 'Memory imported',
                        target: 'Local',
                        title: file.name || 'Sync memory backup',
                        details: `${Object.keys(importedMemory || {}).length} entries`
                    });
                    showToast('success', 'Sync memory imported successfully.');
                });
            } catch (e) {
                showToast('error', 'Import failed: invalid JSON file.');
            } finally {
                importMemoryFile.value = '';
            }
        };
        reader.onerror = () => {
            showToast('error', 'Import failed: unable to read file.');
            importMemoryFile.value = '';
        };
        reader.readAsText(file);
    });
}

if (btnClearData) {
    btnClearData.addEventListener('click', () => {
        if (clearDataConfirmDialog) clearDataConfirmDialog.style.display = 'flex';
        if (settingsScrollArea) settingsScrollArea.style.overflow = 'hidden';
        else if (screenSettings) screenSettings.style.overflow = 'hidden';
    });
}

if (btnClearDataNo) {
    btnClearDataNo.addEventListener('click', () => {
        if (clearDataConfirmDialog) clearDataConfirmDialog.style.display = 'none';
        if (settingsScrollArea) settingsScrollArea.style.overflowY = 'auto';
        else if (screenSettings) screenSettings.style.overflowY = 'auto';
    });
}


if (btnClearDataYes) {
    btnClearDataYes.addEventListener('click', () => {
        btnClearDataYes.innerText = 'Clearing...';
        addPopupAuditLogEntry({
            type: 'warning',
            action: 'Clear data requested',
            target: 'Local',
            title: 'Extension data',
            details: 'Local cache clearing started'
        });
        chrome.runtime.sendMessage({ action: "clear_all_data" }, () => {
            window.close();
        });
    });
}

function showDashboard() {
    dashboardIsProcessing = true;
    applyScreenState('dashboard');
    saveUIState('dashboard');

    uiTotal.innerText = "0"; uiSuccess.innerText = "0"; uiFailed.innerText = "0";
    syncCounterClickState();
    setCompletedResultFilter(null);
    processingUI.style.display = 'none';
    syncStatusBox.style.display = 'flex';
    syncLoader.style.display = 'block';
    syncIcon.style.display = 'none';
}

function transitionToFeed() {
    if (!firstPillShown && !isCheckmarkPhase) {
        firstPillShown = true;
        syncStatusBox.style.display = 'none';
        processingUI.style.display = 'flex';
        requestAnimationFrame(animatePendingPillDrops);
    }
}

function getUpcomingAnimeSeason(date = new Date()) {
    const month = date.getMonth();
    const year = date.getFullYear();
    if (month === 11) return { season: 'WINTER', label: 'Winter', year: year + 1 };
    if (month <= 1) return { season: 'WINTER', label: 'Winter', year };
    if (month >= 2 && month <= 4) return { season: 'SPRING', label: 'Spring', year };
    if (month >= 5 && month <= 7) return { season: 'SUMMER', label: 'Summer', year };
    return { season: 'FALL', label: 'Fall', year };
}

function getMediaStartTimestamp(media) {
    const airingAt = Number(media?.nextAiringEpisode?.airingAt);
    if (Number.isFinite(airingAt) && airingAt > 0) return airingAt;
    const date = media?.startDate || {};
    if (!date.year || !date.month || !date.day) return null;
    return Math.floor(new Date(date.year, date.month - 1, date.day, 0, 0, 0).getTime() / 1000);
}

function formatSeasonalDate(value) {
    const seconds = Number(value);
    if (!Number.isFinite(seconds) || seconds <= 0) return 'Date TBA';
    return new Date(seconds * 1000).toLocaleString('en-US', {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit'
    });
}

function formatSeasonalCountdown(value, nowMs = Date.now()) {
    const seconds = Number(value);
    if (!Number.isFinite(seconds) || seconds <= 0) return 'Schedule pending';
    const diff = (seconds * 1000) - nowMs;
    if (diff <= 0) return 'Airing Now!';
    const totalSeconds = Math.floor(diff / 1000);
    const days = Math.floor(totalSeconds / 86400);
    const hours = Math.floor((totalSeconds % 86400) / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const secs = totalSeconds % 60;
    return `Airing in ${days}d ${hours}h ${minutes}m ${secs}s`;
}

function formatSeasonalCountdownCompact(value, nowMs = Date.now()) {
    const seconds = Number(value);
    if (!Number.isFinite(seconds) || seconds <= 0) return 'TBA';
    const diff = (seconds * 1000) - nowMs;
    if (diff <= 0) return '0d 0h 0m 0s';
    const totalSeconds = Math.floor(diff / 1000);
    const days = Math.floor(totalSeconds / 86400);
    const hours = Math.floor((totalSeconds % 86400) / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const secs = totalSeconds % 60;
    return `${days}d ${hours}h ${minutes}m ${secs}s`;
}

function formatSeasonalGroupDate(value) {
    const seconds = Number(value);
    if (!Number.isFinite(seconds) || seconds <= 0) return 'Date TBA';
    return new Date(seconds * 1000).toLocaleDateString('en-US', {
        weekday: 'long',
        month: 'long',
        day: 'numeric'
    });
}

const SEASONAL_PLATFORM_META = [
    { key: 'crunchyroll', match: /crunchyroll/i, icon: 'icons/Crunchyroll-Logo.wine.svg', short: 'CR', name: 'Crunchyroll' },
    { key: 'netflix', match: /netflix/i, icon: 'icons/netflix-logo-icon.svg', short: 'N', name: 'Netflix' },
    { key: 'hulu', match: /hulu/i, icon: 'icons/Hulu_logo_(2018).svg', short: 'H', name: 'Hulu' },
    { key: 'hidive', match: /hidive/i, icon: 'icons/Hidive-Logo.svg', short: 'HD', name: 'HIDIVE' },
    { key: 'disney', match: /disney|hotstar/i, icon: 'icons/Disney+_logo.svg', short: 'D+', name: 'Disney+' },
    { key: 'prime', match: /prime video|amazon/i, icon: 'icons/amazon-prime-video-1.svg', short: 'PV', name: 'Prime Video' },
    { key: 'youtube', match: /youtube/i, icon: 'icons/youtube-icon.svg', short: 'YT', name: 'YouTube' },
    { key: 'bilibili', match: /bilibili/i, icon: 'icons/bilibili.svg', short: 'BL', name: 'Bilibili' },
    { key: 'abema', match: /abema/i, icon: 'icons/abema-tv-seeklogo.svg', short: 'AB', name: 'ABEMA' },
    { key: 'apple-tv', match: /apple tv|appletv/i, icon: 'icons/apple-tv.svg', short: 'AT', name: 'Apple TV' },
    { key: 'tubi', match: /tubi/i, icon: 'icons/icons8-tubi.svg', short: 'TB', name: 'Tubi' },
    { key: 'peacock', match: /peacock/i, icon: 'icons/peacock-seeklogo.png', short: 'PK', name: 'Peacock' },
    { key: 'max', match: /\bmax\b|hbo max/i, icon: 'icons/HBO_Max_(2025).svg', short: 'MX', name: 'Max' },
    { key: 'iqiyi', match: /iqiyi|iq\.com/i, icon: 'icons/IQ.svg', short: 'IQ', name: 'iQIYI' },
    { key: 'tencent', match: /tencent|wetv/i, icon: 'icons/tencent-video-icon-seeklogo.svg', short: 'TC', name: 'Tencent Video' },
    { key: 'oceanveil', match: /oceanveil|ocean\s*veil|ocen\s*veil/i, icon: 'icons/Ocen-Veil.svg', short: 'OV', name: 'OceanVeil' }
];

function getPlatformMeta(value) {
    const text = String(value || '');
    return SEASONAL_PLATFORM_META.find((meta) => meta.match.test(text)) || {
        key: 'default',
        icon: '',
        short: text.trim().slice(0, 2).toUpperCase() || '?',
        name: text.trim() || 'Streaming'
    };
}

function getSeasonalStreamingPlatforms(media) {
    const seen = new Set();
    return (media?.externalLinks || [])
        .filter((link) => /streaming/i.test(String(link?.type || '')) || SEASONAL_PLATFORM_META.some((meta) => meta.match.test(`${link?.site || ''} ${link?.url || ''}`)))
        .map((link) => {
            const meta = getPlatformMeta(`${link?.site || ''} ${link?.url || ''}`);
            return { ...meta, url: link?.url || '', site: link?.site || meta.name };
        })
        .filter((platform) => {
            if (seen.has(platform.key)) return false;
            seen.add(platform.key);
            return true;
        })
        .slice(0, 5);
}

function renderPlatformIcon(platform, withName = false) {
    let icon;
    if (platform.key === 'hidive') {
        const svgMarkup = `<svg class="seasonal-platform-icon-svg hidive-svg-icon" viewBox="0 345 940 285" xmlns="http://www.w3.org/2000/svg"><defs><style>.cls-hidive-blue { fill: #47aeef; stroke-width: 0px; } .cls-hidive-hi { fill: var(--hidive-hi-color, #000000); stroke-width: 0px; }</style></defs><path class="cls-hidive-blue" d="M499.49,591.62v-212.88h41.56v212.88h-41.56Z"/><path class="cls-hidive-blue" d="M419.6,378.74h-112.92v212.88h112.92c22.7,0,41.1-18.4,41.1-41.1v-130.69c0-22.7-18.4-41.1-41.1-41.1ZM423.62,535.67c0,10.42-8.45,18.88-18.88,18.88h-56.43v-138.73h56.43c10.42,0,18.88,8.45,18.88,18.88v100.98Z"/><path class="cls-hidive-hi" d="M226.32,591.62v-212.88h41.56v212.88h-41.56Z"/><path class="cls-hidive-hi" d="M145.97,378.74v87.64h-70.9v-87.64h-.46c-22.7,0-41.1,18.4-41.1,41.1v171.79h41.56v-88.17h70.9v88.17h41.56v-212.88h-41.56Z"/><path class="cls-hidive-blue" d="M904.62,503.45v-37.08h-99.54v-50.56l99.34.03c-2.01-20.83-19.55-37.11-40.9-37.11h-100v212.88h141.1v-37.08h-99.54v-51.1h99.54Z"/><path class="cls-hidive-blue" d="M723.27,378.74c-17.87.36-32.93,12.13-38.22,28.32l-32.8,99.79-32.8-99.79c-5.29-16.18-20.35-27.96-38.22-28.32h-14.83l69.95,212.88h31.78l69.95-212.88h-14.83Z"/><path class="cls-hidive-blue" d="M904.65,379.6c0-1.54.29-2.98.88-4.32.59-1.35,1.39-2.52,2.39-3.53,1.01-1.01,2.18-1.81,3.53-2.39,1.35-.59,2.79-.88,4.32-.88s2.98.29,4.32.88c1.35.59,2.52,1.39,3.53,2.39,1.01,1.01,1.81,2.18,2.39,3.53.59,1.35.88,2.79.88,4.32s-.29,2.98-.88,4.32c-.59,1.35-1.39,2.52-2.39,3.53-1.01,1.01-2.18,1.81-3.53,2.39-1.35.59-2.79.88-4.32.88s-2.98-.29-4.32-.88c-1.35-.59-2.52-1.39-3.53-2.39-1.01-1.01-1.81-2.18-2.39-3.53-.59-1.35-.88-2.79-.88-4.32ZM906.62,379.6c0,1.26.24,2.44.72,3.56.48,1.12,1.13,2.09,1.96,2.92.83.83,1.8,1.48,2.92,1.96,1.12.48,2.3.72,3.56.72s2.44-.24,3.56-.72c1.12-.48,2.09-1.13,2.92-1.96.83-.83,1.48-1.8,1.96-2.92.48-1.12.72-2.3.72-3.56s-.24-2.44-.72-3.56c-.48-1.12-1.13-2.09-1.96-2.92-.83-.83-1.8-1.48-2.92-1.96-1.12-.48-2.3-.72-3.56-.72s-2.44.24-3.56.72c-1.12.48-2.09,1.13-2.92,1.96-.83.83-1.48,1.8-1.96,2.92-.48,1.12-.72,2.3-.72,3.56ZM911.5,373.16h4.91c1.54,0,2.67.33,3.4.99.73.66,1.09,1.61,1.09,2.84,0,1.12-.29,1.96-.86,2.51-.57.56-1.29.89-2.16.99l3.29,5.39h-2.45l-3.17-5.21h-1.71v5.21h-2.33v-12.72ZM913.83,378.7h1.71c.36,0,.72-.01,1.08-.04.36-.03.68-.1.97-.22.29-.12.52-.3.7-.54.18-.24.27-.57.27-.99s-.09-.75-.27-.99c-.18-.24-.41-.42-.7-.54-.29-.12-.61-.19-.97-.21-.36-.02-.72-.03-1.08-.03h-1.71v3.56Z"/></svg>`;
        icon = `<span class="seasonal-platform-icon seasonal-platform-hidive" title="HIDIVE">${svgMarkup}</span>`;
    } else if (platform.key === 'prime') {
        const svgMarkup = `<svg class="seasonal-platform-icon-svg prime-video-svg-icon" viewBox="0 -.1 800.3 246.4" xmlns="http://www.w3.org/2000/svg"><defs><style>.prime-video-blue{fill:#00a8e1}.prime-video-text{fill:var(--prime-video-text-color,#232f3e)}.prime-video-highlight{fill:#d1effa}</style></defs><path d="m396.5 246.3v-.4c.4-.5 1.1-.8 1.7-.7 2.9-.1 5.7-.1 8.6 0 .6 0 1.3.2 1.7.7v.4z" class="prime-video-highlight"/><path d="m408.5 245.9c-4-.1-8-.1-12 0-5.5-.3-11-.5-16.5-.9-14.6-1.1-29.1-3.3-43.3-6.6-49.1-11.4-92.2-34.3-129.8-67.6-3.5-3.1-6.8-6.3-10.2-9.5-.8-.7-1.5-1.7-1.9-2.7-.6-1.4-.3-2.9.7-4s2.6-1.5 4-.9c.9.4 1.8.8 2.6 1.3 35.9 22.2 75.1 38.4 116.2 48 13.8 3.2 27.7 5.7 41.7 7.5 20.1 2.5 40.4 3.4 60.6 2.7 10.9-.3 21.7-1.3 32.5-2.7 25.2-3.2 50.1-8.9 74.2-16.9 12.7-4.2 25.1-9 37.2-14.6 1.8-1 4-1.3 6-.8 3.3.8 5.3 4.2 4.5 7.5-.1.4-.3.9-.5 1.3-.8 1.5-1.9 2.8-3.3 3.8-11.5 9-23.9 16.9-37 23.5-24.7 12.5-51.1 21.4-78.3 26.5-15.7 2.8-31.5 4.5-47.4 5.1zm-148.1-202.7c2.5-1.5 5.1-3.1 7.8-4.5 7-3.6 14.8-5.4 22.7-5 5.7.3 10.9 1.9 14.9 6.1 3.8 3.9 5.2 8.7 5.6 13.9.1 1.1.1 2.2.1 3.4v51.8c0 4.5-.6 5.1-5.1 5.1h-12.2c-.8 0-1.6 0-2.4-.1-1.2-.1-2.2-1.1-2.4-2.3-.2-1.1-.2-2.2-.2-3.3v-46.3c.1-1.9-.1-3.7-.6-5.5-.8-3.1-3.6-5.3-6.8-5.5-5.9-.4-11.8.8-17.2 3.3-.8.2-1.3 1-1.2 1.8v52.6c0 1 0 1.9-.2 2.9 0 1.4-1.1 2.4-2.5 2.4-1.5.1-3 .1-4.6.1h-10.6c-3.7 0-4.5-.9-4.5-4.6v-47.3c0-1.7-.1-3.5-.5-5.2-.7-3.4-3.6-5.8-7-6-6-.4-12.1.8-17.5 3.4-.8.2-1.3 1.1-1.1 1.9v53.3c0 3.7-.8 4.5-4.5 4.5h-13.4c-3.5 0-4.4-1-4.4-4.4v-69.4c0-.8.1-1.6.3-2.4.4-1.2 1.6-1.9 2.8-1.9h12.5c1.8 0 2.9 1.1 3.5 2.8.5 1.4.8 2.7 1.3 4.2 1 0 1.6-.7 2.3-1.1 5.5-3.4 11.3-6.3 17.8-7.5 5-1 10-1 15 0 4.7 1 8.9 3.8 11.6 7.8.2.3.4.5.6.7-.1.1 0 .1.1.3z" class="prime-video-blue"/><path d="m467.7 93c.6-2 1.2-3.9 1.8-5.9 4.6-15.5 9.2-30.9 13.8-46.4l.6-1.8c.5-1.8 2.2-2.9 4-2.9h15.2c3.8 0 4.6 1.1 3.3 4.7l-6 15.9c-6.7 17.4-13.4 34.9-20.1 52.3-.2.6-.5 1.2-.7 1.8-.7 2.1-2.8 3.5-5 3.3-4.4-.1-8.8-.1-13.2 0-3.1.1-4.9-1.3-6-4.1-2.5-6.6-5.1-13.3-7.6-19.9-6-15.7-12.1-31.4-18.1-47.2-.6-1.2-1-2.6-1.3-3.9-.3-2 .4-3 2.4-3 5.7-.1 11.4 0 17 0 2.4 0 3.5 1.6 4.1 3.7 1.1 3.8 2.2 7.7 3.4 11.5 4.1 13.9 8.1 27.9 12.2 41.8-.1.1 0 .1.2.1z" class="prime-video-text"/><path d="m112.6 47c.7-.2 1.3-.6 1.7-1.2 1.8-1.8 3.7-3.5 5.7-5.1 5.2-4 11.7-6 18.2-5.5 2.6.1 3.5.9 3.7 3.4.2 3.4.1 6.9.1 10.3.1 1.4 0 2.7-.2 4.1-.4 1.8-1.1 2.5-2.9 2.7-1.4.1-2.7 0-4.1-.1-6.7-.6-13.2.7-19.5 2.8-1.4.5-1.4 1.5-1.4 2.6v48c0 .9 0 1.7-.1 2.6-.1 1.3-1.1 2.3-2.4 2.3-.7.1-1.5.1-2.2.1h-13c-.7 0-1.5 0-2.2-.1-1.3-.1-2.3-1.2-2.4-2.5-.1-.8-.1-1.6-.1-2.4v-68c0-4.6.5-5.1 5.1-5.1h9.6c2.6 0 3.8.9 4.5 3.4s1.3 5 1.9 7.7zm467.8 101.4c6.6.2 13.1.6 19.5 2.3 1.8.5 3.5 1.1 5.2 1.9 2.3.9 3.8 3.1 4.1 5.5.4 2.8.5 5.7.3 8.6-1.3 17.1-6.6 33.6-15.4 48.3-3.2 5.3-7.1 10.1-11.6 14.3-.9.9-2 1.6-3.2 2-1.9.5-3.1-.5-3.2-2.4.1-1.3.1-2 .7-3 3.5-9.4 6.9-18.7 9.6-28.4 1.6-5.3 2.7-10.7 3.4-16.2.2-2 .3-4 .1-6-.1-3.4-2.3-6.3-5.6-7.3-3.1-1-6.3-1.6-9.6-1.8-9.2-.4-18.4 0-27.5 1.2l-12.1 1.5c-1.3.1-2.5 0-3.2-1.2s-.4-2.4.3-3.6c.8-1.1 1.8-2.1 3-2.8 7.4-5.3 15.7-8.5 24.5-10.6 6.8-1.4 13.7-2.1 20.7-2.3z" class="prime-video-blue"/><path d="m538.5 75v36c-.2 2-1.1 2.9-3.1 3-5.4.1-10.7.1-16.1 0-2 0-2.9-1-3.1-2.9-.1-.6-.1-1.3-.1-1.9v-69.2c.1-3.1.9-4 4-4h14.4c3.1 0 4 .9 4 4z" class="prime-video-text"/><path d="m151.6 74.8v-35.5c.1-2.4 1-3.3 3.4-3.4 5.2-.1 10.4-.1 15.6 0 2.3 0 3 .7 3.2 3 .1.9.1 1.7.1 2.6v66.6c0 1.1-.1 2.2-.2 3.3-.1 1.3-1.1 2.2-2.4 2.3-.6.1-1.1.1-1.7.1h-13.9c-.5 0-.9 0-1.4-.1-1.4-.1-2.6-1.2-2.7-2.6-.1-.8-.1-1.6-.1-2.4.1-11.1.1-22.5.1-33.9zm11.6-74.7c1.6-.1 3.2.2 4.7.7 5.4 1.8 8.2 6.5 7.7 12.6-.4 5.2-4.3 9.4-9.5 10.2-2.2.4-4.5.4-6.7 0-5.7-1.1-9.9-5.3-9.5-12.5.6-7.1 5.3-11 13.3-11z" class="prime-video-blue"/><path d="m527.4.1c2-.2 4 .2 5.9 1 3.9 1.5 6.6 5.1 6.8 9.3.8 9.1-5.3 13.7-13.4 13.5-1.1 0-2.2-.2-3.3-.4-6.2-1.5-9.4-6.3-8.8-13.2.5-5.5 4.8-9.6 10.7-10.1.7-.1 1.4-.2 2.1-.1z" class="prime-video-text"/><path d="m76.7 66.6c-.4-5.2-1.8-10.3-3.9-15-4.1-8.6-10.4-14.9-20-17.1-11-2.4-20.9 0-29.9 6.7-.6.6-1.3 1.1-2.1 1.5-.2-.1-.4-.2-.4-.3-.3-1-.5-2-.8-3-.8-2.5-1.8-3.4-4.5-3.4-3 0-6.1.1-9.1 0-2.3-.1-4.4.2-6 2 0 35 0 70.1.1 105 1.3 2.1 3.3 2.5 5.6 2.4 3.6-.1 7.2 0 10.8 0 6.3 0 6.3 0 6.3-6.2v-28.5c0-.7-.3-1.5.4-2.1 5 3.9 11.1 6.3 17.4 6.9 8.8.9 16.8-1.3 23.5-7.3 4.9-4.5 8.5-10.3 10.4-16.7 2.7-8.2 2.9-16.5 2.2-24.9zm-23.9 20.7c-.7 3.1-2.3 5.9-4.6 8-2.6 2.2-5.8 3.5-9.2 3.5-5.1.3-10.1-.8-14.6-3.2-1.1-.5-1.8-1.6-1.7-2.8v-18.1c0-6 .1-12 0-18-.1-1.4.7-2.6 2-3.1 5.5-2.6 11.2-3.8 17.2-2.6 4.2.6 7.8 3.3 9.5 7.2 1.5 3.2 2.4 6.7 2.6 10.2.6 6.4.6 12.8-1.2 18.9z" class="prime-video-blue"/><path d="m800.1 82.2c0-.1 0-.1 0 0zm.1-13.4v.4c-.4-.4-.6-1-.4-1.5v-.8s0-.1.1-.1h-.1v-1h.2c0-.1-.1-.1-.1-.2-.2-1.9-.6-3.8-1.1-5.6-3.7-13.2-12-21.9-25.5-25.3-6.3-1.5-12.7-1.7-19.1-.7-13.5 2-23.2 9.2-27.9 22-4.6 12.2-4.5 25.6.1 37.8 4 11.1 12 18.1 23.5 21 6.1 1.5 12.5 1.9 18.8 1 21-2.5 29.7-18.4 31.1-32.2h-.1v-1.4c-.1-.6-.2-1.1.4-1.5v.2c0-.1.1-.3.2-.4v-11.5c0-.1-.1-.1-.1-.2zm-24 19c-.6 2.1-1.5 4-2.8 5.8-2.2 3.1-5.7 5.1-9.5 5.4-1.9.2-3.8.2-5.7-.2-4.2-.8-7.7-3.6-9.4-7.5-1.5-3.1-2.4-6.5-2.7-9.9-.5-5.9-.6-11.8.8-17.6.5-2.3 1.5-4.6 2.7-6.6 2.2-3.6 6-5.9 10.2-6.2 1.9-.2 3.8-.2 5.7.2 4 .8 7.3 3.4 9.1 7.1 1.7 3.5 2.7 7.4 2.9 11.3.1 1.8.2 3.6.1 5.4.3 4.4-.2 8.7-1.4 12.8zm-151.3-87h-13.9c-3.8 0-4.5.7-4.5 4.5v32.4c0 .7.3 1.4-.2 2.1-.9-.1-1.4-.7-2.1-1.1-10.4-6.1-21.3-7.2-32.3-2.1-7.7 3.6-12.5 10.1-15.6 17.8-3 7.4-3.7 15.2-3.5 23.1 0 7.4 1.7 14.7 5 21.3 3.8 7.3 9.3 12.9 17.3 15.3 10.9 3.4 21.1 1.7 30.4-5.2.7-.4 1.1-1.1 2-1.3.5 1.1.9 2.3 1.1 3.5.4 1.6 1.8 2.7 3.5 2.7h2.4c3.6 0 7.1.1 10.6 0 2.8 0 3.6-.9 3.7-3.8v-105.4c-.1-3.1-.9-3.8-3.9-3.8zm-18.3 73.6v18.2c.2 1.2-.5 2.3-1.6 2.8-4.8 2.7-10.3 3.8-15.7 3-4.6-.5-8.6-3.3-10.7-7.4-1.6-3.2-2.5-6.6-2.8-10.1-.8-6.3-.3-12.7 1.2-18.8.5-1.7 1.1-3.3 2-4.9 2.1-3.9 6.1-6.4 10.5-6.7 5.3-.5 10.6.5 15.4 2.7 1.2.4 1.9 1.6 1.8 2.9-.2 6.2-.1 12.2-.1 18.3z" class="prime-video-text"/><path d="m348 81.3c7.5 1.4 15.2 1.5 22.7.3 4.4-.6 8.6-1.9 12.5-4 4.5-2.6 7.8-6.2 9.2-11.2 3.5-12.6-1.9-25.3-15-30-6.4-2.1-13.2-2.8-19.9-1.9-15.8 1.8-26.1 10.5-30.8 25.6-3.3 10.3-2.9 20.8-.2 31.2 3.5 13.3 12.3 21.2 25.6 24 7.6 1.7 15.3 1.4 22.9.2 4-.7 8-1.7 11.8-3.2 2.3-.9 3.5-2.3 3.4-4.9-.1-2.4 0-4.9 0-7.4 0-3-1.2-3.9-4.1-3.2s-5.7 1.3-8.6 1.9c-6.2 1.3-12.6 1.3-18.8.2-8.5-1.7-14-9-13.5-18 .9.1 1.9.2 2.8.4zm-2.5-15.3c.3-2.4 1-4.7 1.9-6.9 3-7.3 9.3-9.8 15.7-9.4 1.8.1 3.6.5 5.3 1.2 2.6 1.1 4.3 3.5 4.6 6.3.3 1.7.2 3.5-.3 5.2-1.2 3.6-4.1 5.1-7.6 5.8-2.1.5-4.3.7-6.5.5-3.9 0-7.9-.3-11.8-.9-1.5-.2-1.5-.2-1.3-1.8z" class="prime-video-blue"/><path d="m685.3 82.3c5.8-.4 11.6-1.5 16.8-4.3 5.3-2.6 9-7.5 10.1-13.3.7-3.6.7-7.4-.1-11-2.1-9-7.8-14.6-16.4-17.5-4.8-1.5-9.9-2.1-14.9-1.9-16.8.4-29.6 8.9-34.8 25.7-3.5 11.1-3 22.4.4 33.5 3.5 11.4 11.5 18.3 22.9 21.4 4.9 1.2 10 1.7 15 1.5 7.3-.1 14.6-1.5 21.5-4.1 2.9-1.1 3.6-2.1 3.6-5.2v-7.2c-.1-2.9-1.3-3.9-4.2-3.2-2.2.6-4.3 1.1-6.5 1.6-6.7 1.6-13.7 1.9-20.5.7-6.8-1.3-11.4-5.2-13.2-12-.5-2-.9-4-1.1-6.1.5 0 1 0 1.4.2 6.6 1.2 13.3 1.7 20 1.2zm-20.9-16c.7-3.9 1.6-7.7 4-10.9 3.7-4.9 8.8-6.3 14.6-5.7.5 0 .9.2 1.4.2 7 1.1 8.7 6.7 7.4 12.1-1 4-4.3 5.5-8 6.2-2 .4-4.1.6-6.2.5-4.1-.1-8.1-.4-12.1-1-.9-.1-1.3-.5-1.1-1.4z" class="prime-video-text"/></svg>`;
        icon = `<span class="seasonal-platform-icon seasonal-platform-prime" title="Prime Video" style="width:64px;flex-basis:64px;--prime-video-text-color:var(--text-main,#232f3e);">${svgMarkup}</span>`;
    } else if (platform.key === 'tencent') {
        const svgMarkup = `<svg viewBox="0 0 320 60" xmlns="http://www.w3.org/2000/svg" class="seasonal-platform-icon-svg tencent-svg-icon"><defs><linearGradient id="t-blue" gradientUnits="userSpaceOnUse" x1="110.3" y1="-136.7" x2="110.3" y2="252" gradientTransform="matrix(1 0 0 1 0 32)"><stop offset="0" stop-color="#53C4FE"/><stop offset="1" stop-color="#0D84F4"/></linearGradient><linearGradient id="t-orange" gradientUnits="userSpaceOnUse" x1="-97" y1="-95.2" x2="-97" y2="210.9" gradientTransform="matrix(1 0 0 1 0 32)"><stop offset="0" stop-color="#F9B93B"/><stop offset="1" stop-color="#FA7535"/></linearGradient><linearGradient id="t-green" gradientUnits="userSpaceOnUse" x1="63.4" y1="-91.3" x2="63.4" y2="207" gradientTransform="matrix(1 0 0 1 0 32)"><stop offset="0" stop-color="#AEF922"/><stop offset="1" stop-color="#62BB0D"/></linearGradient><linearGradient id="t-white" gradientUnits="userSpaceOnUse" x1="52.2" y1="-12.1" x2="52.2" y2="127.3" gradientTransform="matrix(1 0 0 1 0 32)"><stop offset="0" stop-color="#FFFFFF"/><stop offset="0.6" stop-color="#FFFFFF"/><stop offset="1" stop-color="#E5F6D2"/></linearGradient><style>.brand-text { font-family: "Segoe UI", -apple-system, BlinkMacSystemFont, "Helvetica Neue", Arial, sans-serif; font-weight: 700; font-style: italic; fill: var(--text-main, #333333); font-size: 34px; }</style></defs><g transform="translate(27, 17) scale(0.11)"><path fill="url(#t-blue)" d="M273,128.2c27.7-29,24.5-55.7-0.3-78.6C236.2,15.4,193.1-12.3,148-38.4c-43.8-25.5-90.2-46.4-137.9-63.5c-27.1-9.3-56.4,4.5-66,31.6c-1,2.6-1.6,5.2-1.9,7.7C-76.6,38-76.6,141.1-58.2,241.6c5.2,28,32.2,46.7,60.2,41.6c2.6-0.6,5.5-1.3,8.1-2.3c48.6-17.4,95.4-39.3,139.8-65.4C194.4,190,238.5,163.9,273,128.2z"/><path fill="url(#t-orange)" d="M-58.2-59c-1.3-0.3-2.6-0.6-3.9-1.3c-27.4-8.4-51.5,1.3-62.5,30.9c-13.5,37-12.9,78.6-12.9,119.2s-0.3,81.5,12.6,118.6c11.9,34.1,35.1,39.3,62.5,30.9c1.3-0.3,4.8-1.9,5.8-2.3c-8.7-48-15.5-96.3-15.5-146.9C-71.4,40.2-67.2-9.7-58.2-59z"/><path fill="url(#t-green)" d="M-58.5-59.3c-17.7,98.6-18,199.7-0.3,298.3c43.2-13.2,85.4-30,126-50.3c40.9-20.3,80.2-41.9,113.7-68.6c25.1-20,22.6-43.2-0.3-61.9C146.7,30.9,106.7,9.6,64.9-10.7C25.6-30.3-16-46.4-58.5-59.3z"/><path fill="url(#t-white)" d="M-14.4,28c0,0-4.2,6.1-4.2,61.5s4.2,62.2,4.2,62.2c1.3,6.8,4.5,9,11.9,7.4c0,0,12.6-1.9,62.5-27.1s58.3-34.8,58.3-34.8c5.5-5.5,6.8-9,0-14.8c0,0-13.5-12.6-58.3-35.4C15.9,24.5-2.5,20.6-2.5,20.6C-8.9,18.7-12.8,20.6-14.4,28z"/></g><text x="59" y="38" class="brand-text">Tencent Video</text></svg>`;
        icon = `<span class="seasonal-platform-icon seasonal-platform-tencent" title="Tencent Video">${svgMarkup}</span>`;
    } else {
        icon = platform.icon
            ? `<span class="seasonal-platform-icon seasonal-platform-${escapeHtml(platform.key)}" title="${escapeHtml(platform.name)}"><img src="${escapeHtml(platform.icon)}" alt=""></span>`
            : `<span class="seasonal-platform-icon seasonal-platform-default" title="${escapeHtml(platform.name)}">${escapeHtml(platform.short)}</span>`;
    }
    if (!withName) return icon;
    return `<span class="seasonal-platform-row" title="${escapeHtml(platform.name)}">${icon}</span>`;
}

function getPlanningCount(media) {
    const stats = media?.stats?.statusDistribution || [];
    const planning = stats.find((item) => String(item?.status || '').toUpperCase() === 'PLANNING');
    const amount = Number(planning?.amount);
    return Number.isFinite(amount) ? amount : null;
}

function formatPlanningCount(value) {
    const amount = Number(value);
    if (!Number.isFinite(amount)) return 'Planning count unavailable';
    return `${amount.toLocaleString()} planning`;
}

function cleanAniListDescription(value) {
    return String(value || 'Description unavailable.')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/?[^>]+>/g, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim() || 'Description unavailable.';
}

async function fetchSeasonalLineup(force = false) {
    const target = getUpcomingAnimeSeason();
    const cacheKey = `${target.season}-${target.year}-${seasonalFilters.scope}-${seasonalFilters.format}`;
    if (!force && seasonalLineupCache?.key === cacheKey && Date.now() - seasonalLineupCache.fetchedAt < 30 * 60 * 1000) {
        return seasonalLineupCache;
    }

    if (seasonalFilters.scope === 'this-week') {
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const startOfTodaySec = Math.floor(today.getTime() / 1000);
        const endOfWeekSec = startOfTodaySec + 7 * 24 * 60 * 60; // 7 days from today

        // 1. Fetch AnimeSchedule Timetable Rows
        const timetableRows = await new Promise((resolve) => {
            chrome.runtime.sendMessage({ action: 'fetch_anime_schedule_timetable_rows' }, (response) => {
                if (chrome.runtime.lastError || !response?.success || !Array.isArray(response.rows)) {
                    resolve([]);
                } else {
                    resolve(response.rows);
                }
            });
        });

        if (timetableRows.length === 0) {
            seasonalLineupCache = { key: cacheKey, target, items: [], fetchedAt: Date.now() };
            return seasonalLineupCache;
        }

        // Helper to normalize titles for matching
        const normalizeTitle = (title) => {
            if (!title) return '';
            return String(title)
                .toLowerCase()
                .replace(/[^a-z0-9]/gi, '')
                .trim();
        };

        // Helper to check if a timetable row matches AniList media
        const timetableRowMatchesMedia = (row, media) => {
            if (!row || !media) return false;
            const rowTitle = normalizeTitle(row.title);
            const rowEnglish = normalizeTitle(row.english);
            const rowRomaji = normalizeTitle(row.romaji);
            const rowRoute = normalizeTitle(row.route);

            const mediaRomaji = normalizeTitle(media.title?.romaji);
            const mediaEnglish = normalizeTitle(media.title?.english);

            return (mediaRomaji && (mediaRomaji === rowTitle || mediaRomaji === rowEnglish || mediaRomaji === rowRomaji || mediaRomaji === rowRoute)) ||
                   (mediaEnglish && (mediaEnglish === rowTitle || mediaEnglish === rowEnglish || mediaEnglish === rowRomaji || mediaEnglish === rowRoute));
        };

        // 2. Fetch AniList Airing Schedules
        const mediaPages = [];
        let page = 1;
        while (true) {
            const query = `query ($start: Int, $end: Int, $page: Int!) {
                Page(page: $page, perPage: 50) {
                    pageInfo { hasNextPage }
                    airingSchedules(airingAt_greater: $start, airingAt_lesser: $end) {
                        airingAt
                        media {
                            id
                            idMal
                            title { romaji english }
                            description(asHtml: false)
                            format
                            status
                            episodes
                            genres
                            tags { name }
                            popularity
                            startDate { year month day }
                            coverImage { large extraLarge color }
                            bannerImage
                            studios(isMain: true) { nodes { name } }
                            nextAiringEpisode { episode airingAt }
                            externalLinks { site url type }
                            stats { statusDistribution { status amount } }
                        }
                    }
                }
            }`;
            const variables = { page, start: startOfTodaySec, end: endOfWeekSec };

            const response = await fetch('https://graphql.anilist.co', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
                body: JSON.stringify({ query, variables })
            });
            if (!response.ok) throw new Error(`AniList schedule request failed (${response.status}).`);
            const payload = await response.json();
            if (Array.isArray(payload.errors) && payload.errors.length > 0) {
                throw new Error(payload.errors.map((error) => error.message).join(' | '));
            }

            const schedules = payload.data?.Page?.airingSchedules || [];
            mediaPages.push(...schedules);
            if (!payload.data?.Page?.pageInfo?.hasNextPage) break;
            page += 1;
        }

        const now = Date.now();
        const todayDay = today.getDay();

        const seenMediaIds = new Set();
        const items = mediaPages
            .filter((item) => {
                const media = item.media;
                if (!media) return false;

                // Cross verify against AnimeSchedule Timetable
                const hasMatchingRow = timetableRows.some(row => timetableRowMatchesMedia(row, media));
                if (!hasMatchingRow) return false;

                const key = String(media.id || '');
                if (!key || seenMediaIds.has(key)) return false;
                seenMediaIds.add(key);
                return true;
            })
            .map((item) => {
                const media = item.media;
                const startTimestamp = getMediaStartTimestamp(media);
                const nextAir = Number(media?.nextAiringEpisode?.airingAt);
                const nowSec = Math.floor(Date.now() / 1000);

                const hasFutureNextAir = nextAir && nextAir > nowSec;
                const matchingRow = timetableRows.find(row => timetableRowMatchesMedia(row, media));
                let calculatedAiringAt = null;
                let calculatedEpisode = null;

                if (matchingRow) {
                    calculatedAiringAt = Math.floor(Date.parse(matchingRow.episodeDate) / 1000) || item.airingAt || startTimestamp || nextAir || null;
                    calculatedEpisode = (hasFutureNextAir && media?.nextAiringEpisode?.episode)
                        ? media.nextAiringEpisode.episode
                        : (matchingRow.episodeNumber || media?.nextAiringEpisode?.episode || null);
                } else {
                    calculatedAiringAt = item.airingAt || startTimestamp || nextAir || null;
                    calculatedEpisode = media?.nextAiringEpisode?.episode || null;
                }
                const cardCountdownAt = (nextAir && nextAir > nowSec) ? nextAir : (startTimestamp || '');

                return {
                    ...media,
                    startTimestamp,
                    cardCountdownAt,
                    calculatedAiringAt,
                    calculatedEpisode,
                    planningCount: getPlanningCount(media),
                    streamingPlatforms: getSeasonalStreamingPlatforms(media)
                };
            })
            .filter((media) => {
                const format = String(media.format || '').toUpperCase();
                if (seasonalFilters.format !== 'all') {
                    if (seasonalFilters.format === 'tv') {
                        if (format !== 'TV' && format !== 'TV_SHORT') return false;
                    } else if (format !== seasonalFilters.format.toUpperCase()) {
                        return false;
                    }
                }
                return ['TV', 'TV_SHORT', 'ONA', 'MOVIE', 'OVA', 'SPECIAL'].includes(format);
            })
            .sort((a, b) => {
                const aTime = a.calculatedAiringAt || Number.MAX_SAFE_INTEGER;
                const bTime = b.calculatedAiringAt || Number.MAX_SAFE_INTEGER;

                if (aTime === Number.MAX_SAFE_INTEGER && bTime !== Number.MAX_SAFE_INTEGER) return 1;
                if (bTime === Number.MAX_SAFE_INTEGER && aTime !== Number.MAX_SAFE_INTEGER) return -1;
                if (aTime === Number.MAX_SAFE_INTEGER && bTime === Number.MAX_SAFE_INTEGER) {
                    return (Number(b.popularity) || 0) - (Number(a.popularity) || 0);
                }

                const aIsFutureOrToday = aTime >= startOfTodaySec;
                const bIsFutureOrToday = bTime >= startOfTodaySec;

                if (aIsFutureOrToday && !bIsFutureOrToday) return -1;
                if (!aIsFutureOrToday && bIsFutureOrToday) return 1;

                return aTime - bTime || (Number(b.popularity) || 0) - (Number(a.popularity) || 0);
            });

        seasonalLineupCache = { key: cacheKey, target, items, fetchedAt: now };
        return seasonalLineupCache;
    }

    const mediaPages = [];
    for (let page = 1; page <= 4; page += 1) {
        let queryArgs = '$page: Int!';
        let mediaArgs = 'type: ANIME, sort: POPULARITY_DESC';
        const variables = { page };

        // 1. Scope Filter
        if (seasonalFilters.scope === 'airing') {
            mediaArgs += ', status: RELEASING';
        } else if (seasonalFilters.scope === 'upcoming') {
            mediaArgs += ', status: NOT_YET_RELEASED';
            queryArgs += ', $season: MediaSeason!, $year: Int!';
            mediaArgs += ', season: $season, seasonYear: $year';
            variables.season = target.season;
            variables.year = target.year;
        } else if (seasonalFilters.scope === 'this-week') {
            mediaArgs += ', status_in: [RELEASING, NOT_YET_RELEASED]';
            queryArgs += ', $season: MediaSeason!, $year: Int!';
            mediaArgs += ', season: $season, seasonYear: $year';
            variables.season = target.season;
            variables.year = target.year;
        } else {
            queryArgs += ', $season: MediaSeason!, $year: Int!';
            mediaArgs += ', season: $season, seasonYear: $year';
            variables.season = target.season;
            variables.year = target.year;
        }

        // 2. Format Filter
        if (seasonalFilters.format !== 'all') {
            if (seasonalFilters.format === 'tv') {
                mediaArgs += ', format_in: [TV, TV_SHORT]';
            } else {
                mediaArgs += `, format: ${seasonalFilters.format.toUpperCase()}`;
            }
        } else {
            mediaArgs += ', format_in: [TV, TV_SHORT, ONA, MOVIE, OVA, SPECIAL]';
        }

        const query = `query (${queryArgs}) {
            Page(page: $page, perPage: 50) {
                pageInfo { hasNextPage }
                media(${mediaArgs}) {
                    id
                    idMal
                    title { romaji english }
                    description(asHtml: false)
                    format
                    status
                    episodes
                    genres
                    tags { name }
                    popularity
                    startDate { year month day }
                    coverImage { large extraLarge color }
                    bannerImage
                    studios(isMain: true) { nodes { name } }
                    nextAiringEpisode { episode airingAt }
                    externalLinks { site url type }
                    stats { statusDistribution { status amount } }
                }
            }
        }`;

        const response = await fetch('https://graphql.anilist.co', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
            body: JSON.stringify({ query, variables })
        });
        if (!response.ok) throw new Error(`AniList lineup request failed (${response.status}).`);
        const payload = await response.json();
        if (Array.isArray(payload.errors) && payload.errors.length > 0) {
            throw new Error(payload.errors.map((error) => error.message).join(' | '));
        }

        mediaPages.push(...(payload.data?.Page?.media || []));
        if (!payload.data?.Page?.pageInfo?.hasNextPage) break;
    }
    const now = Date.now();
    const today = new Date();
    const todayDay = today.getDay(); // 0-6
    const startOfTodaySec = Math.floor(today.getTime() / 1000);

    const seenMediaIds = new Set();
    const items = mediaPages
        .filter((media) => {
            const key = String(media?.id || '');
            if (!key || seenMediaIds.has(key)) return false;
            seenMediaIds.add(key);
            return true;
        })
        .map((media) => {
            const startTimestamp = getMediaStartTimestamp(media);
            const nextAir = Number(media?.nextAiringEpisode?.airingAt);
            const nowSec = Math.floor(Date.now() / 1000);

            // Determine active/calculated airing date
            let calculatedAiringAt = null;
            if (nextAir && nextAir > nowSec) {
                calculatedAiringAt = nextAir;
            } else if (startTimestamp && startTimestamp > nowSec) {
                calculatedAiringAt = startTimestamp;
            } else if (startTimestamp && startTimestamp <= nowSec) {
                // Already airing in the past. Calculate the closest future occurrence of its weekday.
                const airingDay = new Date(startTimestamp * 1000).getDay();
                const relativeDays = (airingDay - todayDay + 7) % 7;

                const calculatedDate = new Date(today);
                calculatedDate.setHours(0, 0, 0, 0);
                calculatedDate.setDate(today.getDate() + relativeDays);

                const startTimeOfDay = new Date(startTimestamp * 1000);
                calculatedDate.setHours(startTimeOfDay.getHours(), startTimeOfDay.getMinutes(), startTimeOfDay.getSeconds());
                calculatedAiringAt = Math.floor(calculatedDate.getTime() / 1000);
            } else {
                calculatedAiringAt = startTimestamp || nextAir || null;
            }

            const cardCountdownAt = (nextAir && nextAir > nowSec) ? nextAir : (startTimestamp || '');

            return {
                ...media,
                startTimestamp,
                cardCountdownAt,
                calculatedAiringAt,
                planningCount: getPlanningCount(media),
                streamingPlatforms: getSeasonalStreamingPlatforms(media)
            };
        })
        .filter((media) => ['TV', 'TV_SHORT', 'ONA', 'MOVIE', 'OVA', 'SPECIAL'].includes(String(media.format || '').toUpperCase()))
        .sort((a, b) => {
            const aTime = a.calculatedAiringAt || Number.MAX_SAFE_INTEGER;
            const bTime = b.calculatedAiringAt || Number.MAX_SAFE_INTEGER;

            // Handle TBA shows (No start date) - push them to the very end
            if (aTime === Number.MAX_SAFE_INTEGER && bTime !== Number.MAX_SAFE_INTEGER) return 1;
            if (bTime === Number.MAX_SAFE_INTEGER && aTime !== Number.MAX_SAFE_INTEGER) return -1;
            if (aTime === Number.MAX_SAFE_INTEGER && bTime === Number.MAX_SAFE_INTEGER) {
                return (Number(b.popularity) || 0) - (Number(a.popularity) || 0);
            }

            // Both have valid calculated timestamps.
            // Check if they are today/future or in the past.
            const aIsFutureOrToday = aTime >= startOfTodaySec;
            const bIsFutureOrToday = bTime >= startOfTodaySec;

            if (aIsFutureOrToday && !bIsFutureOrToday) return -1;
            if (!aIsFutureOrToday && bIsFutureOrToday) return 1;

            return aTime - bTime || (Number(b.popularity) || 0) - (Number(a.popularity) || 0);
        });

    seasonalLineupCache = { key: cacheKey, target, items, fetchedAt: now };
    return seasonalLineupCache;
}

function renderSeasonalLineup(cache) {
    if (!seasonalGrid || !cache) return;

    const nowSec = Math.floor(Date.now() / 1000);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const startOfTodaySec = Math.floor(today.getTime() / 1000);
    const endOfWeekSec = startOfTodaySec + 7 * 24 * 60 * 60; // 7 days from today

    const filteredItems = cache.items.filter((media) => {
        // 1. Format Filter
        if (seasonalFilters.format !== 'all') {
            const format = String(media.format || '').toUpperCase();
            if (seasonalFilters.format === 'tv') {
                if (format !== 'TV' && format !== 'TV_SHORT') return false;
            } else if (format !== seasonalFilters.format.toUpperCase()) {
                return false;
            }
        }

        // 2. Scope Filter
        if (seasonalFilters.scope === 'upcoming') {
            if (media.startTimestamp && media.startTimestamp <= nowSec) return false;
        } else if (seasonalFilters.scope === 'airing') {
            if (media.startTimestamp && media.startTimestamp > nowSec) return false;
        } else if (seasonalFilters.scope === 'this-week') {
            // Already filtered by ID in fetchSeasonalLineup, so let it pass
        }

        // 3. Platform Filter
        if (!seasonalFilters.platforms.includes('all')) {
            const platforms = media.streamingPlatforms || [];
            const isSupported = platforms.some((platform) => {
                let key = platform.key;
                if (key === 'crunchyroll-short') key = 'crunchyroll';
                if (key === 'netflix-short') key = 'netflix';
                if (key === 'iqiyi-short') key = 'iqiyi';
                return seasonalFilters.platforms.includes(key);
            });
            if (!isSupported) return false;
        }

        // 4. Content / Mature Filter (16+ only / exclude Kids)
        if (seasonalFilters.matureOnly) {
            const genres = Array.isArray(media.genres) ? media.genres.map(g => g.toLowerCase()) : [];
            const tags = Array.isArray(media.tags) ? media.tags.map(t => t.name.toLowerCase()) : [];
            const isKids = genres.includes('kids') || genres.includes('children') || tags.includes('kids') || tags.includes('kodomo') || tags.includes('children');
            if (isKids) return false;
        }

        return true;
    });

    seasonalTitle.innerText = `${cache.target.label} ${cache.target.year} Lineup`;
    seasonalSubtitle.innerText = `${filteredItems.length} titles showing`;
    btnSeasonalLineup.innerText = `${cache.target.label} ${cache.target.year} Lineup`;

    if (filteredItems.length === 0) {
        seasonalGrid.innerHTML = '<div class="seasonal-empty">No matching lineup data found.</div>';
        return;
    }

    const groups = [];
    filteredItems.forEach((media) => {
        const dateLabel = formatSeasonalGroupDate(media.calculatedAiringAt);
        let group = groups[groups.length - 1];
        if (!group || group.dateLabel !== dateLabel) {
            group = { dateLabel, items: [] };
            groups.push(group);
        }
        group.items.push(media);
    });

    const pages = groups.flatMap((group) => {
        const chunks = [];
        for (let index = 0; index < group.items.length; index += 3) {
            chunks.push({
                dateLabel: group.dateLabel,
                pageNumber: Math.floor(index / 3),
                totalPages: Math.ceil(group.items.length / 3),
                items: group.items.slice(index, index + 3)
            });
        }
        return chunks;
    });

    seasonalGrid.innerHTML = pages.map((group) => `
        <section class="seasonal-date-group" data-date-label="${escapeHtml(group.dateLabel)}">
            <div class="seasonal-date-row">${escapeHtml(group.dateLabel)}</div>
            <div class="seasonal-card-row">
                ${group.items.map((media) => {
        const title = media.title?.english || media.title?.romaji || 'Untitled';
        const cover = media.coverImage?.extraLarge || media.coverImage?.large || POSTER_PLACEHOLDER_LARGE;
        const platforms = media.streamingPlatforms || [];
        const useShort = platforms.length > 1;
        const largeLogoKeys = ['hidive', 'prime', 'hulu'];
        const largeLogosCount = platforms.filter(p => largeLogoKeys.includes(p?.key)).length;
        const hasMarquee = platforms.length > 5 ||
                           (largeLogosCount === 1 && platforms.length >= 4) ||
                           (largeLogosCount >= 2);
        const platformIconsList = platforms.length > 0
            ? platforms.map((platform) => {
                let iconUrl = platform.icon;
                let platformKey = platform.key;
                if (useShort) {
                    if (platform.key === 'crunchyroll') {
                        iconUrl = 'icons/crunchyroll short.svg';
                        platformKey = 'crunchyroll-short';
                    } else if (platform.key === 'netflix') {
                        iconUrl = 'icons/netflix-logo-icon.svg';
                        platformKey = 'netflix-short';
                    } else if (platform.key === 'iqiyi') {
                        platformKey = 'iqiyi-short';
                    } else if (platform.key === 'tencent') {
                        iconUrl = 'icons/tencent-video-icon-small logo.png';
                        platformKey = 'tencent-short';
                    }
                } else {
                    if (platform.key === 'crunchyroll') {
                        iconUrl = 'icons/Crunchyroll-Logo.wine.svg';
                        platformKey = 'crunchyroll';
                    } else if (platform.key === 'netflix') {
                        iconUrl = 'icons/netflix long.svg';
                        platformKey = 'netflix';
                    } else if (platform.key === 'tencent') {
                        iconUrl = 'icons/tencent-video-icon-seeklogo.svg';
                        platformKey = 'tencent';
                    }
                }
                const customPlatform = { ...platform, icon: iconUrl, key: platformKey };
                return renderPlatformIcon(customPlatform);
            }).join('')
            : '<span class="seasonal-platform-icon seasonal-platform-default" title="Streaming TBA">?</span>';

        const platformIconsHtml = hasMarquee
            ? `<div class="seasonal-platforms-track">${platformIconsList}</div>`
            : platformIconsList;

        const nowSec = Math.floor(Date.now() / 1000);
        const nextAir = Number(media.nextAiringEpisode?.airingAt);
        const cardCountdownAt = (nextAir && nextAir > nowSec) ? nextAir : (media.startTimestamp || '');
        const episode = media.calculatedEpisode || media.nextAiringEpisode?.episode || null;
        const countdownText = formatSeasonalCountdownCompact(cardCountdownAt);
        const initialText = episode ? `Ep ${episode} • ${countdownText}` : countdownText;

        return `
            <article class="seasonal-card" data-seasonal-id="${media.id}">
                <div class="seasonal-poster-wrap">
                    <img class="seasonal-poster" src="${escapeHtml(cover)}" data-fallback-src="${POSTER_PLACEHOLDER_LARGE}" alt="">
                </div>
                <div class="seasonal-card-body">
                    <div class="seasonal-card-title">${escapeHtml(title)}</div>
                    <div class="seasonal-card-countdown" data-countdown-at="${cardCountdownAt}" data-countdown-mode="compact" ${episode ? `data-episode-number="${episode}"` : ''}>${escapeHtml(initialText)}</div>
                    <div class="seasonal-platforms${hasMarquee ? ' has-marquee' : ''}">${platformIconsHtml}</div>
                </div>
            </article>
        `;
    }).join('')}
            </div>
        </section>
    `).join('');

    seasonalGridScrollTargetIndex = null;
    seasonalGridKeyScrollLocked = false;
    clearTimeout(seasonalGridScrollResetTimer);
    seasonalGrid.querySelectorAll('.seasonal-poster').forEach((img) => attachImageFallback(img, POSTER_PLACEHOLDER_LARGE));
    updateSeasonalCountdowns();
    updateSeasonalDatePill();
    if (!selectedSeasonalId) closeSeasonalFocus();
}

function closeSeasonalFocus() {
    selectedSeasonalId = null;
    seasonalSheetOverscroll = 0;
    if (seasonalFocus?.contains(document.activeElement)) {
        document.activeElement.blur();
        btnSeasonalRefresh?.focus?.({ preventScroll: true });
    }
    if (seasonalStage) seasonalStage.classList.remove('detail-open');
    const sheet = seasonalFocus?.querySelector('.seasonal-sheet');
    if (sheet) {
        sheet.style.transform = '';
        sheet.style.transition = '';
    }
    if (seasonalFocus) {
        seasonalFocus.setAttribute('aria-hidden', 'true');
        seasonalFocus.setAttribute('inert', '');
        setTimeout(() => {
            if (!selectedSeasonalId && !seasonalStage?.classList.contains('detail-open')) {
                seasonalFocus.innerHTML = '';
            }
        }, 380);
    }
}

async function fetchAnimeScheduleSeasonalInfo(media) {
    if (!media?.id) return null;
    try {
        const response = await fetch(`https://animeschedule.net/api/v3/anime?anilist-ids=${encodeURIComponent(media.id)}`);
        if (!response.ok) return null;
        const payload = await response.json();
        const anime = Array.isArray(payload?.anime) ? payload.anime[0] : (Array.isArray(payload) ? payload[0] : payload);
        if (!anime || typeof anime !== 'object') return null;
        const route = String(anime.route || '').trim();
        const releaseTimes = route ? await fetchAnimeScheduleSeasonalReleaseTimes(route) : [];
        return { ...anime, releaseTimes };
    } catch (error) {
        return null;
    }
}

function fetchAnimeScheduleSeasonalReleaseTimes(route) {
    return new Promise((resolve) => {
        chrome.runtime.sendMessage({
            action: 'fetch_anime_schedule_release_times',
            route
        }, (response) => {
            if (chrome.runtime.lastError || !response?.success || !Array.isArray(response.releaseTimes)) {
                resolve([]);
                return;
            }
            resolve(response.releaseTimes);
        });
    });
}

function getAnimeScheduleStreamPlatforms(anime) {
    const streams = Array.isArray(anime?.websites?.streams) ? anime.websites.streams : [];
    const seen = new Set();
    return streams
        .map((stream) => {
            const meta = getPlatformMeta(`${stream?.name || ''} ${stream?.platform || ''} ${stream?.url || ''}`);
            return { ...meta, name: stream?.name || meta.name, url: stream?.url || '' };
        })
        .filter((platform) => {
            if (seen.has(platform.key)) return false;
            seen.add(platform.key);
            return true;
        });
}

function formatScheduleTimeFromAnimeSchedule(value, fallbackDate = null) {
    const parsed = Date.parse(value);
    if (!Number.isFinite(parsed) || parsed <= 0 || String(value || '').startsWith('0001-')) return 'TBA';
    const date = new Date(parsed);
    const baseDate = fallbackDate ? new Date(fallbackDate * 1000) : date;
    return `${baseDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}, ${date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
}

function getSeasonalReleaseTimeRow(scheduleAnime, airType) {
    const rows = Array.isArray(scheduleAnime?.releaseTimes) ? scheduleAnime.releaseTimes : [];
    return rows.find((row) => {
        const rowType = String(row?.airType || '').toLowerCase();
        const parsed = Date.parse(row?.episodeDate);
        return rowType === airType && Number.isFinite(parsed) && parsed > 0 && !String(row?.episodeDate || '').startsWith('0001-');
    }) || null;
}

function getSeasonalScheduleTime(scheduleAnime, media, airType) {
    const releaseRow = getSeasonalReleaseTimeRow(scheduleAnime, airType);
    if (releaseRow) return formatScheduleTimeFromAnimeSchedule(releaseRow.episodeDate);

    if (airType === 'raw') {
        const rawTime = formatScheduleTimeFromAnimeSchedule(scheduleAnime?.jpnTime, media.startTimestamp);
        if (rawTime !== 'TBA') return rawTime;
        return formatSeasonalDate(media.nextAiringEpisode?.airingAt || media.startTimestamp);
    }

    return 'Not confirmed';
}

function getSeasonalPlanKey(mediaId) {
    return String(mediaId || '').trim();
}

function isSeasonalPlanned(mediaId) {
    const key = getSeasonalPlanKey(mediaId);
    return Boolean(key && seasonalPlannedIds.has(key));
}

function isMediaInSyncMemory(media, syncMemory) {
    if (!syncMemory || typeof syncMemory !== 'object') return false;
    const aniId = Number(media?.id);
    const malId = Number(media?.idMal);

    return Object.values(syncMemory).some((entry) => {
        if (!entry) return false;
        const entryAniId = Number(entry.anilist_id);
        const entryMalId = Number(entry.mal_id);

        const matchesAni = aniId && entryAniId && aniId === entryAniId;
        const matchesMal = malId && entryMalId && malId === entryMalId;

        if (matchesAni || matchesMal) {
            return ['plan_to_watch', 'watching', 'completed', 'on_hold', 'dropped'].includes(entry.status);
        }
        return false;
    });
}

function saveSeasonalPlannedIds() {
    chrome.storage.local.set({ [SEASONAL_PLANNED_IDS_KEY]: [...seasonalPlannedIds] });
}

function openSeasonalFocusShell(media) {
    if (!seasonalFocus || !seasonalStage || !media) return;
    const title = media.title?.english || media.title?.romaji || 'Untitled';
    const cover = media.coverImage?.extraLarge || media.coverImage?.large || POSTER_PLACEHOLDER_LARGE;
    seasonalFocus.innerHTML = `
        <div class="seasonal-sheet">
            <div class="seasonal-sheet-hero">
                <img class="seasonal-focus-poster" src="${escapeHtml(cover)}" data-fallback-src="${POSTER_PLACEHOLDER_LARGE}" alt="">
            </div>
            <div class="seasonal-focus-body">
                <button class="seasonal-focus-back" type="button" id="seasonal-focus-back" aria-label="Close details"><svg fill="none" viewBox="0 0 24 24" stroke-width="2.5"><path stroke-linecap="round" stroke-linejoin="round" d="M19.5 8.25l-7.5 7.5-7.5-7.5" /></svg></button>
                <div class="modal-global-header">
                    <div class="kicker-row">
                        <div class="seasonal-focus-kicker">Loading details</div>
                    </div>
                    <div class="seasonal-focus-title">${escapeHtml(title)}</div>
                </div>
                ${renderSeasonalLoading()}
            </div>
        </div>
    `;
    seasonalFocus.setAttribute('aria-hidden', 'false');
    seasonalFocus.removeAttribute('inert');
    if (!seasonalStage.classList.contains('detail-open')) {
        seasonalStage.classList.remove('detail-open');
        requestAnimationFrame(() => {
            if (selectedSeasonalId === Number(media.id)) seasonalStage.classList.add('detail-open');
        });
    }
    attachImageFallback(seasonalFocus.querySelector('.seasonal-focus-poster'), POSTER_PLACEHOLDER_LARGE);
}

function getSyncMemoryEntryForMedia(media, syncMemory) {
    if (!syncMemory || typeof syncMemory !== 'object') return null;
    const aniId = Number(media?.id);
    const malId = Number(media?.idMal);
    return Object.values(syncMemory).find((entry) => {
        if (!entry) return false;
        const entryAniId = Number(entry.anilist_id);
        const entryMalId = Number(entry.mal_id);
        return (aniId && entryAniId && aniId === entryAniId) || (malId && entryMalId && malId === entryMalId);
    }) || null;
}

function getNextAiringTimestamp(media, scheduleAnime = null) {
    const nowSec = Math.floor(Date.now() / 1000);
    const candidates = [];

    const nextAir = Number(media?.nextAiringEpisode?.airingAt);
    if (Number.isFinite(nextAir) && nextAir > nowSec) {
        candidates.push(nextAir);
    }

    const start = Number(media?.startTimestamp);
    if (Number.isFinite(start) && start > nowSec) {
        candidates.push(start);
    }

    if (scheduleAnime && Array.isArray(scheduleAnime.releaseTimes)) {
        scheduleAnime.releaseTimes.forEach((row) => {
            const parsed = Date.parse(row?.episodeDate);
            if (Number.isFinite(parsed)) {
                const sec = Math.floor(parsed / 1000);
                if (sec > nowSec) {
                    candidates.push(sec);
                }
            }
        });
    }

    if (candidates.length > 0) {
        return Math.min(...candidates);
    }
    return media?.nextAiringEpisode?.airingAt || media?.startTimestamp || null;
}

function renderSeasonalFocus(media, scheduleAnime = null, syncMemory = {}) {
    if (!seasonalFocus || !seasonalStage || !media) return;
    const entry = getSyncMemoryEntryForMedia(media, syncMemory);
    const isPlanned = (isSeasonalPlanned(media.id) || entry) && !seasonalRemovedIds.has(getSeasonalPlanKey(media.id));
    const title = media.title?.english || media.title?.romaji || 'Untitled';
    const cover = media.coverImage?.extraLarge || media.coverImage?.large || POSTER_PLACEHOLDER_LARGE;
    const studio = media.studios?.nodes?.[0]?.name || scheduleAnime?.studios?.[0]?.name || 'Studio TBA';
    const expected = media.episodes || scheduleAnime?.episodes ? `${media.episodes || scheduleAnime.episodes} episodes` : 'Episode count TBA';
    const format = String(media.format || scheduleAnime?.mediaTypes?.[0]?.name || 'TBA').replace(/_/g, ' ');
    const description = cleanAniListDescription(media.description || scheduleAnime?.description);
    const genres = Array.isArray(media.genres) && media.genres.length > 0 ? media.genres.slice(0, 8) : [];
    const episode = media.calculatedEpisode || media.nextAiringEpisode?.episode || null;
    const streamPlatforms = [
        ...(getAnimeScheduleStreamPlatforms(scheduleAnime) || []),
        ...(media.streamingPlatforms || [])
    ].filter((platform, index, list) => list.findIndex((item) => item.key === platform.key) === index);
    const modalPlatforms = streamPlatforms.map((platform) => {
        let iconUrl = platform.icon;
        let platformKey = platform.key;
        if (platform.key === 'crunchyroll' || platform.key === 'crunchyroll-short') {
            iconUrl = 'icons/Crunchyroll-Logo.wine.svg';
            platformKey = 'crunchyroll';
        } else if (platform.key === 'netflix' || platform.key === 'netflix-short') {
            iconUrl = 'icons/netflix long.svg';
            platformKey = 'netflix';
        } else if (platform.key === 'iqiyi' || platform.key === 'iqiyi-short') {
            iconUrl = 'icons/IQ.svg';
            platformKey = 'iqiyi';
        } else if (platform.key === 'tencent' || platform.key === 'tencent-short') {
            iconUrl = 'icons/tencent-video-icon-seeklogo.svg';
            platformKey = 'tencent';
        }
        return { ...platform, icon: iconUrl, key: platformKey };
    });
    const platformRows = modalPlatforms.length > 0
        ? modalPlatforms.map((platform) => renderPlatformIcon(platform, true)).join('')
        : renderPlatformIcon({ key: 'default', short: '?', name: 'Streaming TBA' }, true);
    const jpTime = getSeasonalScheduleTime(scheduleAnime, media, 'raw');
    const subTime = getSeasonalScheduleTime(scheduleAnime, media, 'sub');
    const dubTime = getSeasonalScheduleTime(scheduleAnime, media, 'dub');
    const premier = scheduleAnime?.premier && !String(scheduleAnime.premier).startsWith('0001-')
        ? formatSeasonalDate(Date.parse(scheduleAnime.premier) / 1000)
        : formatSeasonalDate(media.startTimestamp);

    const statusLabels = {
        watching: 'Watching',
        completed: 'Completed',
        on_hold: 'On Hold',
        dropped: 'Dropped',
        plan_to_watch: 'Added on Planning to Watch'
    };

    let buttonLabel = 'Slide to add into Watch Later';
    let isDisabled = false;
    let ariaLabel = 'Slide to add into Watch Later';

    if (entry && entry.status !== 'plan_to_watch') {
        isDisabled = true;
        const total = entry.total_eps || '?';
        const statusLabel = statusLabels[entry.status] || entry.status;
        buttonLabel = `${statusLabel} - Ep ${entry.eps}/${total}`;
        ariaLabel = buttonLabel;
    } else if (isPlanned) {
        buttonLabel = 'Added on Planning to Watch';
        ariaLabel = 'Slide back to delete from Watchlist';
    }

    const focusCountdownAt = getNextAiringTimestamp(media, scheduleAnime);

    seasonalFocus.innerHTML = `
        <div class="seasonal-sheet">
            <div class="seasonal-sheet-hero">
                <img class="seasonal-focus-poster" src="${escapeHtml(cover)}" data-fallback-src="${POSTER_PLACEHOLDER_LARGE}" alt="">
            </div>
            <div class="seasonal-focus-body">
                <button class="seasonal-focus-back" type="button" id="seasonal-focus-back" aria-label="Close details"><svg fill="none" viewBox="0 0 24 24" stroke-width="2.5"><path stroke-linecap="round" stroke-linejoin="round" d="M19.5 8.25l-7.5 7.5-7.5-7.5" /></svg></button>
                <div class="modal-global-header">
                    <div class="kicker-row">
                        <div class="seasonal-focus-kicker">${escapeHtml(media.status === 'NOT_YET_RELEASED' ? 'Upcoming' : String(media.status || 'Upcoming').replace(/_/g, ' '))}</div>
                    </div>
                    <div class="seasonal-focus-title">${escapeHtml(title)}</div>
                    <div class="netflix-specs-table">
                        <div class="netflix-spec-col">
                            <div class="specs-headers">Studio</div>
                            <div class="specs-values" title="${escapeHtml(studio)}">${escapeHtml(studio)}</div>
                        </div>
                        <div class="netflix-spec-col">
                            <div class="specs-headers">Format</div>
                            <div class="specs-values">${escapeHtml(format)}</div>
                        </div>
                        <div class="netflix-spec-col">
                            <div class="specs-headers">Expected</div>
                            <div class="specs-values">${escapeHtml(expected)}</div>
                        </div>
                    </div>
                    <div class="seasonal-countdown" data-countdown-at="${focusCountdownAt || ''}" ${episode ? `data-episode-number="${episode}"` : ''}>
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" style="display:inline-block; margin-right:4px;">
                            <circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline>
                        </svg>
                        ${episode ? `Ep ${episode} • ` : ''}${escapeHtml(formatSeasonalCountdown(focusCountdownAt))}
                    </div>
                </div>

                <div class="modal-split-columns">
                    <div class="body-main-content">
                        <div class="seasonal-description">${escapeHtml(description)}</div>
                    </div>
                    <div class="body-side-panel">
                        <div class="netflix-sidebar-info">
                            ${genres.length ? `
                            <div class="netflix-list-item">
                                <span class="netflix-label">Genres:</span>
                                <span class="netflix-value">${escapeHtml(genres.join(', '))}</span>
                            </div>` : ''}
                            <div class="netflix-list-item">
                                <span class="netflix-label">Plan to Watch:</span>
                                <span class="netflix-value">${escapeHtml(formatPlanningCount(media.planningCount))}</span>
                            </div>
                            <div class="netflix-list-item">
                                <span class="netflix-label">Premiere:</span>
                                <span class="netflix-value">${escapeHtml(premier)}</span>
                            </div>
                            <div class="netflix-list-item schedule-list-item">
                                <span class="netflix-label">Airing Schedule:</span>
                                <div class="netflix-schedule-list">
                                    <div class="netflix-sched-row">
                                        <span class="sched-lang">Raw JP:</span>
                                        <span class="sched-time">${escapeHtml(jpTime)}</span>
                                    </div>
                                    <div class="netflix-sched-row active">
                                        <span class="sched-lang">Subtitled:</span>
                                        <span class="sched-time">${escapeHtml(subTime)}</span>
                                    </div>
                                    <div class="netflix-sched-row">
                                        <span class="sched-lang">Dubbed:</span>
                                        <span class="sched-time">${escapeHtml(dubTime)}</span>
                                    </div>
                                </div>
                            </div>
                            <div class="netflix-list-item platform-list-item">
                                <span class="netflix-label">Available in:</span>
                                <div class="netflix-platforms-row">
                                    ${platformRows}
                                </div>
                            </div>
                        </div>
                    </div>
                </div>

                <button class="seasonal-plan-slider${isPlanned || isDisabled ? ' added' : ''}" type="button" data-label="${escapeHtml(buttonLabel)}" data-plan-id="${media.id}" data-mal-id="${media.idMal || ''}" data-title="${escapeHtml(title)}" aria-label="${escapeHtml(ariaLabel)}"${isDisabled ? ' disabled' : ''}>
                    <span class="seasonal-slider-arrows" aria-hidden="true">
                        <svg viewBox="0 0 24 24"><path d="m9 18 6-6-6-6"></path></svg>
                        <svg viewBox="0 0 24 24"><path d="m9 18 6-6-6-6"></path></svg>
                        <svg viewBox="0 0 24 24"><path d="m9 18 6-6-6-6"></path></svg>
                    </span>
                </button>
            </div>
        </div>
    `;
    seasonalFocus.setAttribute('aria-hidden', 'false');
    seasonalFocus.removeAttribute('inert');
    if (seasonalStage.classList.contains('detail-open')) {
        seasonalStage.classList.add('detail-open');
    } else {
        seasonalStage.classList.remove('detail-open');
        requestAnimationFrame(() => {
            if (selectedSeasonalId === Number(media.id)) seasonalStage.classList.add('detail-open');
        });
    }
    attachImageFallback(seasonalFocus.querySelector('.seasonal-focus-poster'), POSTER_PLACEHOLDER_LARGE);
    const slider = seasonalFocus.querySelector('.seasonal-plan-slider');
    requestAnimationFrame(() => setSeasonalSliderRestState(slider));
    updateSeasonalCountdowns();
}

async function openSeasonalFocus(mediaId) {
    const media = seasonalLineupCache?.items?.find((item) => Number(item.id) === Number(mediaId));
    if (!media) return;
    selectedSeasonalId = Number(mediaId);
    openSeasonalFocusShell(media);
    const [scheduleAnime, storage] = await Promise.all([
        fetchAnimeScheduleSeasonalInfo(media),
        new Promise((resolve) => chrome.storage.local.get(['syncMemory'], resolve))
    ]);
    const syncMemory = storage?.syncMemory || {};

    if (selectedSeasonalId === Number(mediaId)) {
        renderSeasonalFocus(media, scheduleAnime, syncMemory);

        const isLocalPlanned = (isSeasonalPlanned(media.id) || isMediaInSyncMemory(media, syncMemory)) && !seasonalRemovedIds.has(getSeasonalPlanKey(media.id));
        if (!isLocalPlanned) {
            chrome.runtime.sendMessage({
                action: 'check_live_watchlist_status',
                anilist_id: media.id,
                mal_id: media.idMal
            }, (response) => {
                if (response?.success && response.status && selectedSeasonalId === Number(mediaId)) {
                    const key = getSeasonalPlanKey(media.id);
                    if (key) {
                        seasonalPlannedIds.add(key);
                        saveSeasonalPlannedIds();
                    }
                    const slider = seasonalFocus.querySelector('.seasonal-plan-slider');
                    if (slider && !slider.classList.contains('added')) {
                        slider.classList.add('added');
                        slider.dataset.label = 'Added on Planning to Watch';
                        slider.setAttribute('aria-label', 'Slide back to delete from Watchlist');
                        setSeasonalSliderX(slider, getSeasonalSliderMaxX(slider));
                        setSeasonalSliderRestState(slider);
                    }
                }
            });
        }
    }
}

function updateSeasonalCountdowns() {
    if (!seasonalGrid && !seasonalFocus) return;
    const now = Date.now();
    [seasonalGrid, seasonalFocus].filter(Boolean).forEach((root) => root.querySelectorAll('[data-countdown-at]').forEach((node) => {
        if (node.dataset.countdownMode === 'compact') {
            const countdownText = formatSeasonalCountdownCompact(node.dataset.countdownAt, now);
            const ep = node.dataset.episodeNumber;
            node.innerText = ep ? `Ep ${ep} • ${countdownText}` : countdownText;
        } else {
            const text = formatSeasonalCountdown(node.dataset.countdownAt, now);
            const ep = node.dataset.episodeNumber;
            const prefix = ep ? `Ep ${ep} • ` : '';
            node.innerHTML = `
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" style="display:inline-block; margin-right:4px;">
                    <circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline>
                </svg>
                ${prefix}${text}
            `;
        }
    }));
}

function updateSeasonalDatePill() {
    if (!seasonalGrid || !seasonalDatePill || !seasonalStage) return;
    const groups = [...seasonalGrid.querySelectorAll('.seasonal-date-group')];
    if (groups.length === 0) {
        seasonalStage.classList.remove('has-date');
        seasonalDatePill.innerText = '';
        return;
    }
    const gridTop = seasonalGrid.getBoundingClientRect().top;
    const active = groups.reduce((best, group) => {
        const distance = Math.abs(group.getBoundingClientRect().top - gridTop - 38);
        return !best || distance < best.distance ? { group, distance } : best;
    }, null)?.group || groups[0];
    seasonalDatePill.innerText = active.dataset.dateLabel || '';
    seasonalStage.classList.toggle('has-date', Boolean(seasonalDatePill.innerText));
}

function getSeasonalGridPages() {
    return seasonalGrid ? [...seasonalGrid.querySelectorAll('.seasonal-date-group')] : [];
}

function getSeasonalGridSnapOffset() {
    if (!seasonalGrid) return 0;
    const value = parseFloat(getComputedStyle(seasonalGrid).scrollPaddingTop || '0');
    return Number.isFinite(value) ? value : 0;
}

function getSeasonalGridPageTop(group) {
    if (!seasonalGrid || !group) return 0;
    return Math.max(0, group.offsetTop - getSeasonalGridSnapOffset());
}

function getCurrentSeasonalGridPageIndex() {
    const pages = getSeasonalGridPages();
    if (!seasonalGrid || pages.length === 0) return -1;
    const currentTop = seasonalGrid.scrollTop;
    let bestIndex = 0;
    let bestDistance = Infinity;
    pages.forEach((page, index) => {
        const distance = Math.abs(getSeasonalGridPageTop(page) - currentTop);
        if (distance < bestDistance) {
            bestDistance = distance;
            bestIndex = index;
        }
    });
    return bestIndex;
}

function scrollSeasonalGridPage(direction, options = {}) {
    if (!seasonalGrid || seasonalStage?.classList.contains('detail-open')) return false;
    const pages = getSeasonalGridPages();
    if (pages.length === 0) return false;
    if (options.lockKeyboard && seasonalGridKeyScrollLocked) return false;

    const baseIndex = options.lockKeyboard
        ? getCurrentSeasonalGridPageIndex()
        : (seasonalGridScrollTargetIndex !== null
            ? seasonalGridScrollTargetIndex
            : getCurrentSeasonalGridPageIndex());
    const nextIndex = Math.max(0, Math.min(pages.length - 1, baseIndex + direction));
    if (nextIndex === baseIndex) return false;
    if (options.lockKeyboard) seasonalGridKeyScrollLocked = true;
    seasonalGridScrollTargetIndex = nextIndex;
    seasonalGrid.scrollTo({ top: getSeasonalGridPageTop(pages[nextIndex]), behavior: 'smooth' });
    requestAnimationFrame(updateSeasonalDatePill);
    clearTimeout(seasonalGridScrollResetTimer);
    seasonalGridScrollResetTimer = setTimeout(() => {
        seasonalGridScrollTargetIndex = null;
        seasonalGridKeyScrollLocked = false;
        updateSeasonalDatePill();
    }, 360);
    return true;
}

function startSeasonalCountdowns() {
    if (seasonalCountdownTimer) clearInterval(seasonalCountdownTimer);
    seasonalCountdownTimer = setInterval(updateSeasonalCountdowns, 1000);
}

function stopSeasonalCountdowns() {
    if (seasonalCountdownTimer) clearInterval(seasonalCountdownTimer);
    seasonalCountdownTimer = null;
}

function getSeasonalSliderMaxX(slider) {
    if (!slider) return 0;
    return Math.max(0, slider.clientWidth - 82);
}

function setSeasonalSliderX(slider, value) {
    if (!slider) return;
    const x = Math.max(0, Math.min(getSeasonalSliderMaxX(slider), Number(value) || 0));
    slider.style.setProperty('--slide-knob-x', `${x}px`);
}

function setSeasonalSliderRestState(slider) {
    if (!slider) return;
    slider.classList.remove('dragging', 'show-hint', 'deleting');
    if (slider.disabled) {
        setSeasonalSliderX(slider, getSeasonalSliderMaxX(slider));
        return;
    }
    if (slider.classList.contains('added')) {
        slider.dataset.label = 'Added on Planning to Watch';
        slider.setAttribute('aria-label', 'Slide back to delete from Watchlist');
        setSeasonalSliderX(slider, getSeasonalSliderMaxX(slider));
    } else {
        slider.dataset.label = 'Slide to add into Watch Later';
        slider.setAttribute('aria-label', 'Slide to add into Watch Later');
        setSeasonalSliderX(slider, 0);
    }
}

function triggerSeasonalPlanSlider(slider) {
    if (!slider || slider.disabled || slider.classList.contains('added')) return;
    setSeasonalSliderX(slider, getSeasonalSliderMaxX(slider));
    addSeasonalPlanToWatch(slider.dataset.planId, slider.dataset.malId, slider.dataset.title, slider);
}

function triggerSeasonalPlanRemove(slider) {
    if (!slider || slider.disabled || !slider.classList.contains('added')) return;
    setSeasonalSliderX(slider, 0);
    removeSeasonalPlanToWatch(slider.dataset.planId, slider.dataset.malId, slider.dataset.title, slider);
}

function renderSeasonalLoading() {
    return `
        <div class="seasonal-loading">
            <div class="seasonal-wifi-loader" aria-label="Loading lineup">
                <svg class="circle-outer" viewBox="0 0 86 86">
                    <circle class="back" cx="43" cy="43" r="40"></circle>
                    <circle class="front" cx="43" cy="43" r="40"></circle>
                </svg>
                <svg class="circle-middle" viewBox="0 0 60 60">
                    <circle class="back" cx="30" cy="30" r="27"></circle>
                    <circle class="front" cx="30" cy="30" r="27"></circle>
                </svg>
                <svg class="circle-inner" viewBox="0 0 34 34">
                    <circle class="back" cx="17" cy="17" r="14"></circle>
                    <circle class="front" cx="17" cy="17" r="14"></circle>
                </svg>
                <div class="text" data-text="loading"></div>
            </div>
        </div>
    `;
}

async function showSeasonalLineup(options = {}) {
    syncFilterDropdownUI();
    applyScreenState('seasonal');
    if (!options.skipState) saveUIState('seasonal');
    seasonalGrid.innerHTML = renderSeasonalLoading();
    if (seasonalStage) seasonalStage.classList.remove('has-date');
    if (seasonalDatePill) seasonalDatePill.innerText = '';
    startSeasonalCountdowns();
    const target = getUpcomingAnimeSeason();
    seasonalTitle.innerText = `${target.label} ${target.year} Lineup`;
    seasonalSubtitle.innerText = 'Fetching AniList season data';
    btnSeasonalLineup.innerText = `${target.label} ${target.year} Lineup`;
    try {
        const cache = await fetchSeasonalLineup(Boolean(options.force));
        renderSeasonalLineup(cache);
    } catch (error) {
        seasonalSubtitle.innerText = 'Lineup unavailable';
        seasonalGrid.innerHTML = `<div class="seasonal-empty">${escapeHtml(error?.message || 'Could not load lineup.')}</div>`;
    }
}

function addSeasonalPlanToWatch(mediaId, malId, title, button) {
    if (!mediaId) return;
    const original = button?.dataset?.label || button?.innerText || 'Slide to add into Watch Later';
    if (button) {
        button.disabled = true;
        button.dataset.label = 'Adding...';
        setSeasonalSliderX(button, getSeasonalSliderMaxX(button));
    }
    chrome.runtime.sendMessage({
        action: 'seasonal_plan_to_watch',
        anilist_id: Number(mediaId),
        mal_id: malId ? Number(malId) : null,
        title
    }, (res) => {
        if (res?.success) {
            const key = getSeasonalPlanKey(mediaId);
            if (key) {
                seasonalPlannedIds.add(key);
                seasonalRemovedIds.delete(key);
                saveSeasonalPlannedIds();
            }
        }
        if (button) {
            button.disabled = false;
            button.dataset.label = res?.success ? 'Added on Planning to Watch' : original;
            button.classList.toggle('added', Boolean(res?.success));
            setSeasonalSliderX(button, res?.success ? getSeasonalSliderMaxX(button) : 0);
            setSeasonalSliderRestState(button);
        }
        if (res?.success) showToast('success', 'Added to Plan to Watch.');
        else showToast('error', res?.error || 'Could not update Plan to Watch.');
    });
}

function removeSeasonalPlanToWatch(mediaId, malId, title, button) {
    if (!mediaId) return;
    if (button) {
        button.disabled = true;
        button.classList.add('deleting');
        button.dataset.label = 'Deleting...';
        setSeasonalSliderX(button, 0);
    }
    chrome.runtime.sendMessage({
        action: 'seasonal_remove_plan_to_watch',
        anilist_id: Number(mediaId),
        mal_id: malId ? Number(malId) : null,
        title
    }, (res) => {
        if (res?.success) {
            const key = getSeasonalPlanKey(mediaId);
            if (key) {
                seasonalPlannedIds.delete(key);
                seasonalRemovedIds.add(key);
                saveSeasonalPlannedIds();
            }
        }
        if (button) {
            button.disabled = false;
            button.classList.toggle('added', !res?.success);
            button.classList.remove('deleting');
            setSeasonalSliderRestState(button);
        }
        if (res?.success) showToast('success', 'Removed from Watchlist.');
        else showToast('error', res?.error || 'Could not remove from Watchlist.');
    });
}

btnSeasonalLineup?.addEventListener('click', () => showSeasonalLineup());
btnSeasonalRefresh?.addEventListener('click', () => showSeasonalLineup({ force: true }));

function syncFilterDropdownUI() {
    if (!seasonalFilterDropdown) return;

    // 1. Sync Scope Pills
    const scopePills = seasonalFilterDropdown.querySelectorAll('[data-filter-type="scope"]');
    scopePills.forEach((pill) => {
        const val = pill.getAttribute('data-value');
        pill.classList.toggle('active', seasonalFilters.scope === val);
    });

    // 2. Sync Format Pills
    const formatPills = seasonalFilterDropdown.querySelectorAll('[data-filter-type="format"]');
    formatPills.forEach((pill) => {
        const val = pill.getAttribute('data-value');
        pill.classList.toggle('active', seasonalFilters.format === val);
    });

    // 3. Sync Platform Checkboxes
    const platformChecks = seasonalFilterDropdown.querySelectorAll('input[data-filter-type="platform"]');
    platformChecks.forEach((check) => {
        const val = check.getAttribute('data-value');
        check.checked = seasonalFilters.platforms.includes(val);
    });

    // 4. Sync Mature Restriction Checkbox
    const matureCheck = document.getElementById('filter-mature-only');
    if (matureCheck) {
        matureCheck.checked = seasonalFilters.matureOnly;
    }
}

function saveSeasonalFilters() {
    chrome.storage.local.set({ [SEASONAL_FILTERS_KEY]: seasonalFilters });
}

btnSeasonalFilter?.addEventListener('click', (event) => {
    event.stopPropagation();
    const isShowing = seasonalFilterDropdown.classList.contains('show');
    if (isShowing) {
        seasonalFilterDropdown.classList.remove('show');
        seasonalFilterDropdown.setAttribute('aria-hidden', 'true');
        btnSeasonalFilter.classList.remove('active');
    } else {
        syncFilterDropdownUI();
        seasonalFilterDropdown.classList.add('show');
        seasonalFilterDropdown.removeAttribute('aria-hidden');
        btnSeasonalFilter.classList.add('active');
    }
});

// Close filter dropdown if clicked outside
document.addEventListener('click', (event) => {
    if (!seasonalFilterDropdown || !btnSeasonalFilter) return;
    if (!seasonalFilterDropdown.contains(event.target) && !btnSeasonalFilter.contains(event.target)) {
        if (seasonalFilterDropdown.classList.contains('show')) {
            seasonalFilterDropdown.classList.remove('show');
            seasonalFilterDropdown.setAttribute('aria-hidden', 'true');
            btnSeasonalFilter.classList.remove('active');
        }
    }
});

// Event delegation inside filter dropdown
seasonalFilterDropdown?.addEventListener('click', (event) => {
    const pill = event.target.closest('.filter-pill');
    if (pill) {
        const type = pill.getAttribute('data-filter-type');
        const val = pill.getAttribute('data-value');
        if (type === 'scope') {
            seasonalFilters.scope = val;
        } else if (type === 'format') {
            seasonalFilters.format = val;
        }
        syncFilterDropdownUI();
        saveSeasonalFilters();
        showSeasonalLineup({ force: false, skipState: true });
        return;
    }
});

// Handle checkboxes change inside filter dropdown
seasonalFilterDropdown?.addEventListener('change', (event) => {
    const input = event.target;
    if (!input) return;

    if (input.getAttribute('data-filter-type') === 'platform') {
        const val = input.getAttribute('data-value');
        const allPlatformsList = ['crunchyroll', 'netflix', 'hidive', 'disney', 'prime', 'tencent', 'oceanveil'];
        if (val === 'all') {
            if (input.checked) {
                seasonalFilters.platforms = ['all', ...allPlatformsList];
            } else {
                seasonalFilters.platforms = [];
            }
        } else {
            if (input.checked) {
                if (!seasonalFilters.platforms.includes(val)) {
                    seasonalFilters.platforms.push(val);
                }
                const hasAllIndiv = allPlatformsList.every((p) => seasonalFilters.platforms.includes(p));
                if (hasAllIndiv && !seasonalFilters.platforms.includes('all')) {
                    seasonalFilters.platforms.push('all');
                }
            } else {
                seasonalFilters.platforms = seasonalFilters.platforms.filter((p) => p !== val && p !== 'all');
            }
        }
        syncFilterDropdownUI();
        saveSeasonalFilters();
        if (seasonalLineupCache) {
            renderSeasonalLineup(seasonalLineupCache);
        }
    } else if (input.id === 'filter-mature-only') {
        seasonalFilters.matureOnly = input.checked;
        saveSeasonalFilters();
        if (seasonalLineupCache) {
            renderSeasonalLineup(seasonalLineupCache);
        }
    }
});

btnSeasonalBack?.addEventListener('click', () => {
    stopSeasonalCountdowns();
    closeSeasonalFocus();
    applyScreenState('menu');
    saveUIState('menu');
});
seasonalGrid?.addEventListener('click', (event) => {
    const card = event.target.closest('.seasonal-card');
    if (!card) return;
    openSeasonalFocus(card.dataset.seasonalId);
});
seasonalGrid?.addEventListener('scroll', () => {
    requestAnimationFrame(updateSeasonalDatePill);
});
seasonalGrid?.addEventListener('wheel', (event) => {
    if (seasonalStage?.classList.contains('detail-open')) return;
    if (Math.abs(event.deltaY) < 8) return;
    event.preventDefault();
    const now = Date.now();
    if (now - seasonalGridLastWheelAt < 130) return;
    seasonalGridLastWheelAt = now;
    const direction = event.deltaY > 0 ? 1 : -1;
    scrollSeasonalGridPage(direction);
}, { passive: false });
document.addEventListener('keydown', (event) => {
    if (!screenSeasonal?.classList.contains('active')) return;
    if (seasonalStage?.classList.contains('detail-open')) return;
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
    const target = event.target;
    if (target && target.closest?.('input, textarea, select, [contenteditable="true"]')) return;
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'PageDown' && event.key !== 'PageUp') return;
    event.preventDefault();
    scrollSeasonalGridPage(event.key === 'ArrowDown' || event.key === 'PageDown' ? 1 : -1, { lockKeyboard: true });
}, { capture: true });
seasonalFocus?.addEventListener('click', (event) => {
    if (!event.target.closest('.seasonal-sheet')) {
        closeSeasonalFocus();
        return;
    }
    if (event.target.closest('#seasonal-focus-back')) {
        closeSeasonalFocus();
        return;
    }
    const slider = event.target.closest('.seasonal-plan-slider');
    if (!slider || slider.disabled) return;
    slider.classList.add('show-hint');
    setTimeout(() => slider.classList.remove('show-hint'), 650);
});
seasonalFocus?.addEventListener('pointerdown', (event) => {
    if (!event.target.closest('.seasonal-sheet')) {
        closeSeasonalFocus();
        return;
    }
    const slider = event.target.closest('.seasonal-plan-slider');
    if (!slider || slider.disabled) return;
    const isAdded = slider.classList.contains('added');
    const maxX = getSeasonalSliderMaxX(slider);
    slider.classList.add('dragging', 'show-hint');
    slider.classList.toggle('deleting', isAdded);
    slider.dataset.label = isAdded ? 'Slide to delete from Watchlist' : 'Slide to add into Watch Later';
    if (isAdded) setSeasonalSliderX(slider, maxX);
    seasonalPlanDrag = {
        slider,
        pointerId: event.pointerId,
        startX: event.clientX,
        maxX,
        moved: false,
        wasAdded: isAdded
    };
    slider.setPointerCapture?.(event.pointerId);
});
seasonalFocus?.addEventListener('pointermove', (event) => {
    if (!seasonalPlanDrag || seasonalPlanDrag.pointerId !== event.pointerId) return;
    const delta = event.clientX - seasonalPlanDrag.startX;
    if (Math.abs(delta) > 3) seasonalPlanDrag.moved = true;
    const nextX = seasonalPlanDrag.wasAdded ? seasonalPlanDrag.maxX + delta : delta;
    setSeasonalSliderX(seasonalPlanDrag.slider, nextX);
});
seasonalFocus?.addEventListener('pointerup', (event) => {
    if (!seasonalPlanDrag || seasonalPlanDrag.pointerId !== event.pointerId) return;
    const drag = seasonalPlanDrag;
    seasonalPlanDrag = null;
    drag.slider.classList.remove('dragging', 'show-hint');
    drag.slider.releasePointerCapture?.(event.pointerId);
    const current = Number.parseFloat(drag.slider.style.getPropertyValue('--slide-knob-x')) || 0;
    if (drag.wasAdded) {
        if (current <= drag.maxX * 0.32) {
            triggerSeasonalPlanRemove(drag.slider);
        } else {
            setSeasonalSliderRestState(drag.slider);
        }
    } else if (current >= drag.maxX * 0.68) {
        triggerSeasonalPlanSlider(drag.slider);
    } else {
        setSeasonalSliderRestState(drag.slider);
    }
});
seasonalFocus?.addEventListener('pointercancel', (event) => {
    if (!seasonalPlanDrag || seasonalPlanDrag.pointerId !== event.pointerId) return;
    setSeasonalSliderRestState(seasonalPlanDrag.slider);
    seasonalPlanDrag = null;
});
seasonalFocus?.addEventListener('wheel', (event) => {
    if (!selectedSeasonalId || !seasonalStage?.classList.contains('detail-open')) return;
    const body = event.target.closest('.seasonal-focus-body');
    if (!body) return;
    const sheet = body.closest('.seasonal-sheet');
    if (body.scrollTop <= 0 && event.deltaY < 0) {
        seasonalSheetOverscroll += Math.abs(event.deltaY);
        if (sheet) {
            const translateOffset = Math.min(seasonalSheetOverscroll * 0.35, 25);
            sheet.style.transition = 'transform 0.22s cubic-bezier(0.25, 0.46, 0.45, 0.94)';
            sheet.style.transform = `translateY(${translateOffset}px)`;
        }
        clearTimeout(seasonalGlowTimeout);
        seasonalGlowTimeout = setTimeout(() => {
            if (sheet) {
                sheet.style.transition = 'transform 0.4s cubic-bezier(0.175, 0.885, 0.32, 1.275)';
                sheet.style.transform = 'translateY(0)';
            }
            seasonalSheetOverscroll = 0;
        }, 150);

        if (seasonalSheetOverscroll > 70) {
            event.preventDefault();
            clearTimeout(seasonalGlowTimeout);
            seasonalSheetOverscroll = 0;
            closeSeasonalFocus();
        }
    } else {
        seasonalSheetOverscroll = 0;
        if (sheet && sheet.style.transform && sheet.style.transform !== 'translateY(0px)') {
            sheet.style.transition = 'transform 0.4s cubic-bezier(0.175, 0.885, 0.32, 1.275)';
            sheet.style.transform = 'translateY(0)';
        }
    }
}, { passive: false });
document.addEventListener('click', (event) => {
    if (!selectedSeasonalId || !seasonalStage?.classList.contains('detail-open')) return;
    if (event.target.closest('.seasonal-sheet')) return;
    if (event.target.closest('.seasonal-card')) return;
    closeSeasonalFocus();
}, true);
if (btnSeasonalLineup) {
    const initialSeasonTarget = getUpcomingAnimeSeason();
    btnSeasonalLineup.innerText = `${initialSeasonTarget.label} ${initialSeasonTarget.year} Lineup`;
}

document.getElementById('btn-back').addEventListener('click', () => {
    chrome.runtime.sendMessage({ action: "cancel_sync" });
    dashboardIsProcessing = false;
    setTimeout(() => {
        applyScreenState('menu');
        saveUIState('menu');
    }, 500);
});

function openModal(pillData) {
    setModalContainerOpen(true);
    stopModalStatRotation();
    currentActivePill = pillData;
    const modalDetailsRequestId = ++activeModalDetailsRequestId;
    const isSequelHint = Boolean(pillData.is_sequel_hint);
    const watchOrderType = pillData.watch_order_type || (isSequelHint ? 'main_next' : null);
    resetModalDescriptionScroll();

    modalTitle.innerText = pillData.title;
    updateModalTitleTooltipState(pillData.title);
    modalCover.dataset.fallbackSrc = pillData.cover || POSTER_PLACEHOLDER_LARGE;
    modalCover.src = pillData.coverLg || pillData.cover || POSTER_PLACEHOLDER_LARGE;
    attachImageFallback(modalCover, POSTER_PLACEHOLDER_LARGE);
    if (modalMalLink) {
        const hasMalId = pillData.mal_id !== undefined && pillData.mal_id !== null && pillData.mal_id !== 'undefined';
        modalMalLink.href = hasMalId ? `https://myanimelist.net/anime/${encodeURIComponent(pillData.mal_id)}` : '#';
        modalMalLink.classList.toggle('disabled', !hasMalId);
        modalMalLink.setAttribute('aria-disabled', String(!hasMalId));
    }
    if (modalAniListLink) {
        const hasAniListId = pillData.anilist_id !== undefined && pillData.anilist_id !== null && pillData.anilist_id !== 'undefined';
        modalAniListLink.href = hasAniListId ? `https://anilist.co/anime/${encodeURIComponent(pillData.anilist_id)}` : '#';
        modalAniListLink.classList.toggle('disabled', !hasAniListId);
        modalAniListLink.setAttribute('aria-disabled', String(!hasAniListId));
    }

    modalEpsInput.value = pillData.eps;
    if (String(pillData.eps).length > 2) {
        modalEpsInput.style.fontSize = '16px';
        modalEpsTotal.style.fontSize = '14px';
    } else {
        modalEpsInput.style.fontSize = '24px';
        modalEpsTotal.style.fontSize = '18px';
    }
    modalEpsTotal.innerText = `/ ${pillData.total_eps || '?'}`;
    btnSaveEps.style.display = 'none';
    if (sequelStartPanel) {
        sequelStartPanel.style.display = isSequelHint ? 'flex' : 'none';
        if (isSequelHint) {
            const panelCopy = {
                story_movie: {
                    title: 'Related movie',
                    sub: 'This story movie releases before the next sequel.'
                },
                optional: {
                    title: 'Optional entry',
                    sub: 'You can add this OVA/special or continue to the sequel.'
                },
                main_next: {
                    title: 'Start watching?',
                    sub: 'This sequel is already released according to AniList.'
                }
            };
            const copy = panelCopy[watchOrderType] || panelCopy.main_next;
            if (sequelStartTitle) sequelStartTitle.innerText = copy.title;
            if (sequelStartSub) sequelStartSub.innerText = copy.sub;
            if (btnStartSequel) btnStartSequel.innerText = watchOrderType === 'optional' ? 'Add Optional' : 'Add';
        }
    }
    if (modalControlsRow) modalControlsRow.style.display = isSequelHint ? 'none' : 'flex';
    if (btnFixMatch) btnFixMatch.style.display = isSequelHint ? 'none' : 'block';
    if (modalDeleteEntryBtn) modalDeleteEntryBtn.style.display = isSequelHint ? 'none' : 'flex';

    btnStatusToggle.innerText = statusTextMap[pillData.status] || 'Watching';
    const targetRadio = document.querySelector(`input[name="status-radio"][value="${pillData.status}"]`);
    if (targetRadio) targetRadio.checked = true;
    const ratingToggleLabel = document.getElementById('radial-toggle-label');
    ratingToggleLabel.innerText = pillData.userRating && pillData.userRating !== '➕' ? pillData.userRating : '➕';
    document.getElementById('modal-loader').style.display = 'flex';
    document.getElementById('modal-details-content').style.opacity = '0';
    if (modalPop) modalPop.innerText = '--';
    if (modalPopLabel) modalPopLabel.innerText = 'Popularity';
    setModalBroadcastLabel('N/A');
    setModalDelayMessage(shouldShowDelayState(pillData) ? (pillData.anime_schedule_delay_text || '') : '');

    chrome.runtime.sendMessage({ action: "fetch_mal_details", mal_id: pillData.mal_id, anilist_id: pillData.anilist_id, series_id: pillData.series_id, request_id: modalDetailsRequestId });

    const ratingToggleBtn = document.querySelector('.menu-tooltip .toggle');
    const ratingLabel = document.querySelector('.controls-header-row span.control-label');

    if (!isSequelHint && pillData.status === 'completed' && (!pillData.userRating || pillData.userRating === '➕')) {
        ratingToggleBtn.classList.add('rating-glow-active');
        if (ratingLabel) ratingLabel.classList.add('rating-text-shine');
    } else {
        ratingToggleBtn.classList.remove('rating-glow-active');
        if (ratingLabel) ratingLabel.classList.remove('rating-text-shine');
    }
    setDetailModalOpen(true);
    maybeStartQuickStartTour('modal', 450);
}

function clearDeferredModalContainerRelease() {
    modalContainerReleaseToken++;
    if (modalContainerReleaseTimer) {
        clearTimeout(modalContainerReleaseTimer);
        modalContainerReleaseTimer = null;
    }
}

function releaseModalContainerWhenSettled(modalElement) {
    if (!appContainer) return;
    clearDeferredModalContainerRelease();
    const releaseToken = modalContainerReleaseToken;
    const release = () => {
        if (releaseToken !== modalContainerReleaseToken) return;
        modalContainerReleaseTimer = null;
        if (detailModal?.dataset.closing) {
            detailModal.inert = true;
            detailModal.setAttribute('aria-hidden', 'true');
        }
        if (searchModal?.dataset.closing) {
            searchModal.inert = true;
            searchModal.setAttribute('aria-hidden', 'true');
        }
        detailModal?.removeAttribute('data-closing');
        searchModal?.removeAttribute('data-closing');
        if (!detailModal?.classList.contains('active') && !searchModal?.classList.contains('active')) {
            appContainer.classList.remove('modal-open');
            resumeVisualThemeAnimationsAfterModal();
        }
    };
    const onTransitionEnd = (event) => {
        if (event.target !== modalElement || event.propertyName !== 'transform') return;
        modalElement.removeEventListener('transitionend', onTransitionEnd);
        if (modalContainerReleaseTimer) {
            clearTimeout(modalContainerReleaseTimer);
            modalContainerReleaseTimer = null;
        }
        release();
    };

    modalElement?.addEventListener('transitionend', onTransitionEnd);
    modalContainerReleaseTimer = setTimeout(() => {
        modalElement?.removeEventListener('transitionend', onTransitionEnd);
        release();
    }, 450);
}

function setDetailModalOpen(isOpen) {
    if (isOpen) {
        if (detailModalCleanupTimer) {
            clearTimeout(detailModalCleanupTimer);
            detailModalCleanupTimer = null;
        }
        detailModal.classList.remove('modal-closing');
        detailModal.removeAttribute('data-closing');
        detailModal.classList.add('active');
        detailModal.setAttribute('aria-hidden', 'false');
        detailModal.inert = false;
        return;
    }

    stopModalStatRotation();
    quietModalInteractiveState();
    detailModal.classList.add('modal-closing');
    detailModal.setAttribute('data-closing', 'true');
    detailModal.classList.remove('active');
    activeModalDetailsRequestId++;
    const cleanupToken = activeModalDetailsRequestId;
    if (detailModalCleanupTimer) clearTimeout(detailModalCleanupTimer);
    detailModalCleanupTimer = setTimeout(() => {
        if (cleanupToken !== activeModalDetailsRequestId) return;
        resetModalDescriptionScroll();
        detailModal.classList.remove('modal-closing');
        detailModalCleanupTimer = null;
    }, 380);
}

function resetModalDescriptionScroll() {
    if (!modalDesc) return;
    modalDesc.scrollTop = 0;
}

function setModalDescription(description) {
    if (!modalDesc) return;
    const rawDescription = String(description || "No description provided.");
    const withLineBreaks = rawDescription
        .replace(/<\s*br\s*\/?>/gi, '\n')
        .replace(/<\/p\s*>/gi, '\n\n')
        .replace(/<[^>]+>/g, '')
        .replace(/\n[ \t]+/g, '\n')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n');
    const decoder = document.createElement('textarea');
    decoder.innerHTML = withLineBreaks;
    modalDesc.textContent = decoder.value.trim() || "No description provided.";
    resetModalDescriptionScroll();
}

function setModalStudioName(studioName) {
    const studioEl = document.getElementById('modal-studio');
    if (!studioEl) return;

    const normalizedStudio = String(studioName || 'Unknown').trim() || 'Unknown';
    studioEl.title = normalizedStudio;
    studioEl.classList.remove('studio-short-token', 'studio-chunked-token');
    studioEl.replaceChildren();

    if (/\s/.test(normalizedStudio)) {
        studioEl.innerText = normalizedStudio;
        return;
    }

    if (normalizedStudio.length <= 13) {
        studioEl.classList.add('studio-short-token');
        studioEl.innerText = normalizedStudio;
        return;
    }

    studioEl.classList.add('studio-chunked-token');
    for (let i = 0; i < normalizedStudio.length; i += 13) {
        if (i > 0) studioEl.appendChild(document.createElement('wbr'));
        studioEl.appendChild(document.createTextNode(normalizedStudio.slice(i, i + 13)));
    }
}

function setModalBroadcastLabel(value, source = null) {
    if (!modalBroadcast) return;

    const rawLabel = String(value || 'N/A').trim() || 'N/A';
    const delayScheduleMatch = rawLabel.match(/^(?:delayed\s+to|.+?\s+until)\s+(.+)$/i);
    const label = source === 'anime_schedule' && delayScheduleMatch ? delayScheduleMatch[1].trim() : rawLabel;
    modalBroadcast.classList.remove('broadcast-long', 'broadcast-xlong');
    modalBroadcast.replaceChildren(document.createTextNode(label));

    const nonScheduleLabels = new Set(['N/A', 'Unknown', 'Finished', 'Completed', 'Airing', 'Upcoming', 'Delayed', 'Break', 'Hiatus', 'Postponed', 'Paused', 'Suspended']);
    if ((source === 'japanese' || source === 'anime_schedule') && !nonScheduleLabels.has(label)) {
        const markerText = '(JST)';
        const visibleLength = `${label} ${markerText}`.length;
        if (visibleLength > 24) modalBroadcast.classList.add('broadcast-xlong');
        else if (visibleLength > 18) modalBroadcast.classList.add('broadcast-long');

        const marker = document.createElement('span');
        marker.className = 'broadcast-source-marker';
        marker.textContent = markerText;
        marker.setAttribute('data-tooltip', 'Official Japanese broadcast time');
        modalBroadcast.appendChild(marker);
    }
}

function setModalDelayMessage(message) {
    if (!modalDelayMarquee || !modalDelayMarqueeText) return;
    const text = String(message || '').trim();
    if (!text) {
        modalDelayMarquee.classList.remove('active');
        modalDelayMarqueeText.textContent = '';
        modalDelayMarquee.style.removeProperty('--marquee-distance');
        return;
    }
    modalDelayMarqueeText.textContent = text;
    modalDelayMarquee.classList.add('active');
    modalDelayMarqueeText.style.animation = 'none';
    requestAnimationFrame(() => {
        const distance = Math.ceil((modalDelayMarquee.clientWidth || 0) + (modalDelayMarqueeText.scrollWidth || 0) + 24);
        modalDelayMarquee.style.setProperty('--marquee-distance', `${distance}px`);
        modalDelayMarqueeText.style.animation = '';
    });
}

function quietModalInteractiveState() {
    const ratingToggleBtn = document.querySelector('.menu-tooltip .toggle');
    const ratingLabel = document.querySelector('.controls-header-row span.control-label');
    const radialToggleInput = document.getElementById('radial-toggle');

    if (radialToggleInput?.checked) {
        radialToggleInput.checked = false;
        radialToggleInput.dispatchEvent(new Event('change'));
    }
    if (isDialOpen) closeDial(false);
    if (ratingToggleBtn) ratingToggleBtn.classList.remove('rating-glow-active');
    if (ratingLabel) ratingLabel.classList.remove('rating-text-shine');
    forceHideModalTitleTooltip();
}

function setModalContainerOpen(isOpen) {
    if (isOpen) {
        clearDeferredModalContainerRelease();
        detailModal?.removeAttribute('data-closing');
        searchModal?.removeAttribute('data-closing');
        pauseVisualThemeAnimationsForModal();
        appContainer.classList.add('modal-open');
        return;
    }

    const closingModal = detailModal?.dataset.closing ? detailModal : (searchModal?.dataset.closing ? searchModal : null);
    if (closingModal) {
        releaseModalContainerWhenSettled(closingModal);
    } else {
        clearDeferredModalContainerRelease();
        appContainer.classList.remove('modal-open');
        resumeVisualThemeAnimationsAfterModal();
    }
}

function closeDetailModalFromUser(event) {
    if (event) {
        event.preventDefault();
        event.stopPropagation();
    }
    if (!detailModal.classList.contains('active')) return;
    if (modalDeleteConfirmDialog) modalDeleteConfirmDialog.style.display = 'none';
    const closeButton = modalCloseBtn;
    if (closeButton) closeButton.style.pointerEvents = 'none';
    resumeVisualThemeAnimationsAfterModal();
    requestAnimationFrame(() => {
        setDetailModalOpen(false);
        setModalContainerOpen(false);
        setTimeout(() => {
            if (closeButton) closeButton.style.pointerEvents = '';
        }, 420);
    });
    if (modalDeleteEntryBtn) modalDeleteEntryBtn.style.display = 'flex';
}

modalCloseBtn.addEventListener('pointerdown', closeDetailModalFromUser);

modalEpsInput.addEventListener('input', (e) => {
    btnSaveEps.style.display = 'inline-flex';

    if (e.target.value.length > 2) {
        e.target.style.fontSize = '16px';
        modalEpsTotal.style.fontSize = '14px';
    } else {
        e.target.style.fontSize = '24px';
        modalEpsTotal.style.fontSize = '18px';
    }
});

btnSaveEps.addEventListener('click', () => {
    if (!currentActivePill || currentActivePill.is_sequel_hint) return;
    const newEps = parseInt(modalEpsInput.value, 10);

    if (newEps >= 0) {
        btnSaveEps.innerHTML = '<span class="save-btn-loader"><span class="dot"></span><span class="dot"></span><span class="dot"></span></span>';
        chrome.runtime.sendMessage({
            action: "update_episodes",
            series_id: currentActivePill.series_id,
            mal_id: currentActivePill.mal_id,
            anilist_id: currentActivePill.anilist_id,
            eps: newEps
        }, (res) => {
            if (res && res.success) {
                currentActivePill.eps = newEps;
                if (res.newStatus) {
                    currentActivePill.status = res.newStatus;
                    btnStatusToggle.innerText = statusTextMap[res.newStatus];
                    const targetRadio = document.querySelector(`input[name="status-radio"][value="${res.newStatus}"]`);
                    if (targetRadio) targetRadio.checked = true;
                }
                btnSaveEps.style.display = 'none';
                if (res.pill) {
                    currentActivePill = { ...currentActivePill, ...res.pill };
                    appendPill(res.pill);
                } else {
                    appendPill(currentActivePill);
                }
            }
            btnSaveEps.innerText = 'SAVE';
        });
    }
});

searchModalClose.addEventListener('click', () => {
    if (manualAddInFlight) {
        showToast('info', 'Entry is still being added. Please wait.');
        return;
    }
    if (overrideConfirmDialog) overrideConfirmDialog.style.display = 'none';
    if (modalDeleteConfirmDialog) modalDeleteConfirmDialog.style.display = 'none';
    setSearchModalOpen(false);
    setModalContainerOpen(false);
});

function setSearchModalOpen(isOpen) {
    if (isOpen) {
        searchModal.removeAttribute('data-closing');
        searchModal.classList.add('active');
        searchModal.setAttribute('aria-hidden', 'false');
        searchModal.inert = false;
        return;
    }

    searchModal.setAttribute('data-closing', 'true');
    searchModal.classList.remove('active');
}

function openManualSearchModal(mode = 'override', seedTitle = '') {
    if (!manualAddInFlight) resetManualAddPending();
    searchMode = mode;
    if (searchModalTitle) {
        searchModalTitle.innerHTML = mode === 'add' ? '<span>Add New</span> Entry' : '<span>Manual</span> Search';
    }
    if (overrideConfirmDialog) overrideConfirmDialog.style.display = 'none';
    if (modalDeleteConfirmDialog) modalDeleteConfirmDialog.style.display = 'none';
    pendingOverrideData = null;
    inputTitle.value = seedTitle || '';
    inputId.value = '';
    loaderContainer.style.display = 'none';
    overrideResults.style.display = 'flex';
    overrideResults.innerHTML = '<div style="text-align:center; padding:10px; color:var(--text-muted); font-size:11px;">Search to find matches.</div>';
    setSearchModalOpen(true);
    setModalContainerOpen(true);
    maybeStartQuickStartTour('search', 350);
}

btnFixMatch.addEventListener('click', () => {
    if (currentActivePill && !currentActivePill.is_sequel_hint) {
        setDetailModalOpen(false);
        openManualSearchModal('override', currentActivePill.title);
    }
});

if (btnStartSequel) {
    btnStartSequel.addEventListener('click', () => {
        if (!currentActivePill || !currentActivePill.is_sequel_hint) return;

        const sequelHint = { ...currentActivePill };
        const defaultStartText = sequelHint.watch_order_type === 'optional' ? 'Add Optional' : 'Add';
        btnStartSequel.innerText = 'Starting...';
        btnStartSequel.disabled = true;

        chrome.runtime.sendMessage({
            action: "start_sequel_entry",
            hint_series_id: sequelHint.series_id,
            mal_id: sequelHint.mal_id,
            anilist_id: sequelHint.anilist_id,
            title: sequelHint.title,
            cover: sequelHint.cover,
            coverLg: sequelHint.coverLg,
            total_eps: sequelHint.total_eps,
            score: sequelHint.score,
            popularity: sequelHint.popularity,
            group_id: sequelHint.group_id,
            group_title: sequelHint.group_title,
            group_label: sequelHint.group_label,
            group_order: sequelHint.group_order,
            watch_order_type: sequelHint.watch_order_type || 'main_next'
        }, (res) => {
            btnStartSequel.innerText = defaultStartText;
            btnStartSequel.disabled = false;

            if (res && res.success && res.pill) {
                showToast(res.accountSynced === false ? 'warning' : 'success', res.accountSynced === false ? 'Started locally. Account update failed for current mode.' : 'Entry started.');
                openModal(res.pill);
            } else {
                showToast('error', 'Failed to start entry.');
            }
        });
    });
}

function triggerSearchWithLoader(actionName, payloadObj) {
    if (manualAddInFlight) {
        showToast('info', 'Entry is still being added. Please wait.');
        return;
    }
    resetManualAddPending();
    overrideResults.style.display = 'none';
    loaderContainer.style.display = 'flex';

    searchCache = null;
    loaderTimePassed = false;

    chrome.runtime.sendMessage(payloadObj);

    setTimeout(() => {
        loaderTimePassed = true;
        renderCachedResults();
    }, 3000);
}

function renderCachedResults() {
    if (!loaderTimePassed || searchCache === null) return;

    loaderContainer.style.display = 'none';
    overrideResults.style.display = 'flex';

    const safeResults = searchCache || [];
    let html = '';

    safeResults.forEach(res => {
        const year = res.startDate?.year || '?';
        const format = res.format ? res.format.replace('_', ' ') : 'Unknown';
        const title = res.title.english || res.title.romaji;
        const cover = res.cover || POSTER_PLACEHOLDER_SMALL;

        // --- NEW: Extract the total episodes variable safely ---
        const eps = res.episodes || '?';

        html += `
        <div class="result-item" style="background: rgba(255,255,255,0.05); border: 1px solid rgba(255,255,255,0.1); padding: 8px; border-radius: 8px;" data-mal="${res.idMal}" data-al="${res.id}" data-cover="${cover}" data-eps="${eps}">
            <div class="result-header">
                <img src="${cover}" class="result-cover" style="width:24px; height:36px; border-radius:4px; object-fit:cover;">
                <div class="result-text" style="flex:1; font-size:11px; font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; color:var(--text-main);">${title}</div>
                <div class="result-year" style="color:#aaa; font-size:9px; font-weight:bold;">${year}</div>
            </div>
            <div class="result-details">
                <div style="color:var(--cr-orange); font-weight:800; margin-bottom:6px; white-space:normal; line-height:1.2;">${title}</div>
                <div class="detail-row"><span>Format:</span> <strong>${format}</strong></div>

                <div class="detail-row"><span>Episodes:</span> <strong>${eps}</strong></div>

                <div class="detail-row"><span>MAL ID:</span> <strong>${res.idMal || 'N/A'}</strong></div>
                <div class="detail-row"><span>AniList ID:</span> <strong>${res.id || 'N/A'}</strong></div>
            </div>
        </div>`;
    });

    overrideResults.innerHTML = html || '<div style="font-size:11px; color:var(--text-muted); text-align:center; padding:10px;">No results found.</div>';
    overrideResults.querySelectorAll('.result-cover').forEach((img) => attachImageFallback(img, POSTER_PLACEHOLDER_SMALL));
}

searchBtnTitle.addEventListener('click', (e) => {
    e.preventDefault();
    runTitleSearch();
});

searchBtnId.addEventListener('click', (e) => {
    e.preventDefault();
    runIdSearch();
});

function runTitleSearch() {
    const q = inputTitle.value.trim();
    if (q) triggerSearchWithLoader("manual_search", { action: "manual_search", query: q, uid: searchMode });
}

function runIdSearch() {
    const id = inputId.value.trim();
    if (id) triggerSearchWithLoader("manual_search_id", { action: "manual_search_id", mal_id: id, uid: searchMode });
}

inputTitle.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    animateSearchButtonPress(searchBtnTitle);
    runTitleSearch();
});

inputId.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    animateSearchButtonPress(searchBtnId);
    runIdSearch();
});

let pendingOverrideData = null;
let pendingCachedEntryData = null;
let manualAddInFlight = false;

function resetManualAddPending() {
    manualAddInFlight = false;
    if (!overrideResults) return;
    overrideResults.classList.remove('manual-add-pending');
    overrideResults.querySelectorAll('.result-item.adding').forEach((item) => {
        item.classList.remove('adding');
        item.removeAttribute('aria-busy');
        item.removeAttribute('aria-disabled');
    });
    overrideResults.querySelectorAll('.result-item[aria-disabled="true"]').forEach((item) => {
        item.removeAttribute('aria-disabled');
    });
}

function setManualAddPending(item) {
    manualAddInFlight = true;
    if (!overrideResults) return;
    overrideResults.classList.add('manual-add-pending');
    if (item) {
        item.classList.add('adding');
        item.setAttribute('aria-busy', 'true');
        item.setAttribute('aria-disabled', 'true');
    }
}

function setCachedEntryConfirmOpen(open) {
    if (cachedEntryConfirmDialog) cachedEntryConfirmDialog.style.display = open ? 'flex' : 'none';
}

function closeCachedEntryConfirm() {
    pendingCachedEntryData = null;
    setCachedEntryConfirmOpen(false);
}

function submitManualAdd(selectedData, showExisting = false, sourceItem = null) {
    if (manualAddInFlight) return;
    setManualAddPending(sourceItem);

    chrome.runtime.sendMessage({
        action: "manual_add_entry",
        mal_id: selectedData.mal_id,
        anilist_id: selectedData.anilist_id,
        title: selectedData.title,
        cover: selectedData.cover,
        total_eps: selectedData.total_eps,
        show_existing: showExisting
    }, (res) => {
        if (chrome.runtime.lastError) {
            resetManualAddPending();
            showToast('error', chrome.runtime.lastError.message || 'Failed to add entry.');
            return;
        }

        if (res && res.success) {
            resetManualAddPending();
            setSearchModalOpen(false);
            setModalContainerOpen(false);
            if (res.existing) {
                const allFilter = document.getElementById('filter-all');
                if (allFilter) allFilter.checked = true;
                setCompletedResultFilter(null);
                applyPillFilter();
                showToast('success', res.restored ? 'Hidden entry restored.' : 'Cached entry shown.');
            }
            else if (res.accountSynced === false) showToast('warning', 'Added locally. Sync Watchlist to view it.');
            else showToast('success', 'Entry added. Sync Watchlist to view it.');
            return;
        }

        if (res && res.duplicate_cached) {
            resetManualAddPending();
            const entryState = res.duplicate_hidden ? 'hidden cache' : 'cache';
            pendingCachedEntryData = selectedData;
            if (cachedEntryConfirmText) {
                cachedEntryConfirmText.innerText = `"${res.title || selectedData.title}" is already in your ${entryState}. Show the existing cached entry instead of adding a manual duplicate?`;
            }
            setCachedEntryConfirmOpen(true);
            return;
        }

        resetManualAddPending();
        showToast('error', 'Failed to add entry.');
    });
}

if (btnCachedEntryShow) {
    btnCachedEntryShow.addEventListener('click', () => {
        if (!pendingCachedEntryData) return;
        const selectedData = pendingCachedEntryData;
        closeCachedEntryConfirm();
        submitManualAdd(selectedData, true);
    });
}

[btnCachedEntryClose, btnCachedEntryCancel].forEach((btn) => {
    if (!btn) return;
    btn.addEventListener('click', closeCachedEntryConfirm);
});

overrideResults.addEventListener('click', (e) => {
    if (manualAddInFlight) return;
    const item = e.target.closest('.result-item');
    if (!item) return;

    const selectedData = {
        mal_id: item.getAttribute('data-mal') !== 'undefined' ? item.getAttribute('data-mal') : null,
        anilist_id: item.getAttribute('data-al') !== 'undefined' ? item.getAttribute('data-al') : null,
        title: item.querySelector('.result-text').innerText,
        cover: item.getAttribute('data-cover'),
        total_eps: item.getAttribute('data-eps')
    };

    if (searchMode === 'add') {
        submitManualAdd(selectedData, false, item);
        return;
    }

    if (currentActivePill) {
        // Store the selection temporarily
        pendingOverrideData = selectedData;

        // Show confirmation dialog instead of submitting instantly
        if (overrideConfirmDialog) overrideConfirmDialog.style.display = 'flex';
    }
});

function finalizeOverride(deleteOld) {
    if (!pendingOverrideData || !currentActivePill) return;

    chrome.runtime.sendMessage({
        action: "submit_override",
        series_id: currentActivePill.series_id,
        mal_id: pendingOverrideData.mal_id,
        anilist_id: pendingOverrideData.anilist_id,
        title: pendingOverrideData.title,
        cover: pendingOverrideData.cover,
        eps: currentActivePill.eps,
        status: currentActivePill.status,
        cr_eps: currentActivePill.cr_eps,
        cr_series_id: currentActivePill.cr_series_id,
        cr_season_sequence: currentActivePill.cr_season_sequence,
        cr_season_id: currentActivePill.cr_season_id,
        cr_base_unique_key: currentActivePill.cr_base_unique_key,
        cr_combined_part: currentActivePill.cr_combined_part,
        was_failed: Boolean(currentActivePill.isError),
        // New Payload Data
        delete_old: deleteOld,
        old_mal_id: currentActivePill.mal_id,
        old_anilist_id: currentActivePill.anilist_id
    });

    // Cleanup and close
    if (overrideConfirmDialog) overrideConfirmDialog.style.display = 'none';
    setSearchModalOpen(false);
    setModalContainerOpen(false);
    pendingOverrideData = null;
}

document.getElementById('btn-keep-old').addEventListener('click', () => finalizeOverride(false));
document.getElementById('btn-delete-old').addEventListener('click', () => finalizeOverride(true));
if (btnOverrideConfirmClose) {
    btnOverrideConfirmClose.addEventListener('click', () => {
        if (overrideConfirmDialog) overrideConfirmDialog.style.display = 'none';
    });
}

if (modalDeleteEntryBtn) {
    modalDeleteEntryBtn.addEventListener('click', () => {
        if (!currentActivePill || !modalDeleteConfirmDialog) return;
        modalDeleteConfirmDialog.style.display = 'flex';
    });
}

if (btnModalDeleteCancel) {
    btnModalDeleteCancel.addEventListener('click', () => {
        if (modalDeleteConfirmDialog) modalDeleteConfirmDialog.style.display = 'none';
    });
}

if (btnModalDeleteConfirm) {
    btnModalDeleteConfirm.addEventListener('click', () => {
        if (!currentActivePill) return;
        btnModalDeleteConfirm.innerText = 'Deleting...';
        chrome.runtime.sendMessage({ action: "delete_local_entry", series_id: currentActivePill.series_id }, (res) => {
            btnModalDeleteConfirm.innerText = 'Delete';
            if (modalDeleteConfirmDialog) modalDeleteConfirmDialog.style.display = 'none';
            if (res && res.success) {
                setDetailModalOpen(false);
                setModalContainerOpen(false);
                if (res.accountDeleted === false) showToast('warning', 'Deleted locally. Account delete failed for current mode.');
                else showToast('success', 'Entry deleted from local memory and account(s).');
                currentActivePill = null;
            } else {
                showToast('error', 'Failed to delete entry.');
            }
        });
    });
}

function hideCurrentEntryFromList(buttonEl) {
    if (!currentActivePill) return;
    const originalText = buttonEl ? buttonEl.innerText : '';
    if (buttonEl) buttonEl.innerText = 'Hiding...';

    chrome.runtime.sendMessage({ action: "hide_entry", series_id: currentActivePill.series_id }, (res) => {
        if (buttonEl) buttonEl.innerText = originalText || 'Hide';
        if (modalDeleteConfirmDialog) modalDeleteConfirmDialog.style.display = 'none';

        if (res && res.success) {
            const pillNode = document.getElementById(`pill-${currentActivePill.series_id}`);
            if (pillNode) pillNode.remove();
            setDetailModalOpen(false);
            setModalContainerOpen(false);
            showToast('success', 'Entry hidden from Watchlist.');
            currentActivePill = null;
        } else {
            showToast('error', 'Failed to hide entry.');
        }
    });
}

if (btnModalHideEntry) {
    btnModalHideEntry.addEventListener('click', () => {
        hideCurrentEntryFromList(btnModalHideEntry);
    });
}

const radialToggle = document.getElementById('radial-toggle');
const radialToggleLabel = document.getElementById('radial-toggle-label');
const radialAnchors = document.querySelectorAll('.menu-tooltip .anchor');
const ratingMenuTooltip = document.querySelector('.menu-tooltip');
let ratingDeleteHoldTimer = null;
let ratingDeleteHideTimer = null;
let ratingDeleteLongPressActive = false;
let ratingDeletePopover = null;

function hasModalUserRating() {
    const rating = currentActivePill?.userRating;
    return rating !== undefined && rating !== null && rating !== '' && rating !== '➕' && rating !== 'âž•';
}

function hideRatingDeletePopover() {
    if (ratingDeleteHideTimer) {
        clearTimeout(ratingDeleteHideTimer);
        ratingDeleteHideTimer = null;
    }
    if (ratingDeletePopover) ratingDeletePopover.classList.remove('show');
}

function clearRatingDeleteHold() {
    if (ratingDeleteHoldTimer) {
        clearTimeout(ratingDeleteHoldTimer);
        ratingDeleteHoldTimer = null;
    }
}

function deleteCurrentRating() {
    if (!currentActivePill || currentActivePill.is_sequel_hint) return;

    currentActivePill.userRating = null;
    if (radialToggleLabel) radialToggleLabel.innerText = '➕';
    if (radialToggle) radialToggle.checked = false;

    const ratingToggleBtn = document.querySelector('.menu-tooltip .toggle');
    const ratingLabel = document.querySelector('.controls-header-row span.control-label');
    if (ratingToggleBtn) ratingToggleBtn.classList.remove('rating-glow-active');
    if (ratingLabel) ratingLabel.classList.remove('rating-text-shine');

    chrome.runtime.sendMessage({
        action: "update_rating",
        series_id: currentActivePill.series_id,
        mal_id: currentActivePill.mal_id,
        anilist_id: currentActivePill.anilist_id,
        rating: null,
        clearRating: true
    }, (res) => {
        if (chrome.runtime.lastError || (res && res.success === false)) {
            showToast('error', 'Failed to delete rating.');
            return;
        }
        showToast('success', 'Rating deleted.');
    });
}

function ensureRatingDeletePopover() {
    if (ratingDeletePopover || !ratingMenuTooltip) return ratingDeletePopover;

    ratingDeletePopover = document.createElement('button');
    ratingDeletePopover.type = 'button';
    ratingDeletePopover.className = 'rating-delete-popover';
    ratingDeletePopover.textContent = 'Delete Rating';
    ratingDeletePopover.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        hideRatingDeletePopover();
        deleteCurrentRating();
    });
    ratingMenuTooltip.appendChild(ratingDeletePopover);
    return ratingDeletePopover;
}

function showRatingDeletePopover() {
    if (!currentActivePill || currentActivePill.is_sequel_hint || !hasModalUserRating()) return;

    const popover = ensureRatingDeletePopover();
    if (!popover) return;

    ratingDeleteLongPressActive = true;
    popover.classList.add('show');
    if (ratingDeleteHideTimer) clearTimeout(ratingDeleteHideTimer);
    ratingDeleteHideTimer = setTimeout(hideRatingDeletePopover, 5000);
}

if (radialToggleLabel) {
    radialToggleLabel.addEventListener('pointerdown', (e) => {
        if (e.button !== undefined && e.button !== 0) return;
        clearRatingDeleteHold();
        ratingDeleteLongPressActive = false;
        ratingDeleteHoldTimer = setTimeout(showRatingDeletePopover, 2000);
    });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach((eventName) => {
        radialToggleLabel.addEventListener(eventName, clearRatingDeleteHold);
    });
    radialToggleLabel.addEventListener('click', (e) => {
        if (!ratingDeleteLongPressActive) return;
        e.preventDefault();
        e.stopPropagation();
        setTimeout(() => { ratingDeleteLongPressActive = false; }, 0);
    }, true);
}

document.addEventListener('pointerdown', (e) => {
    if (!ratingDeletePopover?.classList.contains('show')) return;
    if (ratingMenuTooltip?.contains(e.target)) return;
    hideRatingDeletePopover();
});

document.getElementById('radial-toggle').addEventListener('change', (e) => {
    const ratingToggleBtn = document.querySelector('.menu-tooltip .toggle');
    const ratingLabel = document.querySelector('.controls-header-row span.control-label');

    if (e.target.checked) {
        // Dial opened -> Pause animations
        ratingToggleBtn.classList.remove('rating-glow-active');
        if (ratingLabel) ratingLabel.classList.remove('rating-text-shine');
    } else {
        // Dial closed -> Resume animations IF still unrated and completed
        if (currentActivePill && currentActivePill.status === 'completed' && (!currentActivePill.userRating || currentActivePill.userRating === '➕')) {
            ratingToggleBtn.classList.add('rating-glow-active');
            if (ratingLabel) ratingLabel.classList.add('rating-text-shine');
        }
    }
});
radialAnchors.forEach(anchor => {
    anchor.addEventListener('click', (e) => {
        e.preventDefault();
        if (!currentActivePill || currentActivePill.is_sequel_hint) return;
        hideRatingDeletePopover();

        const selectedRating = e.target.innerText;
        radialToggleLabel.innerText = selectedRating;
        radialToggle.checked = false;

        currentActivePill.userRating = selectedRating;
        const ratingToggleBtn = document.querySelector('.menu-tooltip .toggle');
        const ratingLabel = document.querySelector('.controls-header-row span.control-label');
        ratingToggleBtn.classList.remove('rating-glow-active');
        if (ratingLabel) ratingLabel.classList.remove('rating-text-shine');
        chrome.runtime.sendMessage({
            action: "update_rating",
            series_id: currentActivePill.series_id,
            mal_id: currentActivePill.mal_id,
            anilist_id: currentActivePill.anilist_id,
            rating: selectedRating
        });
    });
});

btnStatusToggle.addEventListener('click', (e) => {
    e.stopPropagation();
    if (currentActivePill?.is_sequel_hint) return;
    if (isDialOpen) return;
    if (statusCommitTimer) {
        clearTimeout(statusCommitTimer);
        statusCommitTimer = null;
    }

    initialStatus = currentActivePill ? currentActivePill.status : 'watching';
    const targetRadio = document.querySelector(`input[name="status-radio"][value="${initialStatus}"]`);
    if (targetRadio) targetRadio.checked = true;

    btnStatusToggle.classList.add('morphing');
    dialWrapper.classList.add('active');
    isDialOpen = true;
});

function scheduleStatusCommit() {
    if (statusCommitTimer) clearTimeout(statusCommitTimer);
    statusCommitTimer = setTimeout(() => {
        statusCommitTimer = null;
        if (isDialOpen) closeDial(true);
    }, 650);
}

function triggerDialEdgeBump(direction) {
    if (!dialWrapper) return;
    const className = direction === 'up' ? 'edge-up' : 'edge-down';
    dialWrapper.classList.remove('edge-up', 'edge-down');
    void dialWrapper.offsetWidth;
    dialWrapper.classList.add(className);
    if (dialEdgeBumpTimer) clearTimeout(dialEdgeBumpTimer);
    dialEdgeBumpTimer = setTimeout(() => {
        dialWrapper.classList.remove('edge-up', 'edge-down');
        dialEdgeBumpTimer = null;
    }, 240);
}

function closeDial(saveSelection) {
    if (statusCommitTimer) {
        clearTimeout(statusCommitTimer);
        statusCommitTimer = null;
    }
    if (dialEdgeBumpTimer) {
        clearTimeout(dialEdgeBumpTimer);
        dialEdgeBumpTimer = null;
    }
    dialWrapper.classList.remove('edge-up', 'edge-down');
    dialWrapper.classList.remove('active');
    btnStatusToggle.classList.remove('morphing');
    isDialOpen = false;

    if (saveSelection && currentActivePill && !currentActivePill.is_sequel_hint) {
        const selected = document.querySelector('input[name="status-radio"]:checked');
        if (selected && currentActivePill.status !== selected.value) {
            currentActivePill.status = selected.value;
            btnStatusToggle.innerText = statusTextMap[selected.value];

            let newEps = currentActivePill.eps;
            if (selected.value === 'completed' && currentActivePill.total_eps && currentActivePill.total_eps !== '?') {
                newEps = currentActivePill.total_eps;
                currentActivePill.eps = newEps;
                document.getElementById('modal-eps-input').value = newEps;
            }

            appendPill(currentActivePill);

            chrome.runtime.sendMessage({
                action: "update_status",
                series_id: currentActivePill.series_id,
                mal_id: currentActivePill.mal_id,
                anilist_id: currentActivePill.anilist_id,
                status: selected.value,
                eps: newEps
            });
        }
    } else {
        if (initialStatus) {
            const revertRadio = document.querySelector(`input[name="status-radio"][value="${initialStatus}"]`);
            if (revertRadio) revertRadio.checked = true;
        }
    }
}

document.addEventListener('click', (e) => {
    const radialToggle = document.getElementById('radial-toggle');
    const radialContainer = document.querySelector('.menu-tooltip');

    // 1. Check if the radial dial is open AND the click is outside of it
    if (radialToggle && radialToggle.checked && !radialContainer.contains(e.target)) {
        radialToggle.checked = false; // Close the dial
        radialToggle.dispatchEvent(new Event('change'));
        e.preventDefault();
        e.stopPropagation(); // Swallow the click so it doesn't trigger the status dial
        return;
    }

    // 2. Existing status dial logic
    if (isDialOpen && !dialWrapper.contains(e.target) && !btnStatusToggle.contains(e.target)) {
        closeDial(false);
    }
}, true); // The 'true' here is critical—it captures the click early!

statusLabels.forEach(label => {
    label.addEventListener('click', (e) => {
        e.preventDefault();
        const targetId = label.getAttribute('for');
        const radio = document.getElementById(targetId);
        if (radio.checked) {
            closeDial(true);
        } else {
            radio.checked = true;
            scheduleStatusCommit();
        }
    });
});

dialWrapper.addEventListener('wheel', (e) => {
    e.preventDefault();
    const now = Date.now();
    if (now - lastScrollTime < 350) return;
    lastScrollTime = now;

    const currentIdx = statusRadios.findIndex(r => r.checked);
    let nextIdx = currentIdx;

    if (e.deltaY > 0) { nextIdx = Math.min(statusRadios.length - 1, currentIdx + 1); }
    else if (e.deltaY < 0) { nextIdx = Math.max(0, currentIdx - 1); }

    if (nextIdx !== currentIdx) { statusRadios[nextIdx].checked = true; }
    else if (e.deltaY > 0 || e.deltaY < 0) { triggerDialEdgeBump(e.deltaY > 0 ? 'up' : 'down'); }
});

document.addEventListener('keydown', (e) => {
    if (!isDialOpen) return;

    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        const currentIdx = statusRadios.findIndex(r => r.checked);
        let nextIdx = currentIdx;

        if (e.key === 'ArrowUp') nextIdx = Math.min(statusRadios.length - 1, currentIdx + 1);
        if (e.key === 'ArrowDown') nextIdx = Math.max(0, currentIdx - 1);

        if (nextIdx !== currentIdx) statusRadios[nextIdx].checked = true;
        else triggerDialEdgeBump(e.key === 'ArrowUp' ? 'up' : 'down');
    }

    if (e.key === 'Enter') { e.preventDefault(); closeDial(true); }
    if (e.key === 'Escape') { e.preventDefault(); closeDial(false); }
});

function getFiniteEpisodeNumber(value) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
}

function isPillHidden(pillData) {
    return Boolean(pillData && (pillData.hidden || pillData.manual_hidden));
}

function getNewEpisodeBadgeText(anime) {
    const count = Math.floor(getFiniteEpisodeNumber(anime?.new_ep_count) || 1);
    return count > 1 ? `+${count} NEW EPS` : 'NEW EP';
}

function isPillActuallyCompleted(pillData) {
    if (!pillData || pillData.status !== 'completed') return false;
    const total = getFiniteEpisodeNumber(pillData.total_eps);
    const watched = getFiniteEpisodeNumber(pillData.eps);
    if (total !== null && watched !== null && watched < total) return false;
    return true;
}

function getUnixSeconds(value) {
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed <= 0) return null;
    return parsed > 9999999999 ? Math.floor(parsed / 1000) : Math.floor(parsed);
}

function isTodayUnix(value) {
    const seconds = getUnixSeconds(value);
    if (seconds === null) return false;
    const target = new Date(seconds * 1000);
    const today = new Date();
    return target.toDateString() === today.toDateString();
}

function evaluateFinaleRibbon(pillData) {
    const noRibbon = (reason = 'not_eligible', extra = {}) => ({ text: '', reason, extra });
    const showRibbon = (reason, extra = {}) => ({ text: 'FINALE TODAY', reason, extra });

    if (!pillData || pillData.is_sequel_hint || pillData.manual_added || isPillActuallyCompleted(pillData)) return noRibbon();
    if (pillData.is_delayed) return noRibbon('blocked_by_delay');
    const format = String(pillData.format || '').toUpperCase();
    if (format === 'MOVIE' || format === 'OVA' || format === 'OAD' || format === 'SPECIAL') {
        return noRibbon('blocked_by_format', { format });
    }

    const total = getFiniteEpisodeNumber(pillData.total_eps);
    if (total === null || total <= 1) return noRibbon('missing_trusted_total', { total });

    const watched = getFiniteEpisodeNumber(pillData.eps) ?? 0;
    let available = getFiniteEpisodeNumber(pillData.available_eps);
    const crLatest = getFiniteEpisodeNumber(pillData.cr_latest_episode);
    const offset = getFiniteEpisodeNumber(pillData.offset);
    if (crLatest !== null && offset !== null) {
        const localCrLatest = Math.max(0, crLatest - offset);
        if (localCrLatest <= total) available = localCrLatest;
    }
    const localCrLatest = crLatest !== null && offset !== null ? Math.max(0, crLatest - offset) : crLatest;
    const offsetShowsFinalNotReleased = offset !== null && localCrLatest !== null && localCrLatest < total;
    const scheduleNextAt = pillData.anime_schedule_next_at;
    const scheduleNextEpisode = getFiniteEpisodeNumber(pillData.anime_schedule_next_episode);
    const scheduleLatestAiredEpisode = getFiniteEpisodeNumber(pillData.anime_schedule_latest_aired_episode);
    const scheduleLatestAiredAt = pillData.anime_schedule_latest_aired_at;

    if (scheduleNextEpisode !== null || scheduleLatestAiredEpisode !== null) {
        const finalIsUpcomingToday = scheduleNextEpisode === total && isTodayUnix(scheduleNextAt);
        const finalAiredToday = !offsetShowsFinalNotReleased && scheduleLatestAiredEpisode === total && isTodayUnix(scheduleLatestAiredAt);
        if (finalIsUpcomingToday) {
            return showRibbon('anime_schedule_next_episode_today', { nextAt: scheduleNextAt, scheduleNextEpisode, total });
        }
        if (finalAiredToday) {
            return showRibbon('anime_schedule_latest_aired_today', { latestAt: scheduleLatestAiredAt, scheduleLatestAiredEpisode, total });
        }
        if (offsetShowsFinalNotReleased && (scheduleNextEpisode === total || scheduleLatestAiredEpisode === total)) {
            return noRibbon('blocked_by_episode_offset', { localCrLatest, crLatest, offset, total, nextAt: scheduleNextAt, latestAt: scheduleLatestAiredAt });
        }
        return noRibbon('anime_schedule_not_today', {
            scheduleNextEpisode,
            scheduleLatestAiredEpisode,
            nextAt: scheduleNextAt,
            latestAt: scheduleLatestAiredAt,
            total
        });
    }

    if (!offsetShowsFinalNotReleased && pillData.recently_finished_airing && isTodayUnix(pillData.recently_finished_airing_at)) {
        return showRibbon('recently_finished_airing_today', { recentlyFinishedAt: pillData.recently_finished_airing_at, total });
    }
    if (offsetShowsFinalNotReleased && pillData.recently_finished_airing && isTodayUnix(pillData.recently_finished_airing_at)) {
        return noRibbon('blocked_recent_finish_by_episode_offset', {
            localCrLatest,
            crLatest,
            offset,
            total,
            recentlyFinishedAt: pillData.recently_finished_airing_at
        });
    }

    return noRibbon('no_finale_signal', { watched, available, total });
}

function getFinaleRibbonText(pillData) {
    return evaluateFinaleRibbon(pillData).text;
}

function formatDebugUnix(value) {
    const seconds = getUnixSeconds(value);
    if (seconds === null) return '';
    return new Date(seconds * 1000).toLocaleString();
}

function getDebugLocalCrEpisode(pillData) {
    const crLatest = getFiniteEpisodeNumber(pillData?.cr_latest_episode);
    if (crLatest === null) return null;
    const offset = getFiniteEpisodeNumber(pillData?.offset);
    if (offset !== null) return Math.max(0, crLatest - offset);
    const total = getFiniteEpisodeNumber(pillData?.total_eps);
    const format = String(pillData?.format || '').toUpperCase();
    if (total !== null && ['MOVIE', 'OVA', 'OAD', 'SPECIAL'].includes(format)) return Math.min(crLatest, total);
    return crLatest;
}

function getDebugPillRows() {
    if (!syncFeed) return [];
    return Array.from(syncFeed.querySelectorAll('.anime-pill'))
        .map((pill, index) => {
            const data = pillDebugState.get(pill.id.replace(/^pill-/, ''));
            if (!data) return null;
            const shouldShow = Boolean(
                data.has_new_ep
                || data.is_airing
                || data.airing
                || data.is_delayed
                || data.recently_finished_airing
            );
            if (!shouldShow) return null;

            const total = getFiniteEpisodeNumber(data.total_eps);
            const watched = getFiniteEpisodeNumber(data.eps);
            const available = getFiniteEpisodeNumber(data.available_eps);
            const localCrLatest = getDebugLocalCrEpisode(data);
            const nextAt = data.next_airing_time || data.jp_next_expected_at || data.cr_next_expected_at;

            return {
                order: index + 1,
                mode: newEpisodeAlertSource,
                title: data.title,
                action: data.action,
                status: data.status,
                format: data.format,
                watched,
                total,
                available,
                hasNew: Boolean(data.has_new_ep),
                newCount: data.new_ep_count || 0,
                newSource: data.new_ep_count_source || '',
                airingTag: Boolean(data.is_airing || data.airing),
                delayed: Boolean(data.is_delayed),
                recentFinish: Boolean(data.recently_finished_airing),
                finaleRibbon: Boolean(getFinaleRibbonText(data)),
                crLatest: getFiniteEpisodeNumber(data.cr_latest_episode),
                offset: getFiniteEpisodeNumber(data.offset),
                localCrLatest,
                crNext: formatDebugUnix(data.cr_next_expected_at),
                jpNext: formatDebugUnix(data.jp_next_expected_at),
                nextAiring: formatDebugUnix(data.next_airing_time),
                scheduleNextEpisode: getFiniteEpisodeNumber(data.anime_schedule_next_episode),
                scheduleLatestAiredEpisode: getFiniteEpisodeNumber(data.anime_schedule_latest_aired_episode),
                scheduleLatestAiredAt: formatDebugUnix(data.anime_schedule_latest_aired_at),
                availableEqualsFinalMinusOne: total !== null && available !== null ? available === total - 1 : false,
                localCrEqualsFinalMinusOne: total !== null && localCrLatest !== null ? localCrLatest === total - 1 : false,
                broadcast: data.broadcast || '',
                broadcastSource: data.broadcast_source || '',
                animeScheduleStatus: data.anime_schedule_status || '',
                delayKind: data.anime_schedule_delay_kind || '',
                seriesId: data.series_id
            };
        })
        .filter(Boolean);
}

function logAiringPillDebugSnapshot(reason = 'manual') {
    return getDebugPillRows();
}

function scheduleAiringPillDebugSnapshot(reason) {
    if (pillDebugLogTimer) clearTimeout(pillDebugLogTimer);
    pillDebugLogTimer = setTimeout(() => {
        pillDebugLogTimer = null;
        logAiringPillDebugSnapshot(reason);
    }, 450);
}

function formatCompactNumber(value) {
    const num = Number(value);
    if (!Number.isFinite(num)) return 'N/A';
    return new Intl.NumberFormat('en', {
        notation: 'compact',
        maximumFractionDigits: num >= 100000 ? 1 : 0
    }).format(num);
}

function stopModalStatRotation() {
    if (modalStatRotationTimer) {
        clearInterval(modalStatRotationTimer);
        modalStatRotationTimer = null;
    }
}

function getMeasuredTextWidth(text, sampleEl) {
    if (!text) return 0;
    const canvas = getMeasuredTextWidth.canvas || (getMeasuredTextWidth.canvas = document.createElement('canvas'));
    const context = canvas.getContext('2d');
    if (!context) return String(text).length * 6;
    const style = sampleEl ? getComputedStyle(sampleEl) : null;
    context.font = style ? `${style.fontWeight} ${style.fontSize} ${style.fontFamily}` : '400 9px sans-serif';
    return context.measureText(String(text)).width;
}

function setRotatingStatCard(stat, animated = false) {
    if (!modalPop || !modalPopLabel) return;
    const statCard = modalPop.closest('.grid-item-rotating');
    const statsGrid = statCard?.closest('.stats-grid');
    const labelText = String(stat?.label || '').trim();
    if (statsGrid) {
        const gridWidth = statsGrid.clientWidth || 0;
        const gap = parseFloat(getComputedStyle(statsGrid).columnGap) || 8;
        const availableWidth = Math.max(0, gridWidth - gap);
        const baseColumnWidth = availableWidth / 2;
        const requiredRightWidth = Math.ceil(getMeasuredTextWidth(labelText, modalPopLabel) + 18);
        const leftMinimumWidth = Math.min(baseColumnWidth, 58);
        const rightWidth = Math.min(Math.max(requiredRightWidth, baseColumnWidth), availableWidth - leftMinimumWidth);
        const needsRoom = requiredRightWidth > baseColumnWidth + 2;
        const labelScale = requiredRightWidth > rightWidth && requiredRightWidth > 18
            ? Math.max(7.2, 8.5 * ((rightWidth - 18) / (requiredRightWidth - 18)))
            : 8.5;
        statsGrid.style.setProperty('--stat-label-size', `${labelScale.toFixed(2)}px`);

        if (needsRoom && availableWidth > 0) {
            const leftFr = Math.max(0.55, availableWidth - rightWidth);
            const rightFr = Math.max(baseColumnWidth, rightWidth);
            statsGrid.style.setProperty('--stat-left-fr', `${leftFr.toFixed(2)}fr`);
            statsGrid.style.setProperty('--stat-right-fr', `${rightFr.toFixed(2)}fr`);
        } else {
            statsGrid.style.setProperty('--stat-left-fr', '1fr');
            statsGrid.style.setProperty('--stat-right-fr', '1fr');
        }
    }
    const apply = () => {
        modalPop.innerText = stat?.value || 'N/A';
        modalPopLabel.innerText = stat?.label || 'Popularity';
        if (statCard) statCard.classList.remove('is-switching');
    };

    if (!animated || !statCard) {
        apply();
        return;
    }

    statCard.classList.add('is-switching');
    setTimeout(apply, 190);
}

function buildModalRotatingStats(details = {}) {
    const stats = [];
    const seen = new Set();
    const push = (label, value) => {
        if (value === undefined || value === null || value === '' || value === 'N/A') return;
        const normalizedLabel = String(label || '').trim();
        const normalizedValue = String(value);
        const dedupeKey = `${normalizedLabel}__${normalizedValue}`;
        if (!normalizedLabel || seen.has(dedupeKey)) return;
        seen.add(dedupeKey);
        stats.push({ label: normalizedLabel, value: normalizedValue });
    };

    push('Popularity', details.popularity && details.popularity !== 'N/A' ? `#${details.popularity}` : null);
    if (Array.isArray(details.ranking_cards) && details.ranking_cards.length) {
        details.ranking_cards.forEach((card) => push(card?.label, card?.value));
    } else {
        push(details.ranking_highlight_label, details.ranking_highlight_value);
    }
    push('Members', details.members && details.members !== 'N/A' ? formatCompactNumber(details.members) : null);
    push('Scored By', details.scored_by && details.scored_by !== 'N/A' ? formatCompactNumber(details.scored_by) : null);
    push('Favorites', details.favorites && details.favorites !== 'N/A' ? formatCompactNumber(details.favorites) : null);
    if ((!Array.isArray(details.ranking_cards) || !details.ranking_cards.length) && (!details.ranking_highlight_value || details.ranking_highlight_value === 'N/A')) {
        push('Trending', details.trending && details.trending !== 'N/A' ? `#${details.trending}` : null);
        push('Rank', details.rank && details.rank !== 'N/A' ? `#${details.rank}` : null);
    }

    return stats;
}

function startModalStatRotation(details = {}) {
    stopModalStatRotation();
    const stats = buildModalRotatingStats(details);
    currentActivePill = currentActivePill ? { ...currentActivePill, modal_rotating_stats: stats } : currentActivePill;
    modalStatRotationIndex = 0;
    setRotatingStatCard(stats[0] || { label: 'Popularity', value: 'N/A' }, false);
    if (stats.length <= 1) return;

    modalStatRotationTimer = setInterval(() => {
        if (!detailModal.classList.contains('active') || !currentActivePill) {
            stopModalStatRotation();
            return;
        }
        modalStatRotationIndex = (modalStatRotationIndex + 1) % stats.length;
        setRotatingStatCard(stats[modalStatRotationIndex], true);
    }, 3000);
}

const POSTER_PLACEHOLDER_SMALL = 'https://via.placeholder.com/40x60/1a1a1a/ffffff?text=?';
const POSTER_PLACEHOLDER_LARGE = 'https://via.placeholder.com/120x175/1a1a1a/ffffff?text=?';

function attachImageFallback(img, fallbackSrc = POSTER_PLACEHOLDER_SMALL) {
    if (!img) return;
    img.addEventListener('error', () => {
        const fallback = img.dataset.fallbackSrc || fallbackSrc;
        if (fallback && img.src !== fallback) {
            img.removeAttribute('data-fallback-src');
            img.src = fallback;
        } else if (img.src !== fallbackSrc) {
            img.src = fallbackSrc;
        }
    });
}

function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (char) => ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
    }[char]));
}

function getDelayBadgeText(anime) {
    const kind = String(anime?.anime_schedule_delay_kind || '').trim();
    if (kind && kind.toLowerCase() !== 'delayed') return kind.toUpperCase();
    const delayContext = [
        anime?.broadcast,
        anime?.anime_schedule_delay_text,
        anime?.anime_schedule_status
    ].map((value) => String(value || '').toLowerCase()).join(' ');
    if (/\bbreak\b/.test(delayContext)) return 'BREAK';
    if (/\bhiatus\b/.test(delayContext)) return 'HIATUS';
    if (/\bpostponed\b/.test(delayContext)) return 'POSTPONED';
    if (/\bpaused\b/.test(delayContext)) return 'PAUSED';
    if (/\bsuspended\b/.test(delayContext)) return 'SUSPENDED';
    return 'DELAYED';
}

function shouldShowDelayState(anime) {
    if (!anime?.is_delayed) return false;
    const delayedUntil = getUnixSeconds(anime?.anime_schedule_delayed_until ?? anime?.delayed_until);
    return delayedUntil === null || delayedUntil > Math.floor(Date.now() / 1000);
}

function getSafeGroupDomId(groupId) {
    return String(groupId).replace(/[^a-zA-Z0-9_-]/g, '-');
}

function updatePillGroupState(groupEl) {
    if (!groupEl) return;
    const pills = Array.from(groupEl.querySelectorAll('.anime-pill'));
    const visiblePills = pills.filter((pill) => pill.style.display !== 'none');
    groupEl.classList.toggle('has-multiple', pills.length > 1);
    groupEl.style.display = visiblePills.length > 0 ? 'flex' : 'none';
}

function cleanupEmptyPillGroup(groupEl) {
    if (!groupEl || !groupEl.classList.contains('pill-group')) return;
    if (groupEl.querySelector('.anime-pill')) {
        updatePillGroupState(groupEl);
        return;
    }
    groupEl.remove();
}

function ensurePillGroup(pillData) {
    if (!pillData.group_id) return syncFeed;

    const groupDomId = `pill-group-${getSafeGroupDomId(pillData.group_id)}`;
    let groupEl = document.getElementById(groupDomId);

    if (!groupEl) {
        groupEl = document.createElement('div');
        groupEl.className = 'pill-group';
        groupEl.id = groupDomId;
        groupEl.dataset.groupId = pillData.group_id;
        groupEl.innerHTML = `
            <div class="pill-group-label">
                <span>${escapeHtml(pillData.group_label || pillData.group_title || 'Series')}</span>
            </div>
            <div class="pill-group-body"></div>
        `;
        syncFeed.appendChild(groupEl);
    } else {
        const label = groupEl.querySelector('.pill-group-label span');
        if (label && pillData.group_label) label.innerText = pillData.group_label;
    }

    return groupEl.querySelector('.pill-group-body') || groupEl;
}

function appendPillInSeasonOrder(container, pill, pillData) {
    const seasonOrder = Number(pillData.group_order);
    pill.dataset.groupOrder = Number.isFinite(seasonOrder) ? String(seasonOrder) : '999';

    if (container === syncFeed) {
        container.appendChild(pill);
        return;
    }

    const currentPills = Array.from(container.children).filter((child) => child.classList.contains('anime-pill'));
    const nextPill = currentPills.find((existing) => Number(existing.dataset.groupOrder || 999) > Number(pill.dataset.groupOrder || 999));

    if (nextPill) container.insertBefore(pill, nextPill);
    else container.appendChild(pill);
}

function triggerPillDropAnimation(pill) {
    const runDrop = () => {
        const feedRect = syncFeed.getBoundingClientRect();
        const pillRect = pill.getBoundingClientRect();
        const feedStyle = window.getComputedStyle(syncFeed);
        const topSlot = parseFloat(feedStyle.paddingTop) || 0;
        const relativeTop = Number.isFinite(pillRect.top - feedRect.top) ? pillRect.top - feedRect.top : 0;
        const dropDistance = Math.max(0, Math.round(relativeTop - topSlot));

        pill.style.setProperty('--drop-distance', `${dropDistance}px`);
        pill.classList.remove('new-arrival');
        void pill.offsetWidth;
        pill.classList.add('new-arrival');

        setTimeout(() => {
            pill.classList.remove('new-arrival');
            pill.style.removeProperty('--drop-distance');
        }, 850);
    };

    const delay = Math.max(0, screenAnimationLockUntil - Date.now());
    if (delay > 0) setTimeout(runDrop, delay);
    else runDrop();
}

function animatePendingPillDrops() {
    if (!dashboardIsProcessing) return;
    syncFeed.querySelectorAll('.anime-pill[data-pending-drop="true"]').forEach((pill) => {
        pill.dataset.pendingDrop = 'false';
        pill.classList.remove('no-anim');
        triggerPillDropAnimation(pill);
    });
}

function showForceSyncCompleteState(seriesId, fallbackPill, fallbackButton) {
    const activePill = document.getElementById(`pill-${seriesId}`) || fallbackPill;
    const activeButton = activePill?.querySelector('.pill-force-sync') || fallbackButton;
    if (!activePill || !activeButton) return;

    activePill.classList.add('sync-ready', 'sync-complete');
    activeButton.classList.remove('loading');
    activeButton.classList.add('complete');
    activeButton.innerHTML = FORCE_SYNC_CHECK_ICON;

    setTimeout(() => {
        activeButton.classList.remove('complete');
        activeButton.innerHTML = FORCE_SYNC_ICON;
        activePill.classList.remove('sync-ready', 'sync-complete');
    }, 950);
}

function appendPill(pillData, skipAnim = false) {
    if (isPillHidden(pillData)) {
        pillDebugState.delete(pillData.series_id);
        const hiddenPill = document.getElementById(`pill-${pillData.series_id}`);
        if (hiddenPill) {
            const groupEl = hiddenPill.closest('.pill-group');
            hiddenPill.remove();
            cleanupEmptyPillGroup(groupEl);
        }
        return;
    }

    let existingPill = document.getElementById(`pill-${pillData.series_id}`);
    if (existingPill && !pillData.group_id) {
        const existingGroup = existingPill.closest('.pill-group');
        if (existingGroup?.dataset.groupId) {
            const existingGroupLabel = existingGroup.querySelector('.pill-group-label span')?.innerText || '';
            pillData = {
                ...pillData,
                group_id: existingGroup.dataset.groupId,
                group_label: existingGroupLabel,
                group_order: existingPill.dataset.groupOrder
            };
        }
    }
    const previousGroup = existingPill?.closest('.pill-group') || null;
    const shouldSkipPillDrop = skipAnim || (screenDashboard.classList.contains('active') && !dashboardIsProcessing);

    const pill = document.createElement('div');
    pill.className = 'anime-pill';
    pillDebugState.set(pillData.series_id, { ...pillData });
    if (pillData.manual_added) pill.classList.add('manual-pill');
    if (pillData.is_sequel_hint) pill.classList.add('sequel-pill');
    if (shouldSkipPillDrop) pill.classList.add('no-anim');
    pill.id = `pill-${pillData.series_id}`;

    const pillActuallyCompleted = isPillActuallyCompleted(pillData);
    let isNew = (!pillActuallyCompleted && !pillData.manual_added && pillData.has_new_ep) ? "true" : "false";
    let isCompleted = pillActuallyCompleted ? "true" : "false";
    pill.setAttribute('data-new', isNew);
    pill.setAttribute('data-completed', isCompleted);
    pill.setAttribute('data-manual', pillData.manual_added ? "true" : "false");
    if (pillData.is_sequel_hint) {
        if (pillData.hint_source_series_id) pill.setAttribute('data-hint-source-series-id', pillData.hint_source_series_id);
        if (pillData.anilist_id) pill.setAttribute('data-anilist-id', String(pillData.anilist_id));
        pill.setAttribute('data-hint-title', String(pillData.title || '').toLowerCase());
    }

    if (pillData.isError) pill.style.borderColor = 'var(--danger)';

    const pillFormat = String(pillData.format || '').toUpperCase();
    const effectiveStatus = pillData.status === 'completed' && !pillActuallyCompleted ? 'watching' : pillData.status;
    let statusClass = effectiveStatus;
    let statusText = pillData.watch_order_label || statusTextMap[effectiveStatus] || String(effectiveStatus || '').replace(/_/g, ' ');
    const effectiveAction = pillData.action === 'Completed' && !pillActuallyCompleted ? 'Up To Date' : pillData.action;
    let actionClass = effectiveAction === 'Linked' || effectiveAction === 'Updated' ? 'updated' : (pillData.is_sequel_hint ? 'sequel-action' : '');
    let syncResult = pillData.isError ? 'failed' : (actionClass ? 'updated' : '');
    if (syncResult) pill.setAttribute('data-sync-result', syncResult);
    let newBadge = pillData.is_new ? `<span class="tag new">RECENTLY ADDED</span>` : '';

    let newEpBadge = '';
    const finaleDecision = evaluateFinaleRibbon(pillData);
    const finaleRibbonText = finaleDecision.text;
    pill.dataset.finaleReason = finaleDecision.reason;
    if (finaleRibbonText) {
        pill.classList.add('has-finale-ribbon');
    }
    const finaleRibbon = finaleRibbonText
        ? `<span class="pill-finale-ribbon" aria-label="${finaleRibbonText}"><span>${finaleRibbonText}</span></span>`
        : '';
    let manualDrawer = pillData.manual_added ? '<span class="manual-pill-drawer">UPDATE MANUALLY</span>' : '';
    const dismissHintBtn = pillData.is_sequel_hint ? `
        <button class="pill-dismiss-hint" type="button" aria-label="Hide hint" title="Hide hint">
            <svg xmlns="http://www.w3.org/2000/svg" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round">
                <path d="M18 6 6 18"></path>
                <path d="m6 6 12 12"></path>
            </svg>
        </button>
    ` : '';
    const canForceRefresh = !pillData.is_sequel_hint && (!pillData.manual_only || pillData.cr_series_id || pillData.cr_base_unique_key);
    const forceSyncBtn = canForceRefresh ? `
        <button class="pill-force-sync" type="button" title="Refresh from Crunchyroll" aria-label="Refresh entry from Crunchyroll">
            ${FORCE_SYNC_ICON}
        </button>
    ` : '';

    if (!pillActuallyCompleted && shouldShowDelayState(pillData)) {
        newEpBadge = `<span class="tag new pill-new-ep-badge" style="color: #ff5e5e; border: 1px solid #ff5e5e; box-shadow: 0 4px 10px rgba(255, 94, 94, 0.3); background: var(--bg-outer); z-index: 10; font-size: 9px;">${escapeHtml(getDelayBadgeText(pillData))}</span>`;
    } else if (!pillActuallyCompleted && pillData.has_new_ep) {
        newEpBadge = `<span class="tag new pill-new-ep-badge" style="color: #e6c200; border: 1px solid #e6c200; box-shadow: 0 4px 10px rgba(255, 215, 0, 0.3); background: var(--bg-outer); z-index: 10; font-size: 9px;">${getNewEpisodeBadgeText(pillData)}</span>`;
    }

    const actionMarkup = (() => {
        if (!pillData.is_sequel_hint) return `<div class="pill-action ${actionClass}">${effectiveAction}</div>`;

        const badges = [];
        if (pillData.watch_order_type === 'before_current') badges.push('<span class="pill-action-badge before-current">Watch First</span>');
        if (pillData.watch_order_type === 'main_next') badges.push('<span class="pill-action-badge sequel">Sequel</span>');
        if (pillData.watch_order_type === 'story_movie' || pillFormat === 'MOVIE') badges.push('<span class="pill-action-badge movie">Movie</span>');
        if (pillFormat === 'OVA' || pillFormat === 'OAD') badges.push('<span class="pill-action-badge ova">OVA</span>');
        if (pillFormat === 'SPECIAL') badges.push('<span class="pill-action-badge optional">Special</span>');
        if (pillData.relation_type === 'SIDE_STORY') badges.push('<span class="pill-action-badge side-story">Side Story</span>');
        else if (pillData.relation_type === 'OTHER') badges.push('<span class="pill-action-badge side-story">Other Story</span>');
        else if (pillData.relation_type === 'PREQUEL') badges.push('<span class="pill-action-badge prequel">Prequel</span>');
        if (pillData.watch_order_type === 'optional' && pillFormat !== 'OVA' && pillFormat !== 'OAD' && pillFormat !== 'SPECIAL' && pillFormat !== 'MOVIE') badges.push('<span class="pill-action-badge optional">Optional</span>');
        if (badges.length === 0) badges.push(`<span class="pill-action-badge sequel">${effectiveAction}</span>`);

        return `<div class="pill-action-stack ${actionClass}">${badges.join('')}</div>`;
    })();

    pill.innerHTML = `
        ${newEpBadge}
        ${finaleRibbon}
        ${manualDrawer}
        ${dismissHintBtn}
        ${forceSyncBtn}
        <img src="${pillData.cover || pillData.coverLg || POSTER_PLACEHOLDER_SMALL}" data-fallback-src="${pillData.coverLg || pillData.cover || POSTER_PLACEHOLDER_SMALL}" class="pill-cover">
        <div class="pill-info">
            <div class="pill-title">${pillData.title}</div>
            <div class="pill-tags">
                <span class="tag ${statusClass}">${statusText}</span>
                <span class="tag eps">EP ${pillData.eps} / ${pillData.total_eps || '?'}</span>
                ${!pillActuallyCompleted && pillData.recently_finished_airing ? `<span class="tag recently_finished_airing">RECENTLY FINISHED AIRING</span>` : (!pillActuallyCompleted && pillData.is_airing ? `<span class="tag airing">AIRING</span>` : '')}
                ${pillFormat === 'OVA' || pillFormat === 'OAD' ? `<span class="tag optional">OVA</span>` : ''}
                ${pillFormat === 'SPECIAL' ? `<span class="tag optional">SPECIAL</span>` : ''}
                ${pillFormat === 'MOVIE' ? `<span class="tag story_movie">MOVIE</span>` : ''}
                ${newBadge}
            </div>
        </div>
        ${actionMarkup}
    `;

    pill.tabIndex = 0;

    const forceSyncButton = pill.querySelector('.pill-force-sync');
    const dismissHintButton = pill.querySelector('.pill-dismiss-hint');
    attachImageFallback(pill.querySelector('.pill-cover'), POSTER_PLACEHOLDER_SMALL);
    if (dismissHintButton) {
        dismissHintButton.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            chrome.runtime.sendMessage({
                action: "dismiss_watch_order_hint",
                series_id: pillData.series_id,
                source_series_id: pillData.hint_source_series_id,
                anilist_id: pillData.anilist_id
            }, (res) => {
                if (!res || !res.success) {
                    showToast('warning', 'Could not hide this hint.');
                    return;
                }
                const groupEl = pill.closest('.pill-group');
                pill.remove();
                cleanupEmptyPillGroup(groupEl);
                showToast('success', 'Hint hidden.');
            });
        });
    }
    if (forceSyncButton) {
        let forceSyncHoverTimer = null;
        pill.addEventListener('mouseenter', () => {
            forceSyncHoverTimer = setTimeout(() => {
                pill.classList.add('sync-ready');
            }, 2000);
        });
        pill.addEventListener('mouseleave', () => {
            if (forceSyncHoverTimer) {
                clearTimeout(forceSyncHoverTimer);
                forceSyncHoverTimer = null;
            }
            if (!forceSyncButton.classList.contains('loading') && !forceSyncButton.classList.contains('complete')) {
                pill.classList.remove('sync-ready');
            }
        });
        forceSyncButton.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (forceSyncButton.classList.contains('loading')) return;

            forceSyncButton.classList.add('loading');
            forceSyncButton.classList.remove('complete');
            forceSyncButton.innerHTML = FORCE_SYNC_ICON;
            showToast('success', 'Entry refresh started.');
            chrome.runtime.sendMessage({
                action: "force_refresh_entry",
                series_id: pillData.series_id
            }, (res) => {
                forceSyncButton.classList.remove('loading');
                if (!res || !res.success) {
                    if (!pill.matches(':hover')) pill.classList.remove('sync-ready');
                    showToast('warning', res?.error || 'Could not refresh this entry from Crunchyroll.');
                } else {
                    const entryName = getToastEntryName(res.title || pillData.title);
                    if (res.result === 'updated') {
                        showToast('success', `${entryName} updated.`);
                    } else if (res.result === 'failed') {
                        showToast('warning', `${entryName} refresh failed.`);
                        if (!pill.matches(':hover')) pill.classList.remove('sync-ready');
                    } else {
                        showToast('success', `${entryName} is already up to date.`);
                    }
                    if (res.result !== 'failed') {
                        showForceSyncCompleteState(pillData.series_id, pill, forceSyncButton);
                    }
                }
            });
        });
    }

    pill.addEventListener('click', () => {
        setTimeout(() => {
            openModal(pillData);

            pill.blur();
        }, 400);
    });

    if (existingPill) {
        const pillContainer = ensurePillGroup(pillData);
        const currentContainer = existingPill.parentElement;
        if (currentContainer === pillContainer) {
            if (pillContainer !== syncFeed) {
                const seasonOrder = Number(pillData.group_order);
                pill.dataset.groupOrder = Number.isFinite(seasonOrder)
                    ? String(seasonOrder)
                    : (existingPill.dataset.groupOrder || '999');
            }
            existingPill.replaceWith(pill);
        } else {
            existingPill.remove();
            appendPillInSeasonOrder(pillContainer, pill, pillData);
            cleanupEmptyPillGroup(previousGroup);
        }
    } else {
        const pillContainer = ensurePillGroup(pillData);
        appendPillInSeasonOrder(pillContainer, pill, pillData);
    }

    if (!shouldSkipPillDrop) {
        pill.classList.remove('no-anim');
        const feedHidden = processingUI.style.display === 'none' || isCheckmarkPhase;
        if (feedHidden) {
            pill.dataset.pendingDrop = 'true';
        } else {
            triggerPillDropAnimation(pill);
        }
    }
    updatePillGroupState(pill.closest('.pill-group'));

    if (typeof applyPillFilter === 'function') applyPillFilter();
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {

    if (msg.action === "SYNC_PHASE") {
        latestSyncPhase = String(msg.payload?.text || '').trim();
        if (latestSyncPhase && !isCheckmarkPhase && !firstPillShown) {
            syncText.innerText = latestSyncPhase;
        }
    }

    if (msg.action === "SYNC_LOG") {
        if (!firstPillShown && !isCheckmarkPhase) { syncText.innerText = msg.text || "Processing..."; }
    }

    if (msg.payload && msg.payload.stats && !msg.payload.stats.entryRefresh) {
        const s = msg.payload.stats;
        uiTotal.innerText = s.total || 0;
        uiSuccess.innerText = s.updated !== undefined ? s.updated : 0;
        uiFailed.innerText = s.failed || 0;
        syncCounterClickState();
        updateSyncProgress(s);
    }

    if (msg.action === "PILL_UPDATE" && msg.payload.pill) {
        const isManualAddUpdate = msg.payload.pill.manual_added && msg.payload.pill.action === "Manual";
        if (!isManualAddUpdate) transitionToFeed();
        appendPill(msg.payload.pill);
        updateSyncProgress(msg.payload.stats || {});

        // --- NEW: Live-update the open modal ---
        if (currentActivePill && currentActivePill.series_id === msg.payload.pill.series_id) {
            Object.assign(currentActivePill, msg.payload.pill);
            const modalTotalLabel = document.getElementById('modal-eps-total');
            if (modalTotalLabel) modalTotalLabel.innerText = `/ ${msg.payload.pill.total_eps || '?'}`;
        }
    }

    if (msg.action === "ENTRY_DELETED" && msg.payload && msg.payload.series_id) {
        const pillNode = document.getElementById(`pill-${msg.payload.series_id}`);
        if (pillNode) {
            const groupEl = pillNode.closest('.pill-group');
            pillNode.remove();
            cleanupEmptyPillGroup(groupEl);
        }
        if (currentActivePill && currentActivePill.series_id === msg.payload.series_id) {
            setDetailModalOpen(false);
            setModalContainerOpen(false);
            currentActivePill = null;
        }
    }

    if (msg.action === "MAL_DETAILS_FETCHED") {
        const payloadData = msg.payload || {};
        const requestIdMatches = payloadData.request_id === undefined || payloadData.request_id === activeModalDetailsRequestId;
        const isModalStillOpen = detailModal.classList.contains('active') && detailModal.getAttribute('aria-hidden') === 'false';
        if (isModalStillOpen && requestIdMatches && currentActivePill && (currentActivePill.mal_id == payloadData.mal_id || currentActivePill.anilist_id == payloadData.anilist_id)) {
            const details = payloadData.details;

            modalScore.innerText = details.score && details.score !== 'N/A' ? details.score : 'N/A';
            startModalStatRotation(details);
            if (details.userRating && (!currentActivePill.userRating || currentActivePill.userRating === '➕')) {
                currentActivePill.userRating = details.userRating;
                const toggleLabel = document.getElementById('radial-toggle-label');
                if (toggleLabel) toggleLabel.innerText = details.userRating;

                // Immediately turn off the pulsating animation since a rating exists
                const ratingToggleBtn = document.querySelector('.menu-tooltip .toggle');
                const ratingLabel = document.querySelector('.controls-header-row span.control-label');
                if (ratingToggleBtn) ratingToggleBtn.classList.remove('rating-glow-active');
                if (ratingLabel) ratingLabel.classList.remove('rating-text-shine');
            }
            document.getElementById('modal-season').innerText = details.season || 'Unknown';
            document.getElementById('modal-format').innerText = details.format || 'TV';
            setModalStudioName(details.studio);
            setModalBroadcastLabel(details.broadcast, details.broadcast_source);
            setModalDelayMessage(shouldShowDelayState(details) ? (details.delay_text || '') : '');

            setModalDescription(details.description);

            currentActivePill.score = details.score;
            currentActivePill.popularity = details.popularity;
            currentActivePill.rank = details.rank;
            currentActivePill.members = details.members;
            currentActivePill.scored_by = details.scored_by;
            currentActivePill.favorites = details.favorites;
            currentActivePill.trending = details.trending;
            currentActivePill.rated_rank = details.rated_rank;
            currentActivePill.popular_rank = details.popular_rank;
            currentActivePill.ranking_highlight_label = details.ranking_highlight_label;
            currentActivePill.ranking_highlight_value = details.ranking_highlight_value;
            currentActivePill.ranking_cards = details.ranking_cards;
            currentActivePill.description = details.description;
            currentActivePill.season = details.season;
            currentActivePill.format = details.format;
            currentActivePill.studio = details.studio;
            currentActivePill.year = details.year;
            currentActivePill.broadcast = details.broadcast;
            currentActivePill.broadcast_source = details.broadcast_source;
            currentActivePill.anime_schedule_delay_text = details.delay_text || null;
            currentActivePill.anime_schedule_delay_kind = details.delay_kind || null;
            currentActivePill.is_delayed = Boolean(details.is_delayed);

            document.getElementById('modal-loader').style.display = 'none';
            document.getElementById('modal-details-content').style.opacity = '1';
        }
    }

    if (msg.action === "MANUAL_SEARCH_RESULTS") {
        searchCache = msg.payload?.results || [];
        renderCachedResults();
    }

    if (msg.action === "SYNC_COMPLETE") {
        dashboardIsProcessing = false;
        transitionToFeed();
        headerStatus.innerText = 'COMPLETE';
        headerStatus.style.background = 'var(--success)';

        progressBar.style.width = '100%';
        progressBar.style.backgroundColor = 'var(--success)';
        progressBar.style.backgroundImage = 'none';

        const doneDiv = document.createElement('div');
        doneDiv.id = 'sync-complete-msg';
        doneDiv.style.textAlign = 'center'; doneDiv.style.color = 'var(--success)'; doneDiv.style.fontWeight = 'bold'; doneDiv.style.padding = '10px';

        const s = msg.payload.stats;
        if (s.updated === 0 && s.failed === 0 && s.skipped > 0) { doneDiv.innerText = "All items already synced!"; }
        else { doneDiv.innerText = "All items processed successfully!"; }

        syncFeed.appendChild(doneDiv);

        setTimeout(() => {
            const progressWrapper = document.querySelector('.progress-wrapper');
            if (progressWrapper) progressWrapper.classList.add('hidden');

            const doneMsg = document.getElementById('sync-complete-msg');
            if (doneMsg) {
                doneMsg.style.transition = 'opacity 0.4s ease, max-height 0.4s ease, padding 0.4s ease, margin 0.4s ease';
                doneMsg.style.opacity = '0';
                doneMsg.style.maxHeight = '0px';
                doneMsg.style.padding = '0';
                doneMsg.style.margin = '0';
                doneMsg.style.overflow = 'hidden';
            }
            if (document.querySelector('#sync-feed .anime-pill')) {
                maybeStartQuickStartTour('dashboard', 450);
            }
        }, 3000);
    }
});

async function executeSync(targetName) {
    document.querySelector('.progress-wrapper').classList.remove('hidden');
    document.getElementById('sync-progress-bar').style.width = '0%';
    firstPillShown = false;
    isCheckmarkPhase = true;
    latestSyncPhase = 'Connecting to Crunchyroll...';

    showDashboard();
    syncText.innerText = latestSyncPhase;

    syncFeed.innerHTML = '';
    pillDebugState.clear();
    syncFeed.scrollTop = 0;
    progressBar.style.width = '0%';
    progressBar.style.backgroundColor = 'var(--cr-orange)';
    progressBar.style.backgroundImage = 'linear-gradient(45deg, rgba(255,255,255,0.15) 25%, transparent 25%, transparent 50%, rgba(255,255,255,0.15) 50%, rgba(255,255,255,0.15) 75%, transparent 75%, transparent)';

    chrome.runtime.sendMessage({ action: "start_sync", target: targetName }, async (response) => {
        if (response && response.success) {
            syncLoader.style.display = 'none';
            syncIcon.style.display = 'block';

            syncIcon.innerHTML = `
                <video id="success-tick-vid" width="110" height="110" autoplay muted playsinline disablePictureInPicture style="pointer-events: none; outline: none;">
                    <source src="Checkmark.webm" type="video/webm">
                </video>
            `;

            const vid = document.getElementById('success-tick-vid');
            if (vid) {
                vid.loop = false;
                let maxTime = 0;

                vid.addEventListener('timeupdate', function () {
                    if (this.currentTime >= 0.95) this.pause();
                    else if (this.currentTime < maxTime && maxTime > 0.5) { this.pause(); this.currentTime = maxTime; }
                    else maxTime = Math.max(maxTime, this.currentTime);
                });
            }

            const count = (response && response.count) ? response.count : 0;
            syncText.innerText = `Payload secured! Found ${count} items.`;

            await new Promise(r => setTimeout(r, 3000));
            isCheckmarkPhase = false;

            if (syncFeed.children.length > 0) {
                transitionToFeed();
                syncFeed.scrollTop = 0;
            } else if (!firstPillShown) {
                syncIcon.style.display = 'none';
                syncIcon.innerHTML = '';
                syncLoader.style.display = 'block';
                processingUI.style.display = 'none';
                syncStatusBox.style.display = 'flex';
                syncText.innerText = latestSyncPhase || `Checking airing updates...`;
            }
        } else {
            dashboardIsProcessing = false;
            isCheckmarkPhase = false;
            syncLoader.style.display = 'none';
            syncIcon.style.display = 'block';
            syncIcon.innerText = '❌';
            syncText.innerText = "ERROR: Connection refused.";
            syncText.style.color = "var(--danger)";
            headerStatus.innerText = 'FAILED';
            headerStatus.style.background = 'var(--danger)';
        }
    });
}
document.getElementById('btn-history').addEventListener('click', () => setTimeout(() => executeSync('History'), 400));
document.getElementById('btn-watchlist').addEventListener('click', () => setTimeout(() => executeSync('Watchlist'), 400));
if (btnAddEntry) {
    btnAddEntry.addEventListener('click', () => {
        currentActivePill = null;
        openManualSearchModal('add');
    });
}

window.watchmarkDebug = {
    crLatest(query = 'slime') {
        return new Promise((resolve) => {
            chrome.runtime.sendMessage({
                action: 'debug_cr_latest_for_title',
                query
            }, (response) => {
                resolve(response);
            });
        });
    },
    crNewlyAdded(limit = 100) {
        return new Promise((resolve) => {
            chrome.runtime.sendMessage({
                action: 'debug_cr_newly_added_list',
                limit
            }, (response) => {
                if (!response?.success) {
                    console.warn('[CR Newly Added Debug] Request failed', response);
                }
                resolve(response);
            });
        });
    },
    crSimulcastRebuild(seriesIds = []) {
        return new Promise((resolve) => {
            chrome.runtime.sendMessage({
                action: 'debug_rebuild_cr_new_episode_tags_from_simulcast',
                series_ids: Array.isArray(seriesIds) ? seriesIds : []
            }, (response) => {
                if (!response?.success) {
                    console.warn('[CR Simulcast Rebuild Debug] Request failed', response);
                }
                resolve(response);
            });
        });
    },
    forceSequelHint(queryOrSeriesId) {
        const effectiveValue = typeof queryOrSeriesId === 'string' ? queryOrSeriesId.trim() : '';
        if (!effectiveValue) {
            const result = { success: false, error: 'Provide a title or series id for the first sequel-hint test.' };
            return Promise.resolve(result);
        }
        const payload = effectiveValue.includes('_S')
            ? { action: "debug_force_sequel_hint", series_id: effectiveValue }
            : { action: "debug_force_sequel_hint", query: effectiveValue };

        return new Promise((resolve) => {
            chrome.runtime.sendMessage(payload, (response) => {
                if (chrome.runtime.lastError) {
                    const result = { success: false, error: chrome.runtime.lastError.message };
                    resolve(result);
                    return;
                }

                resolve(response);
            });
        });
    },
    hideHint(queryOrSeriesId) {
        const effectiveValue = typeof queryOrSeriesId === 'string' ? queryOrSeriesId.trim().toLowerCase() : '';
        if (!effectiveValue) {
            const result = { success: false, error: 'Provide a hint title or hint series id to hide.' };
            return Promise.resolve(result);
        }

        const hintPills = Array.from(document.querySelectorAll('#sync-feed .anime-pill.sequel-pill'));
        const matchedPill = hintPills.find((pill) => {
            const pillSeriesId = pill.id?.replace(/^pill-/, '') || '';
            const hintTitle = pill.getAttribute('data-hint-title') || '';
            return pillSeriesId.toLowerCase() === effectiveValue || hintTitle.includes(effectiveValue);
        });

        if (!matchedPill) {
            const result = { success: false, error: 'No matching hint pill found in the current dashboard feed.' };
            return Promise.resolve(result);
        }

        const seriesId = matchedPill.id?.replace(/^pill-/, '') || null;
        const sourceSeriesId = matchedPill.getAttribute('data-hint-source-series-id') || null;
        const anilistId = matchedPill.getAttribute('data-anilist-id') || null;

        return new Promise((resolve) => {
            chrome.runtime.sendMessage({
                action: "dismiss_watch_order_hint",
                series_id: seriesId,
                source_series_id: sourceSeriesId,
                anilist_id: anilistId
            }, (response) => {
                if (chrome.runtime.lastError) {
                    const result = { success: false, error: chrome.runtime.lastError.message };
                    resolve(result);
                    return;
                }

                if (response?.success) {
                    const groupEl = matchedPill.closest('.pill-group');
                    matchedPill.remove();
                    cleanupEmptyPillGroup(groupEl);
                }

                resolve(response);
            });
        });
    }
};

const filterRadios = document.querySelectorAll('input[name="sync-filter"]');
const syncFeedContainer = document.getElementById('sync-feed');
const completedFilterLabel = document.querySelector('label[for="filter-completed"]');
let completedResultFilter = null;

function setCompletedResultFilter(nextFilter) {
    completedResultFilter = nextFilter;
    if (completedFilterLabel) completedFilterLabel.innerText = nextFilter ? nextFilter.toUpperCase() : 'COMPLETED';
}

function getCounterValue(counterEl) {
    const parsed = parseInt(counterEl?.innerText || '0', 10);
    return Number.isNaN(parsed) ? 0 : parsed;
}

function syncCounterClickState() {
    const hasUpdated = getCounterValue(uiSuccess) > 0;
    const hasFailed = getCounterValue(uiFailed) > 0;
    statUpdatedBox?.classList.toggle('is-clickable', hasUpdated);
    statFailedBox?.classList.toggle('is-clickable', hasFailed);
    if ((completedResultFilter === 'updated' && !hasUpdated) || (completedResultFilter === 'failed' && !hasFailed)) {
        setCompletedResultFilter(null);
        clearCounterAurora();
    }
}

function updateCounterAurora(event, resultType) {
    if (!statsContainer) return;
    const rect = statsContainer.getBoundingClientRect();
    statsContainer.style.setProperty('--counter-aurora-x', `${event.clientX - rect.left}px`);
    statsContainer.style.setProperty('--counter-aurora-y', `${event.clientY - rect.top}px`);
    statsContainer.classList.toggle('counter-hover-updated', resultType === 'updated');
    statsContainer.classList.toggle('counter-hover-failed', resultType === 'failed');
}

function clearCounterAurora() {
    statsContainer?.classList.remove('counter-hover-updated', 'counter-hover-failed');
}

function applyPillFilter() {
    const activeFilter = document.querySelector('input[name="sync-filter"]:checked')?.value || 'all';
    const allPills = syncFeedContainer.querySelectorAll('.anime-pill');

    allPills.forEach(pill => {
        if (activeFilter === 'all') pill.style.display = 'flex';
        else if (activeFilter === 'new') pill.style.display = pill.getAttribute('data-new') === 'true' ? 'flex' : 'none';
        else if (activeFilter === 'completed') {
            if (completedResultFilter) {
                pill.style.display = pill.getAttribute('data-sync-result') === completedResultFilter ? 'flex' : 'none';
            } else {
                pill.style.display = pill.getAttribute('data-completed') === 'true' ? 'flex' : 'none';
            }
        }
    });

    syncFeedContainer.querySelectorAll('.pill-group').forEach(updatePillGroupState);
}

filterRadios.forEach(radio => {
    radio.addEventListener('change', (e) => {
        setCompletedResultFilter(null);
        applyPillFilter();
    });
});

completedFilterLabel?.addEventListener('click', () => {
    if (!completedResultFilter) return;
    setCompletedResultFilter(null);
    applyPillFilter();
});

function activateCounterFilter(resultType) {
    const counterEl = resultType === 'updated' ? uiSuccess : uiFailed;
    if (getCounterValue(counterEl) <= 0) return;

    const completedRadio = document.getElementById('filter-completed');
    if (completedRadio) completedRadio.checked = true;
    setCompletedResultFilter(resultType);
    applyPillFilter();
}

statUpdatedBox?.addEventListener('click', () => activateCounterFilter('updated'));
statFailedBox?.addEventListener('click', () => activateCounterFilter('failed'));
statUpdatedBox?.addEventListener('mousemove', (event) => {
    if (statUpdatedBox.classList.contains('is-clickable')) updateCounterAurora(event, 'updated');
});
statFailedBox?.addEventListener('mousemove', (event) => {
    if (statFailedBox.classList.contains('is-clickable')) updateCounterAurora(event, 'failed');
});
statUpdatedBox?.addEventListener('mouseleave', clearCounterAurora);
statFailedBox?.addEventListener('mouseleave', clearCounterAurora);
syncCounterClickState();

// ==========================================
// --- LIVE TRACKING UI LOGIC ---
// ==========================================
const autoSyncToggle = document.getElementById('autoSyncToggle');
const btnGroup = document.querySelector('.btn-group');
const liveContainer = document.getElementById('live-tracking-container');
const livePill = document.getElementById('live-tracking-pill');
const liveCover = document.getElementById('live-cover');
const liveTitle = document.getElementById('live-title');
const liveEpTitle = document.getElementById('live-ep-title');
const liveProgressFill = document.getElementById('live-progress-fill');
const liveTimeText = document.getElementById('live-time-text');
const liveScanningStatus = document.getElementById('live-scanning-status');
const liveActiveHeader = document.getElementById('live-active-header');

function formatTime(seconds) {
    if (!seconds || isNaN(seconds)) return "00:00";
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60).toString().padStart(2, '0');
    const s = Math.floor(seconds % 60).toString().padStart(2, '0');
    return h > 0 ? `${h}:${m}:${s}` : `${m}:${s}`;
}

function toggleLiveUI(isActive, skipAnimation = false) {
    let tempStyle = null;
    if (skipAnimation) {
        tempStyle = document.createElement('style');
        tempStyle.innerHTML = '* { transition: none !important; animation: none !important; }';
        document.head.appendChild(tempStyle);
    }

    if (isActive) {
        btnGroup.classList.add('hidden');
        liveContainer.classList.add('active');
        liveScanningStatus.style.display = 'flex';
        liveActiveHeader.style.display = 'none';
    } else {
        btnGroup.classList.remove('hidden');
        liveContainer.classList.remove('active');
        livePill.style.display = 'none';
        setModalContainerOpen(false);
    }

    if (skipAnimation) {
        void document.body.offsetHeight;
        setTimeout(() => { if (tempStyle) tempStyle.remove(); }, 50);
    }
}

autoSyncToggle.addEventListener('change', (e) => {
    const isEnabled = e.target.checked;
    chrome.runtime.sendMessage({ action: "SET_AUTO_SYNC", enabled: isEnabled });
    toggleLiveUI(isEnabled, false);
});

livePill.addEventListener('click', () => { if (currentActivePill) openModal(currentActivePill); });

function updateLivePill(anime, currentEp, currentTime, duration, percentage, hasUpdatedMal) {
    currentActivePill = anime;

    liveScanningStatus.style.display = 'none';
    liveActiveHeader.style.display = 'flex';
    livePill.style.display = 'flex';

    liveCover.dataset.fallbackSrc = anime.coverLg || POSTER_PLACEHOLDER_SMALL;
    liveCover.src = anime.cover || anime.coverLg || POSTER_PLACEHOLDER_SMALL;
    attachImageFallback(liveCover, POSTER_PLACEHOLDER_SMALL);
    liveTitle.innerText = anime.title || 'Unknown Anime';
    document.getElementById('live-ep-counter').innerText = `${currentEp} / ${anime.total_eps || '?'}`;

    const tagsContainer = document.getElementById('live-tags-container');
    const existingBadge = livePill.querySelector('.floating-badge');
    if (existingBadge) existingBadge.remove();

    if (anime.is_delayed) {
        livePill.insertAdjacentHTML('afterbegin', `<span class="tag new floating-badge" style="position: absolute; top: -6px; right: -6px; color: #ff5e5e; border: 1px solid #ff5e5e; box-shadow: 0 4px 10px rgba(255, 94, 94, 0.3); background: var(--bg-outer); z-index: 10; font-size: 9px; padding: 3px 6px; border-radius: 6px;">${escapeHtml(getDelayBadgeText(anime))}</span>`);
    } else if (anime.has_new_ep) {
        livePill.insertAdjacentHTML('afterbegin', `<span class="tag new floating-badge" style="position: absolute; top: -6px; right: -6px; color: #e6c200; border: 1px solid #e6c200; box-shadow: 0 4px 10px rgba(255, 215, 0, 0.3); background: var(--bg-outer); z-index: 10; font-size: 9px; padding: 3px 6px; border-radius: 6px;">${getNewEpisodeBadgeText(anime, currentEp)}</span>`);
    }

    let isAiring = anime.status === "RELEASING" || anime.airing;
    let airingTag = isAiring ? `<span class="tag airing" style="padding: 2px 5px;">AIRING</span>` : '';
    let statusTag = '';

    if (hasUpdatedMal) {
        statusTag = `<span class="tag completed" style="padding: 2px 5px;">SYNCED</span>`;
        liveProgressFill.classList.add('synced');
        livePill.style.borderColor = 'var(--success)';
    } else {
        statusTag = `<span class="tag watching" style="padding: 2px 5px;">WATCHING</span>`;
        liveProgressFill.classList.remove('synced');
        livePill.style.borderColor = 'var(--cr-orange)';
    }

    tagsContainer.innerHTML = `${statusTag} ${airingTag}`;

    let epDisplay = `E${currentEp}`;
    if (anime.episode_title) epDisplay += `: ${anime.episode_title}`;
    liveEpTitle.innerText = epDisplay;

    liveProgressFill.style.width = `${Math.min((currentTime / duration) * 100, 100)}%`;
    liveTimeText.innerText = `${formatTime(currentTime)} / ${formatTime(duration)}`;
}

chrome.runtime.onMessage.addListener((msg) => {
    if (msg.action === "LIVE_TRACKING_STOPPED") {
        livePill.style.display = 'none';
        liveActiveHeader.style.display = 'none';
        liveScanningStatus.style.display = 'flex';
    }
    if (msg.action === "LIVE_TRACKING_TICK" && autoSyncToggle.checked) {
        updateLivePill(msg.payload.anime, msg.payload.currentEp, msg.payload.currentTime, msg.payload.duration, msg.payload.percentage, msg.payload.hasUpdatedMal);
    }
});
