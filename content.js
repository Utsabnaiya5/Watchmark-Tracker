// content.js

if (!window.__crSyncContentLoaded) {
    window.__crSyncContentLoaded = true;

    let autoSyncEnabled = false;
    let syncInterval = null;
    let missingVideoTicks = 0;
    let lastTelemetryAt = 0;

// 1. Extract Episode ID directly from the URL
    function getEpisodeId() {
        const path = window.location.pathname.split('/');
        const watchIndex = path.indexOf('watch');
        if (watchIndex !== -1 && path[watchIndex + 1]) {
            return path[watchIndex + 1]; // e.g., GE00345531ENUS
        }
        return null;
    }

    function getActiveVideo() {
        const videos = Array.from(document.querySelectorAll('video'));
        return videos.find((video) => {
            const duration = Number(video.duration);
            return Number.isFinite(duration) && duration > 0 && video.readyState >= 1;
        }) || null;
    }

    function notifyVideoMissing(episodeId) {
        missingVideoTicks++;
        if (missingVideoTicks < 3) return;

        try {
            chrome.runtime.sendMessage({
                action: "LIVE_VIDEO_MISSING",
                episodeId: episodeId || null,
                url: window.location.href
            });
        } catch (e) {
            if (e.message && e.message.includes("Extension context invalidated")) {
                if (syncInterval) clearInterval(syncInterval);
            }
        }
    }

// 2. The Core Telemetry function
    function sendProgress() {
        if (!autoSyncEnabled) return;
        
        const video = getActiveVideo();
        const episodeId = getEpisodeId();
        const now = Date.now();

        if (video && episodeId && video.duration > 0) {
            if (now - lastTelemetryAt < 750) return;
            lastTelemetryAt = now;
            missingVideoTicks = 0;
            try {
                chrome.runtime.sendMessage({
                    action: "LIVE_VIDEO_PROGRESS",
                    episodeId: episodeId,
                    currentTime: video.currentTime,
                    duration: video.duration,
                    percentage: (video.currentTime / video.duration) * 100
                });
            } catch (e) {
                // Failsafe: Stops the script from spamming errors if you reload the extension in developer mode
                if (e.message.includes("Extension context invalidated")) {
                    if (syncInterval) clearInterval(syncInterval);
                }
            }
        } else {
            notifyVideoMissing(episodeId);
        }
    }

// 3. Listen for the Toggle Switch Instantly
    try {
        chrome.storage.local.get('autoSyncEnabled', (data) => {
            autoSyncEnabled = data.autoSyncEnabled || false;
            if (autoSyncEnabled) sendProgress();
        });

        chrome.storage.onChanged.addListener((changes) => {
            if (changes.autoSyncEnabled) {
                autoSyncEnabled = changes.autoSyncEnabled.newValue;
                if (autoSyncEnabled) {
                    sendProgress(); 
                }
            }
        });
    } catch(e) {}

// 4. Robust Polling (1 Second for real-time feel)
    syncInterval = setInterval(sendProgress, 1000);

    document.addEventListener('play', sendProgress, true);
    document.addEventListener('loadedmetadata', sendProgress, true);

    new MutationObserver(() => {
        if (autoSyncEnabled) sendProgress();
    }).observe(document.documentElement, { childList: true, subtree: true });
}
