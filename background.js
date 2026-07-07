importScripts("Fuse.js");
// ==========================================
// 1. MYANIMELIST OAUTH2 (PKCE) & UPDATER
// ==========================================
const MAL_CLIENT_ID = "8f2ade3dcbf1d29fc3bd0e14c76a1190";
const SUPABASE_URL = "https://yrmjmyvfxcecbnzmxhlo.supabase.co";
const SUPABASE_PUBLISHABLE_KEY = "sb_publishable_7pd-ZrrHOsNZFnRh0tClGg_G-Cm5Yrz";
const CLOUD_SYNCED_KEYS = [
    "syncMemory",
    "sync_mode",
    "autoSyncEnabled",
    "auto_completion_threshold",
    "quickStart"
];
const CLOUD_INITIAL_SYNC_ALARM = "cloud-initial-sync";
const CLOUD_REQUEST_TIMEOUT_MS = 30000;
const CLOUD_STALE_SYNC_MS = 90000;
const AUDIT_LOG_KEY = "auditLog";
const AUDIT_LOG_LIMIT = 50;
const DEBUG_ANILIST_MATCHING = false;
const ENABLE_VERBOSE_TRACE_LOGS = false;
const ANIME_SCHEDULE_API_BASE = "https://animeschedule.net/api/v3";
const ANIME_SCHEDULE_CACHE_MS = 10 * 60 * 1000;
const ANIME_SCHEDULE_TIMETABLE_CACHE_MS = 6 * 60 * 60 * 1000;
const ANIME_SCHEDULE_TIMEZONE = "Asia/Kolkata";
let cloudSyncTimer = null;
let cloudSyncInFlight = null;
let cloudSyncRequested = false;
let cloudMetaUpdateQueue = Promise.resolve();
let applyingCloudState = false;
let animeScheduleCache = new Map();
let animeScheduleTimetableCache = new Map();
let animeScheduleReleaseTimeCache = new Map();

function verboseTraceLog(...args) {
    if (ENABLE_VERBOSE_TRACE_LOGS) console.log(...args);
}

async function callCloudFunction(functionName, body, deviceToken = null) {
    const headers = {
        "Content-Type": "application/json",
        "apikey": SUPABASE_PUBLISHABLE_KEY
    };
    if (deviceToken) headers.Authorization = `Bearer ${deviceToken}`;
    if (functionName === "cloud-sync" && body?.action !== "disconnect") {
        await chrome.storage.local.set({ cloud_sync_started_at: Date.now() });
    }

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), CLOUD_REQUEST_TIMEOUT_MS);
    try {
        const response = await fetch(`${SUPABASE_URL}/functions/v1/${functionName}`, {
            method: "POST",
            headers,
            body: JSON.stringify(body),
            signal: controller.signal
        });
        const result = await response.json().catch(() => ({}));
        if (!response.ok || result.success === false) {
            throw new Error(result.error || `Cloud request failed (${response.status}).`);
        }
        return result;
    } catch (error) {
        if (error?.name === "AbortError") {
            throw new Error("Cloud request timed out. Please try Sync Now.");
        }
        throw error;
    } finally {
        clearTimeout(timeoutId);
    }
}

function cloudMemoryEntryKey(key) {
    return `memory:${encodeURIComponent(key)}`;
}

function cloudSettingEntryKey(key) {
    return `setting:${key}`;
}

const CLOUD_FIELD_MERGE_KEYS = [
    "eps",
    "status",
    "score",
    "rating",
    "mal_id",
    "anilist_id",
    "manual_added",
    "is_hidden",
    "hidden",
    "show_in_watchlist",
    "airing",
    "has_new_ep",
    "new_ep_count",
    "new_ep_count_source",
    "recently_finished_airing",
    "recently_finished_airing_at",
    "is_delayed",
    "anime_schedule_status",
    "anime_schedule_delayed_until",
    "anime_schedule_delay_text",
    "anime_schedule_delay_kind",
    "anime_schedule_next_episode",
    "anime_schedule_next_at",
    "anime_schedule_latest_aired_episode",
    "anime_schedule_latest_aired_at",
    "broadcast",
    "broadcast_source",
    "sequel_hint",
    "watch_order_hint"
];

function getChangedCloudFields(oldEntry = {}, newEntry = {}) {
    return CLOUD_FIELD_MERGE_KEYS.filter((field) => {
        return JSON.stringify(oldEntry?.[field]) !== JSON.stringify(newEntry?.[field]);
    });
}

function getInitialCloudFieldMeta(entry, timestamp) {
    const fields = {};
    if (!entry || typeof entry !== "object") return fields;
    CLOUD_FIELD_MERGE_KEYS.forEach((field) => {
        if (entry[field] !== undefined) fields[field] = timestamp;
    });
    return fields;
}

function mergeCloudFieldMeta(localFields = {}, remoteFields = {}) {
    const merged = { ...localFields };
    Object.entries(remoteFields || {}).forEach(([field, remoteValue]) => {
        const localTime = new Date(merged[field] || 0).getTime();
        const remoteTime = new Date(remoteValue || 0).getTime();
        if (remoteTime > localTime) merged[field] = remoteValue;
    });
    return merged;
}

function hasNewerRemoteCloudField(localFields = {}, remoteFields = {}) {
    return CLOUD_FIELD_MERGE_KEYS.some((field) => {
        const localTime = new Date(localFields?.[field] || 0).getTime();
        const remoteTime = new Date(remoteFields?.[field] || 0).getTime();
        return remoteTime > localTime;
    });
}

function mergeCloudMemoryEntry(localEntry = {}, remoteEntry = {}, localFields = {}, remoteFields = {}, preferRemote = false) {
    const merged = preferRemote ? { ...localEntry, ...remoteEntry } : { ...remoteEntry, ...localEntry };
    CLOUD_FIELD_MERGE_KEYS.forEach((field) => {
        const localTime = new Date(localFields?.[field] || 0).getTime();
        const remoteTime = new Date(remoteFields?.[field] || 0).getTime();
        if (remoteTime > localTime) merged[field] = remoteEntry?.[field];
        else if (localTime > remoteTime) merged[field] = localEntry?.[field];
    });
    return merged;
}

async function getCurrentCloudEntries() {
    const data = await chrome.storage.local.get(CLOUD_SYNCED_KEYS);
    const entries = {};
    const memory = data.syncMemory && typeof data.syncMemory === "object" ? data.syncMemory : {};
    Object.entries(memory).forEach(([key, value]) => {
        entries[cloudMemoryEntryKey(key)] = value;
    });
    CLOUD_SYNCED_KEYS.filter((key) => key !== "syncMemory").forEach((key) => {
        if (data[key] !== undefined) entries[cloudSettingEntryKey(key)] = data[key];
    });
    return entries;
}

async function applyPulledCloudEntries(entries) {
    if (!Array.isArray(entries) || entries.length === 0) return false;
    const stored = await chrome.storage.local.get([...CLOUD_SYNCED_KEYS, "cloud_entry_meta"]);
    const meta = stored.cloud_entry_meta && typeof stored.cloud_entry_meta === "object" ? { ...stored.cloud_entry_meta } : {};
    const memory = stored.syncMemory && typeof stored.syncMemory === "object" ? { ...stored.syncMemory } : {};
    const settingsToSet = {};
    const settingsToRemove = [];
    let memoryChanged = false;
    let applied = false;

    for (const entry of entries) {
        if (!entry?.entry_key || !entry.updated_at) continue;
        const localState = meta[entry.entry_key] || {};
        const localUpdatedAt = localState.updated_at;
        const localTime = new Date(localUpdatedAt || 0).getTime();
        const remoteTime = new Date(entry.updated_at).getTime();
        const localFields = localState.fields || {};
        const remoteFields = entry.field_meta || {};
        const isMemoryEntry = entry.entry_key.startsWith("memory:");
        const localDirty = localState.pushed_at !== localState.updated_at;
        if (localUpdatedAt && localTime >= remoteTime && (!isMemoryEntry || !hasNewerRemoteCloudField(localFields, remoteFields))) continue;

        const mergedFields = mergeCloudFieldMeta(localFields, remoteFields);
        const mergedUpdatedAt = new Date(Math.max(localTime, remoteTime)).toISOString();
        meta[entry.entry_key] = {
            updated_at: mergedUpdatedAt,
            deleted_at: entry.deleted_at || null,
            pushed_at: localDirty ? null : (localTime > remoteTime ? localState.pushed_at || null : entry.updated_at),
            fields: mergedFields
        };
        if (entry.entry_key.startsWith("memory:")) {
            const key = decodeURIComponent(entry.entry_key.slice("memory:".length));
            if (entry.deleted_at) delete memory[key];
            else {
                memory[key] = mergeCloudMemoryEntry(
                    memory[key] || {},
                    entry.data || {},
                    localFields,
                    remoteFields,
                    remoteTime >= localTime
                );
            }
            memoryChanged = true;
            applied = true;
        } else if (entry.entry_key.startsWith("setting:")) {
            const key = entry.entry_key.slice("setting:".length);
            if (!CLOUD_SYNCED_KEYS.includes(key) || key === "syncMemory") continue;
            if (entry.deleted_at) settingsToRemove.push(key);
            else settingsToSet[key] = entry.data;
            applied = true;
        }
    }

    if (!applied) return false;
    applyingCloudState = true;
    try {
        if (settingsToRemove.length) await chrome.storage.local.remove(settingsToRemove);
        await chrome.storage.local.set({
            ...settingsToSet,
            ...(memoryChanged ? { syncMemory: memory } : {}),
            cloud_entry_meta: meta
        });
        if (memoryChanged) syncMemory = memory;
    } finally {
        await new Promise((resolve) => setTimeout(resolve, 0));
        applyingCloudState = false;
    }
    return true;
}

async function initializeUntrackedCloudEntries(forceUpload = false) {
    const current = await getCurrentCloudEntries();
    const stored = await chrome.storage.local.get("cloud_entry_meta");
    const meta = stored.cloud_entry_meta && typeof stored.cloud_entry_meta === "object" ? { ...stored.cloud_entry_meta } : {};
    const now = new Date().toISOString();
    let changed = false;
    Object.keys(current).forEach((entryKey) => {
        if (forceUpload || !meta[entryKey]) {
            meta[entryKey] = {
                updated_at: now,
                deleted_at: null,
                pushed_at: null,
                fields: entryKey.startsWith("memory:") ? getInitialCloudFieldMeta(current[entryKey], now) : {}
            };
            changed = true;
        }
    });
    if (changed) await chrome.storage.local.set({ cloud_entry_meta: meta });
    return { current, meta };
}

async function pushCloudEntries(deviceToken, forceUpload = false) {
    const { current, meta } = await initializeUntrackedCloudEntries(forceUpload);
    const entries = Object.entries(meta).filter(([, state]) => {
        return forceUpload || state.pushed_at !== state.updated_at;
    }).map(([entryKey, state]) => ({
        entry_key: entryKey,
        data: state.deleted_at ? null : current[entryKey],
        updated_at: state.updated_at,
        deleted_at: state.deleted_at || null,
        field_meta: state.fields || {}
    })).filter((entry) => entry.deleted_at || entry.data !== undefined);

    for (let index = 0; index < entries.length; index += 500) {
        const batch = entries.slice(index, index + 500);
        await callCloudFunction("cloud-sync", {
            action: "push",
            entries: batch
        }, deviceToken);
        const latest = await chrome.storage.local.get("cloud_entry_meta");
        const latestMeta = latest.cloud_entry_meta && typeof latest.cloud_entry_meta === "object"
            ? { ...latest.cloud_entry_meta } : {};
        batch.forEach((entry) => {
            const state = latestMeta[entry.entry_key];
            if (state?.updated_at === entry.updated_at) state.pushed_at = entry.updated_at;
        });
        await chrome.storage.local.set({ cloud_entry_meta: latestMeta });
    }
}

async function connectCloud(provider) {
    const tokenKey = provider === "mal" ? "mal_access_token" : "anilist_access_token";
    const data = await chrome.storage.local.get([tokenKey]);
    if (!data[tokenKey]) {
        throw new Error(`Connect ${AUTH_SERVICE_LABELS[provider] || provider} before enabling device sync.`);
    }

    await chrome.storage.local.set({
        cloud_sync_phase: "connecting",
        cloud_sync_started_at: Date.now(),
        cloud_provider: provider,
        cloud_last_error: null
    });

    try {
        const result = await callCloudFunction("cloud-auth", {
            provider,
            accessToken: data[tokenKey],
            deviceName: `${navigator.platform || "Browser"} - CR Sync`
        });
        await chrome.storage.local.set({
            cloud_device_token: result.deviceToken,
            cloud_device_id: result.deviceId,
            cloud_provider: result.provider,
            cloud_username: result.username,
            cloud_sync_phase: "initial_sync",
            cloud_sync_started_at: Date.now(),
            cloud_last_error: null
        });
        await chrome.storage.local.remove(["cloud_entry_meta", "cloud_last_pulled_at", "cloud_last_synced_at"]);
        chrome.alarms.create(CLOUD_INITIAL_SYNC_ALARM, { when: Date.now() + 250 });
        syncCloudState().catch((error) => console.error("Initial cloud sync failed:", error));
        return getCloudStatus();
    } catch (error) {
        await chrome.storage.local.set({
            cloud_sync_phase: "error",
            cloud_sync_started_at: null,
            cloud_last_error: error.message || "Cloud connection failed."
        });
        throw error;
    }
}

async function getCloudStatus() {
    const data = await chrome.storage.local.get([
        "cloud_device_token",
        "cloud_device_id",
        "cloud_provider",
        "cloud_username",
        "cloud_sync_phase",
        "cloud_sync_started_at",
        "cloud_last_synced_at",
        "cloud_last_error"
    ]);
    const storedPhase = data.cloud_sync_phase || (data.cloud_device_token ? "ready" : "disconnected");
    const syncing = storedPhase === "connecting" || storedPhase === "initial_sync" || storedPhase === "syncing";
    const startedAt = Number(data.cloud_sync_started_at || 0);
    if (syncing && (!startedAt || Date.now() - startedAt > CLOUD_STALE_SYNC_MS)) {
        const error = "The previous cloud sync was interrupted. Click Sync Now to retry.";
        await chrome.storage.local.set({
            cloud_sync_phase: "error",
            cloud_sync_started_at: null,
            cloud_last_error: error
        });
        data.cloud_sync_phase = "error";
        data.cloud_sync_started_at = null;
        data.cloud_last_error = error;
    }
    return {
        success: true,
        connected: !!data.cloud_device_token,
        deviceId: data.cloud_device_id || null,
        provider: data.cloud_provider || null,
        username: data.cloud_username || null,
        phase: data.cloud_sync_phase || (data.cloud_device_token ? "ready" : "disconnected"),
        syncing: data.cloud_sync_phase === "connecting" ||
            data.cloud_sync_phase === "initial_sync" ||
            data.cloud_sync_phase === "syncing",
        lastSyncedAt: data.cloud_last_synced_at || null,
        error: data.cloud_last_error || null
    };
}

async function syncCloudState({ forceUpload = false } = {}) {
    if (cloudSyncInFlight) {
        cloudSyncRequested = true;
        return cloudSyncInFlight;
    }
    cloudSyncInFlight = (async () => {
        const auth = await chrome.storage.local.get(["cloud_device_token", "cloud_last_pulled_at"]);
        if (!auth.cloud_device_token) return getCloudStatus();
        const phaseState = await chrome.storage.local.get("cloud_sync_phase");
        await chrome.storage.local.set({
            cloud_sync_phase: phaseState.cloud_sync_phase === "initial_sync" ? "initial_sync" : "syncing",
            cloud_sync_started_at: Date.now(),
            cloud_last_error: null
        });

        const firstPull = await callCloudFunction("cloud-sync", {
            action: "pull",
            ...(auth.cloud_last_pulled_at ? { since: auth.cloud_last_pulled_at } : {})
        }, auth.cloud_device_token);
        const restored = await applyPulledCloudEntries(firstPull.entries);
        await pushCloudEntries(auth.cloud_device_token, forceUpload);
        const finalPull = await callCloudFunction("cloud-sync", {
            action: "pull",
            since: firstPull.syncedAt
        }, auth.cloud_device_token);
        await applyPulledCloudEntries(finalPull.entries);

        await chrome.storage.local.set({
            cloud_last_pulled_at: finalPull.syncedAt || firstPull.syncedAt,
            cloud_last_synced_at: finalPull.syncedAt || new Date().toISOString(),
            cloud_sync_phase: "ready",
            cloud_sync_started_at: null,
            cloud_last_error: null
        });
        return { ...(await getCloudStatus()), source: restored ? "server" : "client" };
    })().catch(async (error) => {
        await chrome.storage.local.set({
            cloud_sync_phase: "error",
            cloud_sync_started_at: null,
            cloud_last_error: error.message || "Cloud sync failed."
        });
        throw error;
    }).finally(() => {
        cloudSyncInFlight = null;
        if (cloudSyncRequested) {
            cloudSyncRequested = false;
            scheduleCloudSync();
        }
    });
    return cloudSyncInFlight;
}

async function disconnectCloud() {
    const data = await chrome.storage.local.get("cloud_device_token");
    if (data.cloud_device_token) {
        await callCloudFunction("cloud-sync", { action: "disconnect" }, data.cloud_device_token);
    }
    await chrome.storage.local.remove([
        "cloud_device_token",
        "cloud_device_id",
        "cloud_provider",
        "cloud_username",
        "cloud_sync_phase",
        "cloud_sync_started_at",
        "cloud_entry_meta",
        "cloud_last_pulled_at",
        "cloud_last_synced_at",
        "cloud_last_error"
    ]);
    return getCloudStatus();
}

function scheduleCloudSync() {
    if (cloudSyncTimer) clearTimeout(cloudSyncTimer);
    cloudSyncTimer = setTimeout(() => {
        cloudSyncTimer = null;
        syncCloudState().catch((error) => console.error("Automatic cloud sync failed:", error));
    }, 1500);
}

async function scheduleReleaseAlarmsFromSyncMemory(syncMemory) {
    if (!syncMemory || typeof syncMemory !== 'object') return;

    try {
        const allAlarms = await chrome.alarms.getAll();
        const existingReleaseAlarms = new Map();
        allAlarms.forEach((alarm) => {
            if (alarm.name && alarm.name.startsWith("release_")) {
                existingReleaseAlarms.set(alarm.name, alarm.scheduledTime);
            }
        });

        const nowSec = Math.floor(Date.now() / 1000);
        const targetAlarms = new Map();

        Object.entries(syncMemory).forEach(([key, entry]) => {
            if (!entry) return;
            if (entry.status !== 'watching' && entry.status !== 'plan_to_watch') return;
            if (entry.airing === false) return;

            const nextAt = Number(
                entry.anime_schedule_next_at
                || entry.next_airing_time
                || entry.cr_next_expected_at
                || entry.jp_next_expected_at
            );

            if (Number.isFinite(nextAt) && nextAt > nowSec) {
                const alarmName = `release_${key}`;
                targetAlarms.set(alarmName, nextAt * 1000);
            }
        });

        // Create or update alarms
        for (const [alarmName, scheduledTime] of targetAlarms.entries()) {
            const existingTime = existingReleaseAlarms.get(alarmName);
            if (!existingTime || Math.abs(existingTime - scheduledTime) > 5000) {
                chrome.alarms.create(alarmName, { when: scheduledTime });
                console.log(`[Watchmark Alarms] Scheduled release alarm: ${alarmName} at ${new Date(scheduledTime).toLocaleString()}`);
            }
        }

        // Clear obsolete alarms
        for (const alarmName of existingReleaseAlarms.keys()) {
            if (!targetAlarms.has(alarmName)) {
                chrome.alarms.clear(alarmName);
                console.log(`[Watchmark Alarms] Cleared obsolete release alarm: ${alarmName}`);
            }
        }
    } catch (e) {
        console.error("Error scheduling release alarms:", e);
    }
}

chrome.alarms.onAlarm.addListener((alarm) => {
    console.log("[Watchmark Alarm] Triggered:", alarm.name);
    if (alarm.name === CLOUD_INITIAL_SYNC_ALARM) {
        syncCloudState().catch((error) => console.error("Alarm cloud sync failed:", error));
        return;
    }

    if (alarm.name.startsWith("release_")) {
        const localKey = alarm.name.substring("release_".length);
        chrome.storage.local.get(["syncMemory", "new_episode_alert_source"], async (data) => {
            const memory = data.syncMemory || {};
            const entry = memory[localKey];
            if (!entry) return;

            const nextEpNum = entry.anime_schedule_next_episode || (Number(entry.eps) + 1);
            const alertSource = data.new_episode_alert_source === 'crunchyroll' ? 'crunchyroll' : 'japanese';

            // Double check Crunchyroll API first if it is a Crunchyroll show and CR alerts are preferred
            if (entry.cr_series_id && alertSource === 'crunchyroll') {
                try {
                    const crIndex = await fetchCrunchyrollSimulcastEpisodeIndex();
                    const candidate = crIndex.get(entry.cr_series_id);
                    if (candidate) {
                        const crLatest = Number(candidate.episodeNumber);
                        if (crLatest < nextEpNum) {
                            console.log(`[Release Alarm Check] Show ${entry.title} Ep ${nextEpNum} is not yet live on Crunchyroll. Retrying in 5 minutes.`);
                            chrome.alarms.create(alarm.name, { when: Date.now() + 5 * 60 * 1000 });
                            return;
                        }
                    }
                } catch (err) {
                    console.error("Error checking Crunchyroll simulcast in release alarm:", err);
                }
            }

            entry.has_new_ep = true;
            entry.new_ep_count = (entry.new_ep_count || 0) + 1;
            entry.anime_schedule_next_at = null;
            entry.next_airing_time = null;
            entry.cr_next_expected_at = null;
            entry.jp_next_expected_at = null;

            chrome.storage.local.set({ syncMemory: memory }, () => {
                broadcastToPopup("PILL_UPDATE", { pill: entry });
            });

            chrome.notifications.create(alarm.name, {
                type: "basic",
                iconUrl: "icons/icon128.png",
                title: "New Episode Released!",
                message: `${entry.title} - Episode ${nextEpNum} is now streaming!`,
                contextMessage: "Watchmark: Tracker",
                requireInteraction: true
            });
        });
    }
});

chrome.notifications.onClicked.addListener((notificationId) => {
    if (notificationId.startsWith("release_")) {
        const localKey = notificationId.substring("release_".length);
        chrome.storage.local.get(["syncMemory"], (data) => {
            const memory = data.syncMemory || {};
            const entry = memory[localKey];
            if (entry) {
                const url = entry.cr_series_id
                    ? `https://www.crunchyroll.com/series/${entry.cr_series_id}`
                    : (entry.mal_id ? `https://myanimelist.net/anime/${entry.mal_id}` : `https://anilist.co/anime/${entry.anilist_id}`);
                chrome.tabs.create({ url });
            }
        });
    }
});
const AUTH_SERVICE_LABELS = {
    mal: "MyAnimeList",
    anilist: "AniList"
};
const authWarningLastShown = {};

class SyncAuthError extends Error {
    constructor(service, reason) {
        const label = AUTH_SERVICE_LABELS[service] || service;
        const state = reason === 'expired' ? 'expired' : 'missing';
        super(`${label} auth ${state}`);
        this.name = "SyncAuthError";
        this.service = service;
        this.reason = state;
    }
}

function isSyncAuthError(error) {
    return error && error.name === "SyncAuthError";
}

function getAuthWarningMessage(service, reason) {
    const label = AUTH_SERVICE_LABELS[service] || service;
    if (reason === 'expired') {
        return `${label} session expired. Open Accounts and log in again before syncing ${label}.`;
    }
    return `${label} is not connected. Open Accounts and log in before syncing ${label}.`;
}

function queueGlobalToast(payload) {
    chrome.runtime.sendMessage({ action: "GLOBAL_TOAST", payload }).catch(async () => {
        const data = await chrome.storage.local.get("pendingGlobalToasts");
        const pending = Array.isArray(data.pendingGlobalToasts) ? data.pendingGlobalToasts : [];
        pending.push({ ...payload, createdAt: Date.now() });
        await chrome.storage.local.set({ pendingGlobalToasts: pending.slice(-5) });
    });
}

function showAuthWarning(service, reason) {
    const key = `${service}:${reason}`;
    const now = Date.now();
    if (authWarningLastShown[key] && now - authWarningLastShown[key] < 15000) return;
    authWarningLastShown[key] = now;

    queueGlobalToast({
        type: 'warning',
        message: getAuthWarningMessage(service, reason)
    });
}

async function clearServiceAuth(service) {
    if (service === 'mal') {
        await chrome.storage.local.remove(['mal_access_token', 'mal_refresh_token', 'mal_username']);
    } else if (service === 'anilist') {
        await chrome.storage.local.remove(['anilist_access_token', 'anilist_username']);
    }
}

function isUnauthorizedStatus(status) {
    return status === 401 || status === 403;
}

function hasAniListAuthError(body) {
    if (!body || !Array.isArray(body.errors)) return false;
    return body.errors.some((error) => {
        const message = String(error.message || '').toLowerCase();
        const status = Number(error.status || error.extensions?.status);
        return isUnauthorizedStatus(status) ||
            message.includes('unauthorized') ||
            message.includes('invalid token') ||
            message.includes('access token');
    });
}

function generateCodeVerifier() {
    const array = new Uint8Array(64);
    crypto.getRandomValues(array);
    return Array.from(array, c => c.toString(16).padStart(2, '0')).join('').substring(0, 128);
}

async function authenticateMAL() {
    const verifier = generateCodeVerifier();
    const redirectUri = chrome.identity.getRedirectURL();

    const authUrl = new URL('https://myanimelist.net/v1/oauth2/authorize');
    authUrl.searchParams.append('response_type', 'code');
    authUrl.searchParams.append('client_id', MAL_CLIENT_ID);
    authUrl.searchParams.append('code_challenge', verifier);
    authUrl.searchParams.append('code_challenge_method', 'plain');
    authUrl.searchParams.append('redirect_uri', redirectUri);
    authUrl.searchParams.append('state', 'sync_engine_123');

    try {
        const responseUrl = await chrome.identity.launchWebAuthFlow({ url: authUrl.href, interactive: true });
        const url = new URL(responseUrl);
        const code = url.searchParams.get('code');

        if (!code) throw new Error("User denied authorization.");

        const tokenParams = new URLSearchParams();
        tokenParams.append('client_id', MAL_CLIENT_ID);
        tokenParams.append('grant_type', 'authorization_code');
        tokenParams.append('code', code);
        tokenParams.append('code_verifier', verifier);
        tokenParams.append('redirect_uri', redirectUri);

        const tokenRes = await fetch('https://myanimelist.net/v1/oauth2/token', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: tokenParams.toString()
        });

        if (!tokenRes.ok) throw new Error("Failed to trade code for token.");

        const tokenData = await tokenRes.json();

        if (tokenData.access_token) {
            await chrome.storage.local.set({
                mal_access_token: tokenData.access_token,
                mal_refresh_token: tokenData.refresh_token
            });

            try {
                const userRes = await fetch('https://api.myanimelist.net/v2/users/@me', {
                    headers: { 'Authorization': `Bearer ${tokenData.access_token}` }
                });
                const userData = await userRes.json();
                if (userData.name) {
                    await chrome.storage.local.set({ mal_username: userData.name });
                    return { success: true, username: userData.name };
                }
            } catch (e) { console.error("Failed to fetch MAL username.", e); }

            return { success: true, username: "Linked" };
        }
    } catch (error) {
        console.error("MAL Auth Error:", error);
        return { success: false };
    }
}
// Wipe the saved popup UI state AND turn off Auto-Sync when the browser starts cold
chrome.runtime.onStartup.addListener(() => {
    chrome.storage.local.remove(['uiState', 'autoSyncEnabled']);
});
async function updateMALList(mal_id, eps, crStatus, score) {
    const data = await chrome.storage.local.get('mal_access_token');
    const token = data.mal_access_token;
    if (!token) throw new SyncAuthError('mal', 'missing');

    console.log(`[Sync Engine] [API Request] [MAL] Preparing list status fetch for mal_id: ${mal_id}`);
    let malStatus = crStatus;
    let isRewatching = null;
    let numTimesRewatched = null;

    if (crStatus === 'rewatching') {
        malStatus = 'watching';
        isRewatching = true;
    } else if (crStatus === 'watching') {
        isRewatching = false;
    }

    const getStartTime = Date.now();
    try {
        const getRes = await fetch(`https://api.myanimelist.net/v2/anime/${mal_id}?fields=my_list_status`, {
            headers: { 'Authorization': `Bearer ${token}` }
        });
        const getElapsed = Date.now() - getStartTime;
        if (isUnauthorizedStatus(getRes.status)) {
            console.error(`[Sync Engine] [API Response] [MAL] Fetch failed (401 Unauthorized) in ${getElapsed}ms. Token expired.`);
            await clearServiceAuth('mal');
            throw new SyncAuthError('mal', 'expired');
        }
        if (getRes.ok) {
            const malData = await getRes.json();
            console.log(`[Sync Engine] [API Response] [MAL] Current state fetched successfully in ${getElapsed}ms:`, malData);
            if (malData.my_list_status) {
                const currentMalStatus = malData.my_list_status.status;
                const currentIsRewatching = malData.my_list_status.is_rewatching;
                const currentRewatchCount = malData.my_list_status.num_times_rewatched || 0;

                if (crStatus === 'watching' && currentMalStatus === 'completed') {
                    if (eps === 1) {
                        isRewatching = true;
                    } else {
                        malStatus = 'completed';
                    }
                } else if (crStatus === 'completed' && currentIsRewatching) {
                    isRewatching = false;
                    numTimesRewatched = currentRewatchCount + 1;
                }

                if (!crStatus) malStatus = currentMalStatus;
            }
        } else {
            console.warn(`[Sync Engine] [API Response] [MAL] Fetch returned non-OK status ${getRes.status} in ${getElapsed}ms.`);
        }
    } catch (e) {
        if (isSyncAuthError(e)) throw e;
        console.error("[Sync Engine] [MAL] Rewatch Auto-Detect / Fetch Failed:", e);
    }

    const params = new URLSearchParams();

    if (eps !== null && eps !== undefined) params.append('num_watched_episodes', eps);
    if (score !== null && score !== undefined) params.append('score', score);
    if (malStatus) params.append('status', malStatus);
    if (isRewatching !== null) params.append('is_rewatching', isRewatching);
    if (numTimesRewatched !== null) params.append('num_times_rewatched', numTimesRewatched);
    if (malStatus === 'completed') {
        const today = new Date();
        const yyyy = today.getFullYear();
        const mm = String(today.getMonth() + 1).padStart(2, '0');
        const dd = String(today.getDate()).padStart(2, '0');
        params.append('finish_date', `${yyyy}-${mm}-${dd}`);
    }

    console.log(`[Sync Engine] [API Request] [MAL] Sending list update for mal_id: ${mal_id}. Payload:`, params.toString());
    const putStartTime = Date.now();
    const res = await fetch(`https://api.myanimelist.net/v2/anime/${mal_id}/my_list_status`, {
        method: 'PUT',
        headers: {
            'Authorization': `Bearer ${token}`,
            'Content-Type': 'application/x-www-form-urlencoded'
        },
        body: params.toString()
    });
    const putElapsed = Date.now() - putStartTime;

    if (isUnauthorizedStatus(res.status)) {
        console.error(`[Sync Engine] [API Response] [MAL] Update failed (401 Unauthorized) in ${putElapsed}ms.`);
        await clearServiceAuth('mal');
        throw new SyncAuthError('mal', 'expired');
    }
    if (!res.ok) {
        const errText = await res.text();
        console.error(`[Sync Engine] [API Response] [MAL] Update failed (HTTP ${res.status}) in ${putElapsed}ms. Error:`, errText);
        throw new Error(`MAL API Error: ${errText}`);
    }
    const resJson = await res.json();
    console.log(`[Sync Engine] [API Response] [MAL] Update succeeded (HTTP ${res.status}) in ${putElapsed}ms. Result:`, resJson);
    return resJson;
}

// ==========================================
// 1.5 ANILIST OAUTH2 & RATE LIMIT MANAGER
// ==========================================
const ANILIST_CLIENT_ID = "41292";
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const DISABLE_ACCOUNT_UPDATES_FOR_TESTING = false;
const RELEASE_DELAY_BUFFER_SECONDS = 5 * 60;
const DEFAULT_RELEASE_INTERVAL_SECONDS = 7 * 24 * 60 * 60;
const RECENTLY_FINISHED_AIRING_SECONDS = 7 * 24 * 60 * 60;

let alRemaining = 30;
let alReset = 0;

async function executeAniListQuery(query, variables) {
    let now = Math.floor(Date.now() / 1000);

    if (now < alReset && alRemaining <= 0) {
        let waitSecs = alReset - now;
        console.log(`[Rate Limit] Queueing request. Waiting ${waitSecs}s...`);
        await sleep((waitSecs * 1000) + 1000);
    }

    console.log(`[Sync Engine] [API Request] [AniList] Sending GraphQL query. Variables:`, variables);
    const startTime = Date.now();
    let res;
    try {
        res = await fetch('https://graphql.anilist.co', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
            body: JSON.stringify({ query, variables })
        });
    } catch (networkError) {
        const elapsed = Date.now() - startTime;
        console.error(`[Sync Engine] [API Failure] [AniList] Network error after ${elapsed}ms:`, networkError);
        broadcastToPopup("GLOBAL_TOAST", {
            type: 'error',
            message: 'Network Error: Lost connection to AniList tracking servers.'
        });
        throw networkError;
    }

    const elapsed = Date.now() - startTime;
    let remaining = res.headers.get('X-RateLimit-Remaining');
    let reset = res.headers.get('X-RateLimit-Reset');
    let retryAfter = res.headers.get('Retry-After');

    if (remaining !== null) alRemaining = parseInt(remaining);
    if (reset !== null) alReset = parseInt(reset);

    if (res.status === 429) {
        let waitTime = retryAfter ? parseInt(retryAfter) : (alReset - Math.floor(Date.now()/1000));
        if (waitTime < 1) waitTime = 30;
        console.log(`[Sync Engine] [API Response] [AniList] [429 Rate Limit] Hit. Latency: ${elapsed}ms. Retrying in ${waitTime}s...`);
        await sleep((waitTime * 1000) + 1000);
        return await executeAniListQuery(query, variables);
    }

    if (!res.ok) {
        console.error(`[Sync Engine] [API Response] [AniList] Error HTTP ${res.status} received in ${elapsed}ms.`);
        throw new Error(`AniList HTTP ${res.status}`);
    }

    const resJson = await res.json();
    console.log(`[Sync Engine] [API Response] [AniList] Success (HTTP ${res.status}) in ${elapsed}ms. Data:`, resJson);
    return resJson;
}

async function authenticateAniList() {
    const authUrl = `https://anilist.co/api/v2/oauth/authorize?client_id=${ANILIST_CLIENT_ID}&response_type=token`;
    try {
        const responseUrl = await chrome.identity.launchWebAuthFlow({ url: authUrl, interactive: true });
        const hashMatch = responseUrl.match(/access_token=([^&]*)/);
        if (!hashMatch || !hashMatch[1]) throw new Error("User denied authorization.");

        const token = hashMatch[1];
        await chrome.storage.local.set({ anilist_access_token: token });

        // FIX: Perform a direct fetch with the Authorization header to grab the username
        const query = `query { Viewer { name } }`;
        let res = await fetch('https://graphql.anilist.co', {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${token}`,
                'Content-Type': 'application/json',
                'Accept': 'application/json'
            },
            body: JSON.stringify({ query })
        });

        if (res.ok) {
            let userData = await res.json();
            if (userData.data?.Viewer?.name) {
                await chrome.storage.local.set({ anilist_username: userData.data.Viewer.name });
                return { success: true, username: userData.data.Viewer.name };
            }
        }

        return { success: true, username: "Linked" };
    } catch (error) {
        console.error("AniList Auth Error:", error);
        return { success: false };
    }
}

async function updateAniList(anilist_id, eps, crStatus, score) {
    const data = await chrome.storage.local.get('anilist_access_token');
    const token = data.anilist_access_token;
    if (!token) throw new SyncAuthError('anilist', 'missing');

    const statusMap = { 'watching': 'CURRENT', 'completed': 'COMPLETED', 'on_hold': 'PAUSED', 'dropped': 'DROPPED', 'plan_to_watch': 'PLANNING', 'rewatching': 'REPEATING' };
    const query = `mutation ($mediaId: Int, $progress: Int, $status: MediaListStatus, $scoreRaw: Int) { SaveMediaListEntry (mediaId: $mediaId, progress: $progress, status: $status, scoreRaw: $scoreRaw) { id } }`;

    const variables = { mediaId: anilist_id };
    if (eps !== null && eps !== undefined) variables.progress = eps;
    if (crStatus && statusMap[crStatus]) variables.status = statusMap[crStatus];
    if (score !== null && score !== undefined) variables.scoreRaw = parseInt(score) * 10;

    console.log(`[Sync Engine] [API Request] [AniList] Sending list update for anilist_id: ${anilist_id}. Variables:`, variables);
    const startTime = Date.now();
    let res = await fetch('https://graphql.anilist.co', {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ query, variables })
    });
    const elapsed = Date.now() - startTime;
    const bodyText = await res.text();
    let body = null;
    try {
        body = bodyText ? JSON.parse(bodyText) : null;
    } catch (e) { }

    if (isUnauthorizedStatus(res.status) || hasAniListAuthError(body)) {
        console.error(`[Sync Engine] [API Response] [AniList] Update failed (401 Unauthorized) in ${elapsed}ms.`);
        await clearServiceAuth('anilist');
        throw new SyncAuthError('anilist', 'expired');
    }
    if (!res.ok) {
        console.error(`[Sync Engine] [API Response] [AniList] Update failed (HTTP ${res.status}) in ${elapsed}ms. Error:`, bodyText);
        throw new Error(`AniList API Error: ${bodyText}`);
    }
    if (body && Array.isArray(body.errors) && body.errors.length > 0) {
        const errMsgs = body.errors.map((error) => error.message).join(' | ');
        console.error(`[Sync Engine] [API Response] [AniList] GraphQL errors returned in ${elapsed}ms:`, errMsgs);
        throw new Error(`AniList API Error: ${errMsgs}`);
    }
    console.log(`[Sync Engine] [API Response] [AniList] Update succeeded (HTTP ${res.status}) in ${elapsed}ms. Result:`, body);
    return body;
}

// ==========================================
// 1.7 UNIFIED SYNC ROUTER
// ==========================================
async function deleteFromServices(mal_id, anilist_id) {
    const prefs = await chrome.storage.local.get(['sync_mode']);
    const mode = prefs.sync_mode || 'mal';

    let errors = [];

    // 1. Delete from MAL
    if ((mode === 'mal' || mode === 'both') && mal_id) {
        try {
            const data = await chrome.storage.local.get('mal_access_token');
            if (data.mal_access_token) {
                await fetch(`https://api.myanimelist.net/v2/anime/${mal_id}/my_list_status`, {
                    method: 'DELETE',
                    headers: { 'Authorization': `Bearer ${data.mal_access_token}` }
                });
            }
        } catch (e) { errors.push("MAL Delete Failed"); }
    }

    // 2. Delete from AniList
    if ((mode === 'anilist' || mode === 'both') && anilist_id) {
        try {
            const data = await chrome.storage.local.get(['anilist_access_token', 'anilist_username']);
            if (data.anilist_access_token && data.anilist_username) {
                // AniList requires the ListEntry ID to delete, not the Media ID. We must query it first.
                const findQuery = `query { MediaList(mediaId: ${anilist_id}, userName: "${data.anilist_username}") { id } }`;
                const entryRes = await executeAniListQuery(findQuery, {});

                if (entryRes.data && entryRes.data.MediaList && entryRes.data.MediaList.id) {
                    const listEntryId = entryRes.data.MediaList.id;
                    const deleteQuery = `mutation { DeleteMediaListEntry(id: ${listEntryId}) { deleted } }`;

                    await fetch('https://graphql.anilist.co', {
                        method: 'POST',
                        headers: {
                            'Authorization': `Bearer ${data.anilist_access_token}`,
                            'Content-Type': 'application/json'
                        },
                        body: JSON.stringify({ query: deleteQuery })
                    });
                }
            }
        } catch (e) { errors.push("AniList Delete Failed"); }
    }

    if (errors.length > 0) throw new Error(errors.join(" | "));
}
async function pushSyncUpdate(anilist_id, mal_id, eps, status, score) {
    if (status === 'select') {
        console.log("[Sync Engine] Account update skipped for local-only Select status.", { anilist_id, mal_id, eps, status, score });
        return [{ service: 'local-only', skipped: true }];
    }

    if (DISABLE_ACCOUNT_UPDATES_FOR_TESTING) {
        console.log("[Sync Engine] Account update skipped for testing.", { anilist_id, mal_id, eps, status, score });
        return [{ service: 'dry-run', skipped: true }];
    }

    // Immediate global check to see if the browser state is flagged as offline
    if (!navigator.onLine) {
        broadcastToPopup("GLOBAL_TOAST", {
            type: 'error',
            message: 'Sync Interrupted: Internet connection lost!'
        });
        throw new Error("No internet connection available");
    }

    const prefs = await chrome.storage.local.get(['sync_mode', 'mal_access_token', 'anilist_access_token']);
    const mode = prefs.sync_mode || 'mal';

    let results = [];
    let errors = [];

    if (mode === 'mal' || mode === 'both') {
        if (mal_id) {
            if (!prefs.mal_access_token) {
                showAuthWarning('mal', 'missing');
                errors.push("MAL Failed: MyAnimeList is not connected");
            } else {
                try {
                    results.push(await updateMALList(mal_id, eps, status, score));
                } catch (e) {
                    errors.push("MAL Failed: " + e.message);
                    if (isSyncAuthError(e)) {
                        showAuthWarning(e.service, e.reason);
                    }
                    // Catch sudden network drops that bypass navigator check
                    else if (e.message.includes("fetch") || e.message.includes("network")) {
                        broadcastToPopup("GLOBAL_TOAST", { type: 'error', message: 'Connection to MyAnimeList failed.' });
                    }
                }
            }
        } else if (mode === 'mal') {
            throw new Error("No MAL ID found for this match.");
        }
    }

    if (mode === 'anilist' || mode === 'both') {
        if (anilist_id) {
            if (!prefs.anilist_access_token) {
                showAuthWarning('anilist', 'missing');
                errors.push("AniList Failed: AniList is not connected");
            } else {
                try {
                    results.push(await updateAniList(anilist_id, eps, status, score));
                } catch (e) {
                    errors.push("AniList Failed: " + e.message);
                    if (isSyncAuthError(e)) {
                        showAuthWarning(e.service, e.reason);
                    }
                    else if (e.message.includes("fetch") || e.message.includes("network")) {
                        broadcastToPopup("GLOBAL_TOAST", { type: 'error', message: 'Connection to AniList failed.' });
                    }
                }
            }
        } else if (mode === 'anilist') {
            throw new Error("No AniList ID found for this match.");
        }
    }

    if (errors.length > 0) throw new Error(errors.join(" | "));
    return results;
}

// ==========================================
// 2. CR TOKEN PIPELINE & FETCHERS (UPDATED GHOST TAB)
// ==========================================
async function getActiveCrunchyrollProfileId() {
    try {
        let token = await getValidCrToken();
        const url = `https://www.crunchyroll.com/accounts/v1/me/multiprofile`;

        let res = await fetch(url, { headers: { "authorization": `Bearer ${token}` } });

        // Handle expired token scenario
        if (res.status === 401 || res.status === 403) {
            await chrome.storage.local.remove("cr_token");
            token = await fetchTokenFromActiveOrGhost();
            res = await fetch(url, { headers: { "authorization": `Bearer ${token}` } });
        }

        if (!res.ok) {
            broadcastToPopup("GLOBAL_TOAST", {
                type: 'warning',
                message: 'Not logged into Crunchyroll. Please log in first!'
            });
            return null;
        }

        const json = await res.json();

        // Find the profile the user is currently using
        const activeProfile = json.profiles?.find(p => p.is_selected) || json.profiles?.find(p => p.is_primary);

        if (!activeProfile || !activeProfile.profile_id) {
            broadcastToPopup("GLOBAL_TOAST", {
                type: 'error',
                message: 'Could not detect an active Crunchyroll profile.'
            });
            return null;
        }

        // Extract strictly what is needed
        const profileId = activeProfile.profile_id;

        return profileId;
        // The raw 'json' and 'activeProfile' variables (which contain the username)
        // fall out of scope here and are immediately swept by the garbage collector.

    } catch (error) {
        console.error("Profile Fetch Error:", error);
        broadcastToPopup("GLOBAL_TOAST", {
            type: 'error',
            message: 'Network Error: Unable to fetch Crunchyroll profile data.'
        });
        return null;
    }
}
async function fetchTokenFromActiveOrGhost() {
    return new Promise((resolve, reject) => {
        let tokenFound = false;
        let ghostTabId = null;

        const cleanup = () => {
            chrome.webRequest.onBeforeSendHeaders.removeListener(listener);
            if (ghostTabId) {
                chrome.tabs.remove(ghostTabId).catch(() => {}); // Instant close
                ghostTabId = null;
            }
        };

        const listener = (details) => {
            for (let header of details.requestHeaders) {
                if (header.name.toLowerCase() === 'authorization' && header.value.startsWith('Bearer ')) {
                    const token = header.value.replace('Bearer ', '');
                    tokenFound = true;
                    chrome.storage.local.set({ cr_token: token, cr_token_refreshed_at: Date.now() });
                    cleanup(); // Close tab instantly upon getting token
                    resolve(token);
                    return;
                }
            }
        };

        chrome.webRequest.onBeforeSendHeaders.addListener(
            listener, { urls: ["https://*.crunchyroll.com/*"] }, ["requestHeaders"]
        );

        chrome.tabs.query({ url: "*://*.crunchyroll.com/*" }, (tabs) => {
            if (tabs && tabs.length > 0) {
                setTimeout(() => {
                    if (!tokenFound) spawnGhostTab();
                }, 1500);
            } else {
                spawnGhostTab();
            }
        });

        function spawnGhostTab() {
            chrome.tabs.create({ url: "https://www.crunchyroll.com/videos/anime", active: false }, (tab) => {
                ghostTabId = tab.id;
            });

            // Fallback timeout in case token is never found
            setTimeout(() => {
                if (!tokenFound) {
                    cleanup();
                    chrome.storage.local.get("cr_token", (data) => {
                        if (data.cr_token) resolve(data.cr_token);
                        else reject(new Error("Timeout waiting for CR token."));
                    });
                }
            }, 12000);
        }
    });
}

async function getValidCrToken(options = {}) {
    const forceFresh = Boolean(options.forceFresh);
    let data = await chrome.storage.local.get(["cr_token", "cr_token_refreshed_at"]);
    if (!forceFresh && data.cr_token) return data.cr_token;
    if (forceFresh && data.cr_token) {
        await chrome.storage.local.remove("cr_token");
    }
    return await fetchTokenFromActiveOrGhost();
}

async function sha256Hex(value) {
    const encoded = new TextEncoder().encode(String(value || ''));
    const digest = await crypto.subtle.digest('SHA-256', encoded);
    return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function fetchCurrentPublicIpHash() {
    try {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 2500);
        const response = await fetch('https://api64.ipify.org/?format=json', {
            method: 'GET',
            signal: controller.signal
        });
        clearTimeout(timeoutId);
        if (!response.ok) return null;
        const data = await response.json();
        if (!data?.ip) return null;
        return await sha256Hex(data.ip);
    } catch (error) {
        return null;
    }
}

async function shouldRefreshCrTokenForIpChange() {
    const data = await chrome.storage.local.get(['cr_last_public_ip_hash']);
    const currentIpHash = await fetchCurrentPublicIpHash();
    if (!currentIpHash) return false;
    const previousHash = data.cr_last_public_ip_hash || null;
    await chrome.storage.local.set({ cr_last_public_ip_hash: currentIpHash });
    return Boolean(previousHash && previousHash !== currentIpHash);
}

async function fetchCrunchyrollWatchlist(accountId) {
    try {
        let token = await getValidCrToken();

        const url = `https://www.crunchyroll.com/content/v2/discover/${accountId}/watchlist?order=desc&n=100&preferred_audio_language=en-US&locale=en-US`;
        let response = await fetch(url, { method: "GET", headers: { "authorization": `Bearer ${token}` } });

        if (response.status === 401 || response.status === 403) {
            console.log(`[Watchlist] API returned ${response.status}. Forcing fresh token fetch...`);
            await chrome.storage.local.remove("cr_token");
            token = await fetchTokenFromActiveOrGhost();
            response = await fetch(url, { method: "GET", headers: { "authorization": `Bearer ${token}` } });
        }

        // Intercept an explicit authentication lockout
        if (response.status === 401 || response.status === 403) {
            broadcastToPopup("GLOBAL_TOAST", {
                type: 'warning',
                message: 'Crunchyroll credentials expired. Please make sure you are logged into Crunchyroll!'
            });
        }

        if (!response.ok) throw new Error(`API rejected request with status ${response.status}`);
        const responseData = await response.json();
        return responseData.data || [];
    } catch (error) {
        console.error("Watchlist Fetch Error:", error);

        // This fires when the fetch breaks entirely due to no internet connection
        broadcastToPopup("GLOBAL_TOAST", {
            type: 'error',
            message: 'Network Error: Unable to reach Crunchyroll. Please check your internet connection!'
        });
        return [];
    }
}

async function fetchCrunchyrollWatchHistory(accountId) {
    try {
        let token = await getValidCrToken();

        const url = `https://www.crunchyroll.com/content/v2/${accountId}/watch-history?page_size=100&preferred_audio_language=en-US&locale=en-US`;
        let response = await fetch(url, { method: "GET", headers: { "authorization": `Bearer ${token}` } });

        if (response.status === 401 || response.status === 403) {
            console.log(`[Watch History] API returned ${response.status}. Forcing fresh token fetch...`);
            await chrome.storage.local.remove("cr_token");
            token = await fetchTokenFromActiveOrGhost();
            response = await fetch(url, { method: "GET", headers: { "authorization": `Bearer ${token}` } });
        }

        if (response.status === 401 || response.status === 403) {
            broadcastToPopup("GLOBAL_TOAST", {
                type: 'warning',
                message: 'Crunchyroll credentials expired. Please make sure you are logged into Crunchyroll!'
            });
        }

        if (!response.ok) throw new Error(`API rejected request with status ${response.status}`);
        const responseData = await response.json();
        return Array.isArray(responseData.data) ? responseData.data.slice(0, 100) : [];
    } catch (error) {
        console.error("Watch History Fetch Error:", error);
        broadcastToPopup("GLOBAL_TOAST", {
            type: 'error',
            message: 'Network Error: Unable to reach Crunchyroll watch history.'
        });
        return [];
    }
}

function parseCrunchyrollEpisodeNumber(meta) {
    const parseEpisodeField = (value) => {
        if (value === null || value === undefined || String(value).trim() === '') return null;
        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : null;
    };

    const sequence = parseEpisodeField(meta?.sequence_number);
    if (sequence !== null && sequence > 0) return sequence;

    return parseEpisodeField(meta?.episode_number)
        ?? parseEpisodeField(meta?.episode);
}

function isCrunchyrollSpecialEpisode(meta = {}, item = {}) {
    const episodeText = `${meta.episode || ''} ${meta.episode_number || ''}`.toLowerCase();
    const titleText = `${item.title || ''} ${item.panel?.title || ''}`.toLowerCase();
    return episodeText.includes('sp')
        || episodeText.includes('ova')
        || episodeText.includes('oad')
        || episodeText.includes('.')
        || titleText.includes('recap')
        || titleText.includes('ova')
        || titleText.includes('oad');
}

function rememberCrunchyrollLatest(index, key, episodeNumber, item) {
    if (!key || episodeNumber === null) return;
    const existing = index.get(key);
    if (!existing || episodeNumber > existing.episodeNumber) {
        index.set(key, {
            episodeNumber,
            lastPublic: item.last_public || item.episode_metadata?.premium_available_date || null
        });
    }
}

async function fetchCrunchyrollLatestEpisodeIndex() {
    const index = new Map();

    try {
        const startedAt = performance.now();
        const releaseWindowTrace = currentNewEpisodeAlertSource === 'crunchyroll'
            ? summarizeCrunchyrollReleaseWindowCandidates()
            : null;
        let token = await getValidCrToken();
        const url = 'https://www.crunchyroll.com/content/v2/discover/browse?type=episode&sort_by=newly_added&n=100&preferred_audio_language=en-US&locale=en-US';
        let response = await fetch(url, { method: "GET", headers: { "authorization": `Bearer ${token}` } });

        if (response.status === 401 || response.status === 403) {
            await chrome.storage.local.remove("cr_token");
            token = await fetchTokenFromActiveOrGhost();
            response = await fetch(url, { method: "GET", headers: { "authorization": `Bearer ${token}` } });
        }

        if (!response.ok) throw new Error(`Latest episodes rejected with status ${response.status}`);
        const responseData = await response.json();
        const items = Array.isArray(responseData.data) ? responseData.data : [];

        for (const item of items) {
            const meta = item.episode_metadata || {};
            const roles = Array.isArray(meta.roles) ? meta.roles : [];
            const isOriginalRelease = meta.audio_locale === 'ja-JP' || roles.includes('main');
            if (!isOriginalRelease) continue;
            if (isCrunchyrollSpecialEpisode(meta, item)) continue;

            const seriesId = meta.series_id;
            const episodeNumber = parseCrunchyrollEpisodeNumber(meta);
            const seasonNumber = getCrunchyrollSeasonNumber(meta);

            if (seriesId) {
                rememberCrunchyrollLatest(index, seriesId, episodeNumber, item);
                rememberCrunchyrollLatest(index, `${seriesId}_S${seasonNumber}`, episodeNumber, item);
            }
        }
        if (currentNewEpisodeAlertSource === 'crunchyroll') {
            verboseTraceLog('[CR Latest Trace]', {
                source: 'browse-newly-added',
                ms: Math.round(performance.now() - startedAt),
                items: items.length,
                indexedKeys: index.size,
                releaseWindow: releaseWindowTrace
            });
        }
    } catch (error) {
        console.warn("Crunchyroll latest episode check skipped:", error?.message || error);
        broadcastToPopup("GLOBAL_TOAST", {
            type: 'warning',
            message: 'Could not verify Crunchyroll new episodes. Falling back to saved data.'
        });
    }

    return index;
}

function normalizeCrunchyrollSimulcastTimestamp(value) {
    if (!value || typeof value !== 'string') return null;
    const millis = Date.parse(value);
    return Number.isFinite(millis) ? Math.floor(millis / 1000) : null;
}

function shouldPreferSimulcastLocale(localeCode = '') {
    const locale = String(localeCode || '').toUpperCase();
    return locale.endsWith('JAJP') || locale === 'JAJP';
}

function rememberCrunchyrollSimulcastLatest(index, key, candidate) {
    if (!key || !candidate || !Number.isFinite(candidate.episodeNumber)) return;
    const existing = index.get(key);
    if (!existing) {
        index.set(key, candidate);
        return;
    }

    const existingPref = existing.preferred ? 1 : 0;
    const candidatePref = candidate.preferred ? 1 : 0;
    if (candidatePref !== existingPref) {
        if (candidatePref > existingPref) index.set(key, candidate);
        return;
    }

    if (candidate.episodeNumber > existing.episodeNumber) {
        index.set(key, candidate);
        return;
    }

    if (candidate.episodeNumber === existing.episodeNumber && (candidate.lastPublic || 0) > (existing.lastPublic || 0)) {
        index.set(key, candidate);
    }
}

async function fetchCrunchyrollSimulcastEpisodeIndex() {
    const index = new Map();

    try {
        const startedAt = performance.now();
        const response = await fetch('https://www.crunchyroll.com/simulcastcalendar?filter=premium', {
            method: 'GET',
            credentials: 'include'
        });

        if (!response.ok) throw new Error(`Simulcast calendar rejected with status ${response.status}`);
        const html = await response.text();
        const releasePattern = /<article class="release js-release[\s\S]*?data-episode-num="(\d+)"[\s\S]*?data-group-id="([^"]+)"[\s\S]*?data-popover-url="([^"]+)"[\s\S]*?<time datetime="([^"]+)" class="available-time">[\s\S]*?<h1 class="season-name">[\s\S]*?<cite itemprop="name">([^<]+)<\/cite>/gi;

        let match;
        while ((match = releasePattern.exec(html)) !== null) {
            const episodeNumber = getFiniteEpisodeNumber(match[1]);
            const seriesId = match[2];
            const popoverUrl = match[3] || '';
            const lastPublic = normalizeCrunchyrollSimulcastTimestamp(match[4]);
            const seasonTitle = match[5] || '';
            const localeCode = (popoverUrl.match(/([A-Z]{4})$/i) || [null, ''])[1].toUpperCase();
            const candidate = {
                episodeNumber,
                lastPublic,
                seasonTitle,
                localeCode,
                preferred: shouldPreferSimulcastLocale(localeCode),
                source: 'simulcast'
            };

            rememberCrunchyrollSimulcastLatest(index, seriesId, candidate);
        }

        if (currentNewEpisodeAlertSource === 'crunchyroll') {
            verboseTraceLog('[CR Simulcast Trace]', {
                source: 'simulcastcalendar',
                ms: Math.round(performance.now() - startedAt),
                indexedKeys: index.size
            });
        }
    } catch (error) {
        console.warn("Crunchyroll simulcast fallback skipped:", error?.message || error);
    }

    return index;
}

function summarizeCrunchyrollReleaseWindowCandidates() {
    const now = Math.floor(Date.now() / 1000);
    const summary = {
        airingWithCrTime: 0,
        withinOneHourBefore: 0,
        pastFiveMinuteBuffer: 0,
        outsideWindow: 0,
        noCrTime: 0,
        samples: []
    };

    for (const entry of Object.values(syncMemory || {})) {
        if (!entry || !(entry.airing || entry.is_airing)) continue;
        const expectedAt = getExpectedReleaseTime(entry, 'crunchyroll');
        if (expectedAt === null) {
            summary.noCrTime++;
            continue;
        }

        summary.airingWithCrTime++;
        const secondsUntil = expectedAt - now;
        const isWithinOneHourBefore = secondsUntil >= 0 && secondsUntil <= JP_SCHEDULE_PRE_RELEASE_WINDOW_SECONDS;
        const isPastFiveMinuteBuffer = secondsUntil <= -300;

        if (isWithinOneHourBefore) summary.withinOneHourBefore++;
        else if (isPastFiveMinuteBuffer) summary.pastFiveMinuteBuffer++;
        else summary.outsideWindow++;

        if ((isWithinOneHourBefore || isPastFiveMinuteBuffer) && summary.samples.length < 8) {
            summary.samples.push({
                title: entry.title || entry.cr_season_title || entry.cr_series_title || 'Unknown',
                expectedAt,
                secondsUntil,
                eps: entry.eps,
                available_eps: entry.available_eps,
                has_new_ep: entry.has_new_ep,
                source: entry.new_ep_count_source || null
            });
        }
    }

    return summary;
}

function getCrunchyrollLatestEpisode(seriesId, animeData, options = {}) {
    const candidates = [
        seriesId,
        animeData?.cr_series_id && animeData?.cr_season_sequence ? `${animeData.cr_series_id}_S${animeData.cr_season_sequence}` : null,
        animeData?.cr_series_id
    ].filter(Boolean);

    const usePrimary = options.simulcastOnly !== true;
    const useFallback = options.allowSimulcastFallback !== false;

    if (usePrimary) {
        for (const key of candidates) {
            const latest = crLatestEpisodeIndex.get(key);
            if (latest) return latest;
        }
    }

    if (useFallback) {
        for (const key of candidates) {
            const latest = crSimulcastEpisodeIndex.get(key);
            if (latest) return latest;
        }
    }
    return null;
}

function getFiniteEpisodeNumber(value) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
}

function getLocalCrunchyrollEpisode(entry, absoluteEpisode = null) {
    const latest = getFiniteEpisodeNumber(absoluteEpisode ?? entry?.cr_latest_episode);
    if (latest === null) return null;

    const offset = Number(entry?.offset);
    if (Number.isFinite(offset)) {
        return Math.max(0, latest - offset);
    }

    const total = getFiniteEpisodeNumber(entry?.total_eps);
    const format = String(entry?.format || '').toUpperCase();
    if (total !== null && ["OVA", "OAD", "SPECIAL", "MOVIE"].includes(format)) {
        return Math.min(latest, total);
    }

    return latest;
}

function getLocalAvailableEpisode(entry) {
    const available = getFiniteEpisodeNumber(entry?.available_eps);
    if (available === null) return null;

    const total = getFiniteEpisodeNumber(entry?.total_eps);
    const offset = Number(entry?.offset);
    if (Number.isFinite(offset) && total !== null && total > 0 && available > total) {
        return Math.max(0, available - offset);
    }

    return available;
}

function getEpisodeDelta(latestEpisode, progressCandidates) {
    const latest = getFiniteEpisodeNumber(latestEpisode);
    if (latest === null) return null;

    const candidates = Array.isArray(progressCandidates) ? progressCandidates : [progressCandidates];
    const progressValues = candidates
        .map(getFiniteEpisodeNumber)
        .filter((progress) => progress !== null);

    if (progressValues.some((progress) => progress >= latest)) return 0;

    const deltas = progressValues
        .map((progress) => Math.floor(latest - progress))
        .filter((delta) => delta > 0);

    if (deltas.length === 0) return 0;
    return Math.min(...deltas);
}

function buildNewEpisodeProgressCandidates(animeData, trackingProgress, rawProgress, watchedProgress = null) {
    return {
        tracking: [
            trackingProgress,
            animeData?.eps
        ],
        crunchyroll: [
            watchedProgress,
            animeData?.cr_eps,
            animeData?.eps
        ]
    };
}

function getTaskLocalWatchedProgress(task, animeData) {
    if (!task || !animeData) return null;
    const total = getFiniteEpisodeNumber(animeData.total_eps);
    const relWatched = getFiniteEpisodeNumber(task.progress?.watchedRel);
    const absWatched = getFiniteEpisodeNumber(task.progress?.watchedAbs);
    const offset = Number(animeData.offset);
    const hasOffset = Number.isFinite(offset);

    // If we have an offset and the relative watched episode number matches the absolute one,
    // it is highly likely that Crunchyroll is returning the absolute number in both fields.
    // In this case, we should bypass the direct relWatched return and apply the offset.
    const isRelLikelyAbs = hasOffset && absWatched !== null && relWatched === absWatched;

    if (!isRelLikelyAbs && relWatched !== null && relWatched >= 0 && (total === null || total <= 0 || relWatched <= total)) {
        return relWatched;
    }

    if (absWatched !== null && hasOffset) {
        const localWatched = absWatched <= offset ? absWatched : Math.max(0, absWatched - offset);
        if (total === null || total <= 0 || localWatched <= total) return localWatched;
    }

    return null;
}

function hasForwardCachedTaskProgress(entry, task) {
    if (!entry || !task) return false;

    const taskWatched = getTaskLocalWatchedProgress(task, entry);
    const storedWatched = getFiniteEpisodeNumber(entry.eps);
    return taskWatched !== null && (storedWatched === null || taskWatched > storedWatched);
}

function setNewEpisodeState(animeData, latestEpisode, progressCandidates, source = null) {
    const candidates = progressCandidates && !Array.isArray(progressCandidates)
        ? (source === 'crunchyroll' ? progressCandidates.crunchyroll : progressCandidates.tracking)
        : progressCandidates;
    const delta = getEpisodeDelta(latestEpisode, candidates);
    animeData.has_new_ep = delta !== null && delta > 0;
    animeData.new_ep_count = animeData.has_new_ep ? delta : 0;
    if (source) animeData.new_ep_count_source = source;
    const modePrefix = source === 'crunchyroll' || source === 'crunchyroll-force'
        ? 'cr'
        : (source === 'japanese' || source === 'anime_schedule' || source === 'available' ? 'jp' : null);
    if (modePrefix) {
        animeData[`${modePrefix}_has_new_ep`] = animeData.has_new_ep;
        animeData[`${modePrefix}_new_ep_count`] = animeData.new_ep_count;
        animeData[`${modePrefix}_new_ep_count_source`] = source || null;
        const available = getFiniteEpisodeNumber(latestEpisode);
        if (available !== null) animeData[`${modePrefix}_available_eps`] = available;
    }
    return animeData.has_new_ep;
}

function clearNewEpisodeState(animeData, mode = null) {
    animeData.has_new_ep = false;
    animeData.new_ep_count = 0;
    const prefix = mode === 'crunchyroll' ? 'cr' : (mode === 'japanese' ? 'jp' : null);
    if (prefix) {
        animeData[`${prefix}_has_new_ep`] = false;
        animeData[`${prefix}_new_ep_count`] = 0;
        animeData[`${prefix}_new_ep_count_source`] = null;
    }
}

function clearFutureBroadcastState(animeData) {
    if (!animeData) return;
    animeData.next_airing_time = null;
    animeData.cr_next_expected_at = null;
    animeData.jp_next_expected_at = null;
    animeData.cr_release_interval_seconds = null;
    animeData.jp_release_interval_seconds = null;
}

function isActuallyFinishedStatus(statusSource) {
    const normalized = String(statusSource || '').toUpperCase();
    return normalized === 'FINISHED' || normalized === 'FINISHED AIRING';
}

function clearRecentlyFinishedAiringState(entry) {
    if (!entry) return;
    entry.recently_finished_airing = false;
    delete entry.recently_finished_airing_at;
}

function updateRecentlyFinishedAiringState(entry, completionAt = null, nowUnix = Math.floor(Date.now() / 1000)) {
    if (!entry || isSpecialLikeFormat(entry.format)) {
        clearRecentlyFinishedAiringState(entry);
        return false;
    }

    const previousCompletionAt = getUnixTimestamp(entry.recently_finished_airing_at);
    const completedAt = getUnixTimestamp(completionAt) || previousCompletionAt;
    if (!completedAt || completedAt > nowUnix || (nowUnix - completedAt) > RECENTLY_FINISHED_AIRING_SECONDS) {
        clearRecentlyFinishedAiringState(entry);
        return false;
    }

    entry.recently_finished_airing = true;
    entry.recently_finished_airing_at = completedAt;
    return true;
}

function shouldKeepRecentFinalEpisodeAlert(entry, total, watched, latestCr, available, nowUnix = Math.floor(Date.now() / 1000)) {
    if (total === null || total <= 1 || watched !== total - 1) return false;

    const latest = currentNewEpisodeAlertSource === 'crunchyroll' ? latestCr : (available ?? latestCr);
    if (latest !== total) return false;

    const releasedAt = currentNewEpisodeAlertSource === 'crunchyroll'
        ? getUnixTimestamp(entry.cr_latest_public_at)
        : (
            getUnixTimestamp(entry.anime_schedule_latest_aired_at)
            ?? getUnixTimestamp(entry.jp_latest_public_at)
            ?? getUnixTimestamp(entry.recently_finished_airing_at)
        );
    return releasedAt !== null
        && releasedAt <= nowUnix
        && (nowUnix - releasedAt) <= RECENTLY_FINISHED_AIRING_SECONDS;
}

function finalizeCompletedReleaseState(entry) {
    if (!entry) return false;

    const total = getFiniteEpisodeNumber(entry.total_eps);
    const available = getLocalAvailableEpisode(entry);
    const latestCr = getLocalCrunchyrollEpisode(entry);
    const watched = getFiniteEpisodeNumber(entry.eps);
    const statusSource = String(entry.status_source || entry.media_status || entry.status || '').toUpperCase();
    const nowUnix = Math.floor(Date.now() / 1000);
    const expectedCompletionAt = getExpectedReleaseTime(entry, currentNewEpisodeAlertSource)
        ?? getUnixTimestamp(entry.next_airing_time)
        ?? getUnixTimestamp(entry.jp_next_expected_at)
        ?? getUnixTimestamp(entry.cr_next_expected_at)
        ?? getUnixTimestamp(entry.recently_finished_airing_at);
    const wasTrackedAsAiring = Boolean(
        entry.recently_finished_airing_at
        || entry.airing
        || statusSource === "RELEASING"
        || entry.next_airing_time
        || entry.jp_next_expected_at
        || entry.cr_next_expected_at
    );
    const releasedByCrunchyroll = latestCr !== null && latestCr >= total;
    const releasedByAvailable = available !== null && available >= total;
    const allEpisodesKnownReleased = total !== null && total > 0 && (
        currentNewEpisodeAlertSource === 'crunchyroll'
            ? releasedByCrunchyroll
            : (releasedByAvailable || releasedByCrunchyroll)
    );

    if (entry.is_delayed && String(entry.anime_schedule_status || '').toLowerCase() === 'delayed') {
        clearRecentlyFinishedAiringState(entry);
        return false;
    }

    const isFinishedAiringSource = isActuallyFinishedStatus(statusSource)
        || (String(entry.anime_schedule_status || '').toLowerCase() === 'finished'
            && (!expectedCompletionAt || isPastReleaseBuffer(expectedCompletionAt, nowUnix)));

    const releaseFinished = currentNewEpisodeAlertSource === 'crunchyroll'
        ? allEpisodesKnownReleased
        : (isFinishedAiringSource || allEpisodesKnownReleased);
    if (releaseFinished) {
        if (wasTrackedAsAiring && expectedCompletionAt && isPastReleaseBuffer(expectedCompletionAt, nowUnix)) {
            updateRecentlyFinishedAiringState(entry, expectedCompletionAt, nowUnix);
        } else {
            updateRecentlyFinishedAiringState(entry, null, nowUnix);
        }
        entry.airing = false;
        entry.is_delayed = false;
        clearFutureBroadcastState(entry);
        if (shouldKeepRecentFinalEpisodeAlert(entry, total, watched, latestCr, available, nowUnix)) {
            setNewEpisodeState(
                entry,
                total,
                [watched],
                currentNewEpisodeAlertSource === 'crunchyroll' ? 'crunchyroll' : 'anime_schedule'
            );
        } else {
            clearNewEpisodeState(entry, currentNewEpisodeAlertSource);
        }
        return true;
    }

    clearRecentlyFinishedAiringState(entry);
    return false;
}

function normalizeCompletedUserStatus(entry) {
    if (!entry || entry.status === 'select') return false;
    const total = getFiniteEpisodeNumber(entry.total_eps);
    const watched = getFiniteEpisodeNumber(entry.eps);
    if (total === null || total <= 0 || watched === null || watched < total) return false;

    const changed = entry.status !== 'completed' || watched !== total;
    entry.eps = total;
    entry.status = 'completed';
    return changed;
}

function finalizeDueFinalEpisodeState(entry, nowUnix = Math.floor(Date.now() / 1000)) {
    if (!entry) return false;
    if (finalizeCompletedReleaseState(entry)) return true;
    if (isSpecialLikeFormat(entry.format)) return false;

    const total = getFiniteEpisodeNumber(entry.total_eps);
    if (total === null || total <= 1) return false;

    const available = getLocalAvailableEpisode(entry);
    const latestCr = getLocalCrunchyrollEpisode(entry);
    const oneBeforeFinal = available === total - 1 || latestCr === total - 1;
    if (!oneBeforeFinal) return false;

    const expectedAt = getExpectedReleaseTime(entry, currentNewEpisodeAlertSource)
        ?? getUnixTimestamp(entry.next_airing_time)
        ?? getUnixTimestamp(entry.jp_next_expected_at)
        ?? getUnixTimestamp(entry.cr_next_expected_at);
    if (!isPastReleaseBuffer(expectedAt, nowUnix)) return false;

    entry.has_new_ep = false;
    entry.new_ep_count = 0;
    entry.is_delayed = true;
    clearRecentlyFinishedAiringState(entry);
    return false;
}

function getAniListAvailableEpisodeCount(freshData, previousAvailable = null) {
    if (!freshData) return getFiniteEpisodeNumber(previousAvailable) ?? 0;

    const previous = getFiniteEpisodeNumber(previousAvailable) ?? 0;
    const total = getFiniteEpisodeNumber(freshData.episodes);
    if (freshData.status === "RELEASING") {
        if (freshData.nextAiringEpisode?.episode) {
            const nextEpisode = getFiniteEpisodeNumber(freshData.nextAiringEpisode.episode);
            if (nextEpisode !== null) return Math.max(previous, Math.max(0, nextEpisode - 1));
        }
        return previous;
    }
    if (isActuallyFinishedStatus(freshData.status) && total !== null) return Math.max(previous, total);
    return previous;
}

function getAniListNextAiringTime(freshData, previousNext = null) {
    if (freshData?.status === "RELEASING" && freshData.nextAiringEpisode?.airingAt) {
        return freshData.nextAiringEpisode.airingAt;
    }
    return getUnixTimestamp(previousNext);
}

function isValidAnimeScheduleDate(value) {
    const unix = getUnixTimestamp(value);
    return unix !== null && unix > 0 && !String(value || '').startsWith('0001-');
}

function getAnimeScheduleDateOnly(value) {
    if (!isValidAnimeScheduleDate(value)) return null;
    const match = String(value).match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!match) return null;
    return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) };
}

function combineAnimeScheduleDateWithJpnTime(dateValue, jpnTimeValue) {
    const date = getAnimeScheduleDateOnly(dateValue);
    const timeUnix = getUnixTimestamp(jpnTimeValue);
    if (!date) return null;
    if (timeUnix === null) return getUnixTimestamp(dateValue);

    const timeDate = new Date(timeUnix * 1000);
    return Math.floor(Date.UTC(
        date.year,
        date.month - 1,
        date.day,
        timeDate.getUTCHours(),
        timeDate.getUTCMinutes(),
        0
    ) / 1000);
}

const SCHEDULE_WEEKLY_LABEL_WINDOW_SECONDS = 7 * 24 * 60 * 60;

function shouldUseDatedScheduleLabel(unix, nowUnix = Math.floor(Date.now() / 1000)) {
    if (unix === null) return false;
    return unix - nowUnix > SCHEDULE_WEEKLY_LABEL_WINDOW_SECONDS;
}

function formatJstScheduleLabel(timestamp, includeDate = false) {
    const unix = getUnixTimestamp(timestamp);
    if (unix === null) return null;
    const date = new Date(unix * 1000);
    const timeZone = 'Asia/Calcutta';
    const time = date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone });
    const dayKey = date.toLocaleDateString('en-CA', { timeZone });
    const now = new Date();
    const todayKey = now.toLocaleDateString('en-CA', { timeZone });
    const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000);
    const tomorrowKey = tomorrow.toLocaleDateString('en-CA', { timeZone });

    if (!shouldUseDatedScheduleLabel(unix)) {
        if (dayKey === todayKey) return `Today ${time}`;
        if (dayKey === tomorrowKey) return `Tomorrow ${time}`;
        const weekday = date.toLocaleDateString('en-US', { weekday: 'short', timeZone });
        return `${weekday} ${time}`;
    }

    return date.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true, timeZone });
}

function normalizeAnimeSchedulePayload(payload) {
    if (!payload) return null;
    if (Array.isArray(payload)) return payload[0] || null;
    if (Array.isArray(payload.anime)) return payload.anime[0] || null;
    if (Array.isArray(payload.data)) return payload.data[0] || null;
    if (payload.data && typeof payload.data === 'object') return normalizeAnimeSchedulePayload(payload.data);
    return payload;
}

function getAnimeScheduleCacheKey(entry) {
    const anilistId = parseInt(entry?.anilist_id || entry?.id || entry?.idAniList, 10);
    const malId = parseInt(entry?.mal_id || entry?.idMal, 10);
    if (Number.isFinite(anilistId)) return `al:${anilistId}`;
    if (Number.isFinite(malId)) return `mal:${malId}`;
    return null;
}

function getIsoWeekParts(date = new Date()) {
    const target = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
    const day = target.getUTCDay() || 7;
    target.setUTCDate(target.getUTCDate() + 4 - day);
    const yearStart = new Date(Date.UTC(target.getUTCFullYear(), 0, 1));
    const week = Math.ceil((((target - yearStart) / 86400000) + 1) / 7);
    return { year: target.getUTCFullYear(), week };
}

function getCrunchyrollSeriesIdFromUrl(value) {
    const match = String(value || '').match(/crunchyroll\.com\/series\/([^/?#]+)/i);
    return match ? match[1] : null;
}

function getCrunchyrollSeriesIdsFromTimetableRow(row) {
    const streams = Array.isArray(row?.streams) ? row.streams : [];
    return streams
        .filter((stream) => String(stream?.platform || '').toLowerCase() === 'crunchyroll')
        .map((stream) => getCrunchyrollSeriesIdFromUrl(stream?.url))
        .filter(Boolean);
}

function getAnimeScheduleRoute(anime) {
    const route = String(anime?.route || '').trim().toLowerCase();
    return /^[a-z0-9-]{1,120}$/.test(route) ? route : null;
}

function getAnimeScheduleRowId(row, names = []) {
    for (const name of names) {
        const value = parseInt(row?.[name], 10);
        if (Number.isFinite(value)) return value;
    }
    return null;
}

function getAnimeScheduleRowTitles(row) {
    return [
        row?.title,
        row?.english,
        row?.romaji,
        row?.native,
        row?.route
    ].filter(Boolean);
}

function getAnimeScheduleDelayTextFromRow(row) {
    return [
        row?.delayedDesc,
        row?.delayDesc,
        row?.delayedDescription,
        row?.delayDescription,
        row?.delayedText,
        row?.delayText,
        row?.delayedTimetable,
        row?.status
    ].map((value) => String(value || '').trim()).find(Boolean) || null;
}

function getAnimeScheduleDelayKindFromRow(row) {
    const kind = String(row?.delayedTimetable || row?.delayKind || row?.status || '').trim();
    if (/\bbreak\b/i.test(kind)) return 'Break';
    if (/\bhiatus\b/i.test(kind)) return 'Hiatus';
    if (/\bpostponed\b/i.test(kind)) return 'Postponed';
    if (/\bpaused\b/i.test(kind)) return 'Paused';
    if (/\bsuspended\b/i.test(kind)) return 'Suspended';
    if (/\bdelayed|delay\b/i.test(kind)) return 'Delayed';
    return kind || null;
}

function animeScheduleTimetableRowMatchesEntry(row, entry, anime = null) {
    if (!row || !entry) return false;

    const targetRoute = String(anime?.route || entry?.anime_schedule_route || '').trim().toLowerCase();
    const rowRoute = String(row?.route || '').trim().toLowerCase();
    if (targetRoute && rowRoute && targetRoute === rowRoute) return true;

    const targetAniList = parseInt(entry?.anilist_id || entry?.id || entry?.idAniList, 10);
    const rowAniList = getAnimeScheduleRowId(row, ['anilistId', 'anilist_id', 'aniListId', 'aniListID']);
    if (Number.isFinite(targetAniList) && rowAniList !== null && targetAniList === rowAniList) return true;

    const targetMal = parseInt(entry?.mal_id || entry?.idMal, 10);
    const rowMal = getAnimeScheduleRowId(row, ['malId', 'mal_id', 'myAnimeListId', 'myanimelistId']);
    if (Number.isFinite(targetMal) && rowMal !== null && targetMal === rowMal) return true;

    const targetTitles = [
        entry?.title,
        entry?.cr_season_title,
        entry?.cr_series_title,
        anime?.title,
        anime?.english,
        anime?.romaji
    ].filter(Boolean).map((title) => normalizeTitleForComparison(title));

    const rowTitles = getAnimeScheduleRowTitles(row).map((title) => normalizeTitleForComparison(title));
    return targetTitles.some((target) => target && rowTitles.some((candidate) => candidate && target === candidate));
}

function animeScheduleTimetableRowMatchesEntryIdentity(row, entry, anime = null) {
    if (!row || !entry) return false;
    if (entry.cr_series_id && getCrunchyrollSeriesIdsFromTimetableRow(row).includes(entry.cr_series_id)) return true;
    const canonicalRoute = getAnimeScheduleRoute(anime) || String(entry.anime_schedule_route || '').trim().toLowerCase();
    if (canonicalRoute) {
        return String(row?.route || '').trim().toLowerCase() === canonicalRoute;
    }
    return animeScheduleTimetableRowMatchesEntry(row, entry, anime);
}

async function findAnimeScheduleTimetableRowsForEntry(entry, date = new Date()) {
    const rows = await fetchAnimeScheduleTimetableRows(date);
    if (!entry) return [];

    if (entry.cr_series_id) {
        const crRows = rows.filter((row) => getCrunchyrollSeriesIdsFromTimetableRow(row).includes(entry.cr_series_id));
        if (crRows.length > 0) return crRows;
    }

    const anime = await fetchAnimeScheduleAnime(entry);
    return rows.filter((row) => animeScheduleTimetableRowMatchesEntry(row, entry, anime));
}

function getAnimeScheduleUpcomingDelayFromRows(rows = [], nowUnix = Math.floor(Date.now() / 1000)) {
    const delayRows = rows
        .map((row) => ({
            row,
            delayedFrom: getUnixTimestamp(row?.delayedFrom),
            delayedUntil: getUnixTimestamp(row?.delayedUntil),
            episodeAt: getUnixTimestamp(row?.episodeDate)
        }))
        .filter((item) => {
            if (item.delayedUntil === null || item.delayedUntil <= nowUnix) return false;
            if (item.delayedFrom === null) return false;
            return item.delayedFrom <= nowUnix + (14 * 24 * 60 * 60);
        })
        .sort((a, b) => (a.delayedFrom - b.delayedFrom) || ((a.episodeAt || 0) - (b.episodeAt || 0)));

    return delayRows[0] || null;
}

function isSameLocalCalendarDay(value, nowUnix = Math.floor(Date.now() / 1000)) {
    const unix = getUnixTimestamp(value);
    if (unix === null) return false;
    return new Date(unix * 1000).toDateString() === new Date(nowUnix * 1000).toDateString();
}

function getTrustedFinaleTotal(rowTotal, entry = null) {
    const scheduleTotal = getFiniteEpisodeNumber(rowTotal);
    const entryTotal = getFiniteEpisodeNumber(entry?.total_eps);
    if (entryTotal !== null && entryTotal > 1 && (scheduleTotal === null || entryTotal > scheduleTotal)) return entryTotal;
    return scheduleTotal;
}

function getAnimeScheduleFinalePreviewFromRows(rows = [], entry = null, mode = currentNewEpisodeAlertSource, nowUnix = Math.floor(Date.now() / 1000)) {
    const usableRows = pickAnimeScheduleTimetableRows(rows, mode)
        .map((row) => ({
            row,
            episodeNumber: getFiniteEpisodeNumber(row?.episodeNumber),
            episodeAt: getUnixTimestamp(row?.episodeDate),
            total: getTrustedFinaleTotal(row?.episodes, entry),
            delayedUntil: getUnixTimestamp(row?.delayedUntil),
            status: String(row?.status || '').toLowerCase()
        }))
        .filter((item) => {
            if (item.episodeNumber === null || item.episodeAt === null) return false;
            if (!isSameLocalCalendarDay(item.episodeAt, nowUnix)) return false;
            if (item.delayedUntil !== null && item.delayedUntil > nowUnix) return false;
            if (/\b(delayed|delay|break|hiatus|postponed|paused|suspended)\b/i.test(item.status)) return false;
            return true;
        })
        .sort((a, b) => a.episodeAt - b.episodeAt || a.episodeNumber - b.episodeNumber);

    const finale = usableRows.find((item) => item.total !== null && item.total > 1 && item.episodeNumber === item.total);
    if (!finale) return null;

    const status = String(finale.row?.status || entry?.anime_schedule_status || 'Ongoing');
    return {
        source: 'anime_schedule_finale_preview',
        status,
        total: finale.total,
        nextAt: finale.episodeAt,
        nextEpisode: finale.episodeNumber,
        latestAiredEpisode: finale.episodeAt <= nowUnix ? finale.episodeNumber : null,
        latestAiredAt: finale.episodeAt <= nowUnix ? finale.episodeAt : null,
        label: formatJstScheduleLabel(finale.episodeAt, true) || formatBroadcastTime(finale.episodeAt),
        row: finale.row
    };
}

function applyAnimeScheduleFinalePreviewState(entry, state, nowUnix = Math.floor(Date.now() / 1000)) {
    if (!entry || !state) return false;
    const total = getTrustedFinaleTotal(state.total, entry);
    const nextEpisode = getFiniteEpisodeNumber(state.nextEpisode);
    const nextAt = getUnixTimestamp(state.nextAt);
    if (total === null || total <= 1 || nextEpisode !== total || nextAt === null) return false;

    entry.total_eps = total;
    entry.next_airing_time = nextAt;
    entry.anime_schedule_status = state.status || entry.anime_schedule_status || null;
    entry.anime_schedule_next_episode = nextEpisode;
    entry.anime_schedule_next_at = nextAt;
    entry.anime_schedule_latest_aired_episode = state.latestAiredEpisode ?? entry.anime_schedule_latest_aired_episode ?? null;
    entry.anime_schedule_latest_aired_at = state.latestAiredAt ?? entry.anime_schedule_latest_aired_at ?? null;
    entry.broadcast = state.label || entry.broadcast || null;
    entry.broadcast_source = 'anime_schedule';

    if (isPastReleaseBuffer(nextAt, nowUnix)) {
        entry.available_eps = total;
        entry.airing = false;
        entry.has_new_ep = false;
        entry.new_ep_count = 0;
        entry.is_delayed = false;
        entry.anime_schedule_latest_aired_episode = nextEpisode;
        entry.anime_schedule_latest_aired_at = nextAt;
        updateRecentlyFinishedAiringState(entry, nextAt, nowUnix);
        clearFutureBroadcastState(entry);
    }
    return true;
}

function hasStaleAnimeScheduleFinaleTodayState(entry, nowUnix = Math.floor(Date.now() / 1000)) {
    if (!entry) return false;
    const total = getFiniteEpisodeNumber(entry.total_eps);
    if (total === null || total <= 1) return false;

    const nextEpisode = getFiniteEpisodeNumber(entry.anime_schedule_next_episode);
    const latestEpisode = getFiniteEpisodeNumber(entry.anime_schedule_latest_aired_episode);
    const crLatest = getFiniteEpisodeNumber(entry.cr_latest_episode);
    const offset = getFiniteEpisodeNumber(entry.offset);
    const localCrLatest = crLatest !== null && offset !== null ? Math.max(0, crLatest - offset) : crLatest;
    if (offset !== null && localCrLatest !== null && localCrLatest < total) {
        return nextEpisode === total || latestEpisode === total || Boolean(entry.recently_finished_airing);
    }
    return Boolean(
        (nextEpisode === total && isSameLocalCalendarDay(entry.anime_schedule_next_at, nowUnix))
        || (latestEpisode === total && isSameLocalCalendarDay(entry.anime_schedule_latest_aired_at, nowUnix))
        || (entry.recently_finished_airing && isSameLocalCalendarDay(entry.recently_finished_airing_at, nowUnix))
    );
}

function clearAnimeScheduleFinaleTodayState(entry, nowUnix = Math.floor(Date.now() / 1000)) {
    if (!entry) return false;
    let changed = false;
    const total = getFiniteEpisodeNumber(entry.total_eps);
    const nextEpisode = getFiniteEpisodeNumber(entry.anime_schedule_next_episode);
    const latestEpisode = getFiniteEpisodeNumber(entry.anime_schedule_latest_aired_episode);
    const crLatest = getFiniteEpisodeNumber(entry.cr_latest_episode);
    const offset = getFiniteEpisodeNumber(entry.offset);
    const localCrLatest = crLatest !== null && offset !== null ? Math.max(0, crLatest - offset) : crLatest;
    const offsetShowsFinalNotReleased = offset !== null && localCrLatest !== null && total !== null && localCrLatest < total;

    if (total !== null && nextEpisode === total && (offsetShowsFinalNotReleased || isSameLocalCalendarDay(entry.anime_schedule_next_at, nowUnix))) {
        entry.anime_schedule_next_episode = null;
        entry.anime_schedule_next_at = null;
        entry.next_airing_time = null;
        changed = true;
    }
    if (total !== null && latestEpisode === total && (offsetShowsFinalNotReleased || isSameLocalCalendarDay(entry.anime_schedule_latest_aired_at, nowUnix))) {
        entry.anime_schedule_latest_aired_episode = null;
        entry.anime_schedule_latest_aired_at = null;
        changed = true;
    }
    if (entry.recently_finished_airing && (offsetShowsFinalNotReleased || isSameLocalCalendarDay(entry.recently_finished_airing_at, nowUnix))) {
        clearRecentlyFinishedAiringState(entry);
        changed = true;
    }
    if (changed && String(entry.status || '').toLowerCase() !== 'completed') {
        entry.airing = true;
        entry.has_new_ep = false;
        entry.new_ep_count = 0;
    }
    return changed;
}

async function fetchAnimeScheduleDelayPrecheckRows() {
    const now = new Date();
    const nextWeek = new Date(now.getTime() + (7 * 24 * 60 * 60 * 1000));
    const rowMap = new Map();

    for (const date of [now, nextWeek]) {
        try {
            const rows = await fetchAnimeScheduleTimetableRows(date);
            for (const row of rows) {
                const key = `${row?.route || row?.title || ''}:${row?.airType || ''}:${row?.episodeNumber || ''}:${row?.episodeDate || ''}`;
                if (key.trim()) rowMap.set(key, row);
            }
        } catch (error) {
            console.warn("AnimeSchedule timetable precheck skipped:", error?.message || error);
        }
    }

    return Array.from(rowMap.values());
}

async function precheckAnimeScheduleDelaysForSync(memory, queuedTasks = [], activeSeriesIds = new Set()) {
    if (!memory || typeof memory !== 'object') return { checked: 0, updated: 0 };

    const rows = await fetchAnimeScheduleDelayPrecheckRows();
    if (rows.length === 0) return { checked: 0, updated: 0 };

    const taskSeriesIds = new Set((queuedTasks || []).map((task) => task.series_id).filter(Boolean));
    const nowUnix = Math.floor(Date.now() / 1000);
    let checked = 0;
    let updated = 0;

    const promises = Object.entries(memory).map(async ([seriesId, entry]) => {
        if (!entry || isHiddenEntry(entry) || entry.status === 'completed') return null;
        if (!entry.airing && entry.status !== 'RELEASING' && !entry.is_delayed) return null;
        if (activeSeriesIds.size > 0 && entry.cr_series_id && !activeSeriesIds.has(entry.cr_series_id) && !taskSeriesIds.has(seriesId) && !entry.is_delayed) return null;

        emitAiringPillTrace('timetable-check-start', seriesId, entry, {
            timetableRowsAvailable: rows.length,
            identityCandidates: {
                crSeriesId: entry.cr_series_id || null,
                anilistId: entry.anilist_id || null,
                malId: entry.mal_id || null,
                route: entry.anime_schedule_route || null,
                titles: [entry.title, entry.cr_season_title, entry.cr_series_title].filter(Boolean)
            }
        });
        let identityAnime = null;
        try {
            identityAnime = await fetchAnimeScheduleAnime(entry);
            const resolvedRoute = getAnimeScheduleRoute(identityAnime);
            if (resolvedRoute) entry.anime_schedule_route = resolvedRoute;
        } catch (error) {
            emitAiringPillTrace('identity-resolution-failed', seriesId, entry, {
                error: error?.message || String(error)
            });
        }
        const matchedRows = rows.filter((row) => animeScheduleTimetableRowMatchesEntryIdentity(row, entry, identityAnime));
        emitAiringPillTrace('timetable-match', seriesId, entry, {
            identityResolution: {
                canonicalRoute: getAnimeScheduleRoute(identityAnime) || entry.anime_schedule_route || null,
                usedExactCrSeriesId: Boolean(entry.cr_series_id),
                fallbackToStoredTitles: !getAnimeScheduleRoute(identityAnime) && !entry.anime_schedule_route
            },
            matchedRowCount: matchedRows.length,
            matchedRows: matchedRows.map((row) => ({
                title: row?.english || row?.title || null,
                route: row?.route || null,
                airType: row?.airType || null,
                episodeNumber: getFiniteEpisodeNumber(row?.episodeNumber),
                totalEpisodes: getFiniteEpisodeNumber(row?.episodes),
                episodeAt: getUnixTimestamp(row?.episodeDate),
                airingStatus: row?.airingStatus || null,
                status: row?.status || null,
                delayedFrom: getUnixTimestamp(row?.delayedFrom),
                delayedUntil: getUnixTimestamp(row?.delayedUntil)
            }))
        });
        if (matchedRows.length === 0) {
            emitAiringPillTrace('decision', seriesId, entry, {
                finaleToday: false,
                delayDetected: false,
                reason: 'no_anime_schedule_timetable_match'
            });
            if (identityAnime && String(identityAnime.status || '').toLowerCase() === 'finished') {
                entry.anime_schedule_status = 'Finished';
                finalizeCompletedReleaseState(entry);
                return { isChecked: true, isUpdated: true };
            }
            return null;
        }

        const upcomingDelay = getAnimeScheduleUpcomingDelayFromRows(matchedRows, nowUnix);
        const hadStoredDelay = hasStoredAnimeScheduleDelay(entry);

        const totalEps = getFiniteEpisodeNumber(entry.total_eps);
        const hasStoredFinaleState = hasStaleAnimeScheduleFinaleTodayState(entry, nowUnix);
        const isEligibleForFinaleToday = totalEps === null || hasStoredFinaleState || matchedRows.some((row) => {
            const epNum = getFiniteEpisodeNumber(row?.episodeNumber);
            return epNum === null || epNum === totalEps;
        });

        let finalePreview = null;
        if (isEligibleForFinaleToday) {
            finalePreview = getAnimeScheduleFinalePreviewFromRows(matchedRows, entry, currentNewEpisodeAlertSource, nowUnix);
        }
        const staleFinaleToday = !finalePreview && hasStaleAnimeScheduleFinaleTodayState(entry, nowUnix);
        emitAiringPillTrace('schedule-evaluation', seriesId, entry, {
            now: nowUnix,
            delayDetected: Boolean(upcomingDelay),
            delayUntil: upcomingDelay?.delayedUntil || null,
            hadStoredDelay,
            finaleToday: Boolean(finalePreview),
            finaleCandidate: finalePreview ? {
                episodeNumber: getFiniteEpisodeNumber(finalePreview.nextEpisode),
                total: getFiniteEpisodeNumber(finalePreview.total),
                episodeAt: getUnixTimestamp(finalePreview.nextAt),
                airType: finalePreview.row?.airType || null,
                source: finalePreview.source || null
            } : null,
            staleFinaleStateDetected: staleFinaleToday
        });
        const needsFinaleFallback = isEligibleForFinaleToday && matchedRows.some((row) => (
            isSameLocalCalendarDay(row?.episodeDate, nowUnix)
            && (
                getFiniteEpisodeNumber(row?.episodeNumber) === null
                || getFiniteEpisodeNumber(row?.episodes) === null
            )
        ));
        if (!finalePreview && needsFinaleFallback) {
            try {
                const releasePageState = await fetchAnimeScheduleReleaseTimeState(entry, currentNewEpisodeAlertSource);
                const total = getFiniteEpisodeNumber(releasePageState?.total);
                const nextEpisode = getFiniteEpisodeNumber(releasePageState?.nextEpisode);
                if (
                    total !== null
                    && total > 1
                    && nextEpisode === total
                    && isSameLocalCalendarDay(releasePageState?.nextAt, nowUnix)
                ) {
                    finalePreview = releasePageState;
                }
            } catch (error) {
                console.warn("AnimeSchedule finale release-page fallback skipped:", entry.title || seriesId, error?.message || error);
            }
        }
        if (!upcomingDelay && !hadStoredDelay && !finalePreview && !staleFinaleToday) return null;
        const storedDelayedUntil = getUnixTimestamp(entry.anime_schedule_delayed_until);
        if (
            upcomingDelay
            && hadStoredDelay
            && storedDelayedUntil !== null
            && upcomingDelay.delayedUntil === storedDelayedUntil
            && entry.anime_schedule_delay_text
            && entry.anime_schedule_delay_kind
            && !finalePreview
        ) {
            return null;
        }

        let isChecked = true;
        let isUpdated = false;
        try {
            if (finalePreview && applyAnimeScheduleFinalePreviewState(entry, finalePreview)) {
                isUpdated = true;
            } else if (staleFinaleToday && clearAnimeScheduleFinaleTodayState(entry, nowUnix)) {
                isUpdated = true;
            }
            const anime = await fetchAnimeScheduleAnime(entry);
            const state = getAnimeScheduleAiringState(anime, entry);
            if (state?.isDelayed) {
                applyAnimeScheduleState(entry, state, [entry.eps]);
                isUpdated = true;
            } else if (hadStoredDelay && !upcomingDelay) {
                clearAnimeScheduleDelayState(entry);
                entry.anime_schedule_status = state?.status || entry.anime_schedule_status || null;
                if (state?.label) {
                    entry.broadcast = state.label;
                    entry.broadcast_source = 'anime_schedule';
                }
                isUpdated = true;
            }
            emitAiringPillTrace('precheck-result', seriesId, entry, {
                finaleApplied: Boolean(finalePreview),
                staleFinaleCleared: Boolean(staleFinaleToday && !finalePreview),
                delayDetected: Boolean(entry.is_delayed),
                broadcast: entry.broadcast || null,
                broadcastSource: entry.broadcast_source || null
            });
        } catch (error) {
            console.warn("AnimeSchedule timetable precheck item skipped:", entry.title || seriesId, error?.message || error);
            isChecked = false;
        }

        return { isChecked, isUpdated };
    });

    const results = await Promise.all(promises);
    for (const res of results) {
        if (res) {
            if (res.isChecked) checked++;
            if (res.isUpdated) updated++;
        }
    }

    if (updated > 0) {
        await new Promise((resolve) => chrome.storage.local.set({ syncMemory: memory }, resolve));
    }
    if (checked > 0) {
        verboseTraceLog('[AnimeSchedule Timetable Precheck]', { checked, updated, rows: rows.length });
    }
    return { checked, updated };
}

function getAnimeScheduleReleaseTimeStateFromRows(entry, releaseTimes = [], anime = null, mode = currentNewEpisodeAlertSource, nowUnix = Math.floor(Date.now() / 1000)) {
    const preferredAirType = mode === 'crunchyroll' ? 'sub' : 'raw';
    const preferred = releaseTimes.find((row) => String(row?.airType || '').toLowerCase() === preferredAirType);
    if (!preferred) return null;

    const nextAt = getUnixTimestamp(preferred.episodeDate);
    const nextEpisode = getFiniteEpisodeNumber(preferred.episodeNumber);
    if (nextAt === null) return null;

    const total = getFiniteEpisodeNumber(anime?.episodes) ?? getFiniteEpisodeNumber(entry?.total_eps);
    const source = mode === 'crunchyroll' ? 'crunchyroll' : 'anime_schedule';
    const status = String(anime?.status || entry?.anime_schedule_status || 'Ongoing');
    const available = nextEpisode !== null
        ? Math.max(0, nextEpisode - 1)
        : (getFiniteEpisodeNumber(entry?.available_eps) ?? 0);

    return {
        source: 'anime_schedule_release_page',
        status,
        airing: status.toLowerCase() !== 'finished',
        isDelayed: false,
        total,
        available,
        nextAt,
        nextEpisode,
        latestAiredEpisode: null,
        latestAiredAt: null,
        label: formatJstScheduleLabel(nextAt, true) || preferred.label || formatBroadcastTime(nextAt),
        delayText: null,
        delayKind: null,
        delayedUntil: null,
        modeSource: source,
        row: preferred
    };
}

async function fetchAnimeScheduleReleaseTimeState(entry, mode = currentNewEpisodeAlertSource) {
    const anime = await fetchAnimeScheduleAnime(entry);
    const route = getAnimeScheduleRoute(anime);
    if (!route) return null;

    const animeState = getAnimeScheduleAiringState(anime, entry);
    if (animeState?.isDelayed) {
        verboseTraceLog(currentNewEpisodeAlertSource === 'crunchyroll' ? '[CR Schedule Trace]' : '[JP Schedule Trace]', {
            title: entry?.title || anime?.title || route,
            source: 'anime-delay',
            route,
            delayKind: animeState.delayKind,
            delayedUntil: animeState.delayedUntil,
            delayText: animeState.delayText
        });
        return animeState;
    }

    const cacheKey = `${route}:${ANIME_SCHEDULE_TIMEZONE}`;
    const cached = animeScheduleReleaseTimeCache.get(cacheKey);
    let releaseTimes = null;
    if (cached && Date.now() - cached.fetchedAt < ANIME_SCHEDULE_TIMETABLE_CACHE_MS) {
        releaseTimes = cached.releaseTimes;
    } else {
        const result = await callCloudFunction("anime-schedule", {
            action: "release_time",
            route,
            tz: ANIME_SCHEDULE_TIMEZONE
        });
        releaseTimes = Array.isArray(result.releaseTimes) ? result.releaseTimes : [];
        animeScheduleReleaseTimeCache.set(cacheKey, { fetchedAt: Date.now(), releaseTimes });
    }

    const state = getAnimeScheduleReleaseTimeStateFromRows(entry, releaseTimes, anime, mode);
    if (state) {
        verboseTraceLog(currentNewEpisodeAlertSource === 'crunchyroll' ? '[CR Schedule Trace]' : '[JP Schedule Trace]', {
            title: entry?.title || anime?.title || route,
            source: 'release-page',
            route,
            airType: state.row?.airType || null,
            nextEpisode: state.nextEpisode,
            nextAt: state.nextAt,
            label: state.label
        });
    }
    return state;
}

async function fetchAnimeScheduleTimetableRows(date = new Date()) {
    const { year, week } = getIsoWeekParts(date);
    const cacheKey = `${year}-W${week}:${ANIME_SCHEDULE_TIMEZONE}:all`;
    const cached = animeScheduleTimetableCache.get(cacheKey);
    if (cached && Date.now() - cached.fetchedAt < ANIME_SCHEDULE_TIMETABLE_CACHE_MS) {
        return cached.rows;
    }

    const result = await callCloudFunction("anime-schedule", {
        action: "timetable",
        year,
        week,
        airType: "all",
        tz: ANIME_SCHEDULE_TIMEZONE
    });
    const rows = Array.isArray(result.rows) ? result.rows : [];
    animeScheduleTimetableCache.set(cacheKey, { fetchedAt: Date.now(), rows });
    return rows;
}

async function fetchAnimeScheduleTimetableIndex(date = new Date()) {
    const rows = await fetchAnimeScheduleTimetableRows(date);
    const index = new Map();

    for (const row of rows) {
        const seriesIds = getCrunchyrollSeriesIdsFromTimetableRow(row);
        if (seriesIds.length === 0) continue;
        for (const crSeriesId of seriesIds) {
            if (!index.has(crSeriesId)) index.set(crSeriesId, []);
            index.get(crSeriesId).push(row);
        }
    }

    return index;
}

function pickAnimeScheduleTimetableRows(rows = [], mode = currentNewEpisodeAlertSource) {
    const preferredAirType = mode === 'crunchyroll' ? 'sub' : 'raw';
    return rows.filter((row) => String(row?.airType || '').toLowerCase() === preferredAirType);
}

function getAnimeScheduleTimetableStateFromRows(entry, rows = [], mode = currentNewEpisodeAlertSource, nowUnix = Math.floor(Date.now() / 1000)) {
    if (!entry || rows.length === 0) return null;

    const usableRows = pickAnimeScheduleTimetableRows(rows, mode)
        .map((row) => ({
            row,
            episodeNumber: getFiniteEpisodeNumber(row?.episodeNumber),
            episodeAt: getUnixTimestamp(row?.episodeDate),
            total: getFiniteEpisodeNumber(row?.episodes)
        }))
        .filter((item) => item.episodeNumber !== null && item.episodeAt !== null)
        .sort((a, b) => a.episodeAt - b.episodeAt || a.episodeNumber - b.episodeNumber);

    if (usableRows.length === 0) return null;

    const airedRows = usableRows.filter((item) => item.episodeAt <= nowUnix && String(item.row?.airingStatus || '').toLowerCase() !== 'unaired');
    const latestAired = airedRows.length > 0 ? airedRows[airedRows.length - 1] : null;
    const nextRow = usableRows.find((item) => item.episodeAt > nowUnix) || null;
    const referenceRow = latestAired || nextRow || usableRows[usableRows.length - 1];
    const status = String(referenceRow.row?.status || entry.anime_schedule_status || 'Ongoing');
    const total = referenceRow.total;
    const delayedUntil = getUnixTimestamp(referenceRow.row?.delayedUntil);
    const delayedFrom = getUnixTimestamp(referenceRow.row?.delayedFrom);
    const hasDelayWindow = delayedUntil !== null && delayedUntil > nowUnix && (delayedFrom === null || delayedFrom <= nowUnix);
    const isDelayed = /delayed|delay|break|hiatus|postponed|paused|suspended/i.test(status) || hasDelayWindow;
    const delayKind = isDelayed ? (getAnimeScheduleDelayKindFromRow(referenceRow.row) || 'Delayed') : null;
    const delayText = isDelayed ? getAnimeScheduleDelayTextFromRow(referenceRow.row) : null;
    const available = latestAired ? latestAired.episodeNumber : (getFiniteEpisodeNumber(entry?.available_eps) ?? 0);
    const source = mode === 'crunchyroll' ? 'crunchyroll' : 'anime_schedule';
    const labelAt = nextRow?.episodeAt || latestAired?.episodeAt || null;
    const delayPrefix = delayKind && delayKind.toLowerCase() !== 'delayed' ? `${delayKind} until` : 'Delayed to';

    return {
        source: 'anime_schedule_timetable',
        status,
        airing: status.toLowerCase() !== 'finished',
        isDelayed,
        total,
        available,
        nextAt: nextRow?.episodeAt || null,
        nextEpisode: nextRow?.episodeNumber || null,
        latestAiredEpisode: latestAired?.episodeNumber || null,
        latestAiredAt: latestAired?.episodeAt || null,
        label: isDelayed && delayedUntil ? `${delayPrefix} ${formatJstScheduleLabel(delayedUntil, true) || 'Delayed'}`
            : (labelAt ? formatBroadcastTime(labelAt) : (delayKind || status || 'Airing')),
        delayText,
        delayKind,
        delayedUntil: isDelayed ? delayedUntil : null,
        modeSource: source,
        row: referenceRow.row
    };
}

async function fetchAnimeScheduleTimetableState(entry, mode = currentNewEpisodeAlertSource) {
    try {
        const rows = await findAnimeScheduleTimetableRowsForEntry(entry);
        const currentWeekState = getAnimeScheduleTimetableStateFromRows(entry, rows, mode);
        if (currentWeekState?.nextAt || getFiniteEpisodeNumber(currentWeekState?.latestAiredEpisode) !== null) return currentWeekState;

        const aniLocator = await fetchAniListAiringAvailability(entry);
        const aniNextAt = getUnixTimestamp(aniLocator?.nextAt);
        if (aniNextAt !== null) {
            const locatorDate = new Date(aniNextAt * 1000);
            const locatorRows = await findAnimeScheduleTimetableRowsForEntry(entry, locatorDate);
            const locatorState = getAnimeScheduleTimetableStateFromRows(entry, locatorRows, mode);
            if (locatorState) return locatorState;
        }

        return currentWeekState;
    } catch (error) {
        console.warn("AnimeSchedule timetable fallback skipped:", error?.message || error);
        return null;
    }
}

async function fetchAnimeScheduleAnime(entry) {
    const cacheKey = getAnimeScheduleCacheKey(entry);
    if (!cacheKey) return null;
    const cached = animeScheduleCache.get(cacheKey);
    const label = entry?.title || entry?.cr_season_title || entry?.cr_series_title || cacheKey;
    if (cached && Date.now() - cached.fetchedAt < ANIME_SCHEDULE_CACHE_MS) {
        if (currentNewEpisodeAlertSource === 'japanese') {
            verboseTraceLog('[JP Schedule Trace]', {
                title: label,
                cacheKey,
                source: 'cache',
                ms: 0,
                status: cached.anime?.status || null,
                episodes: cached.anime?.episodes ?? null,
                delayedTimetable: cached.anime?.delayedTimetable || null,
                delayedUntil: cached.anime?.delayedUntil || null
            });
        }
        return cached.anime;
    }

    const anilistId = parseInt(entry?.anilist_id || entry?.id || entry?.idAniList, 10);
    const malId = parseInt(entry?.mal_id || entry?.idMal, 10);
    const queries = [];
    if (Number.isFinite(anilistId)) queries.push(`anilist-ids=${encodeURIComponent(anilistId)}`);
    if (Number.isFinite(malId)) queries.push(`mal-ids=${encodeURIComponent(malId)}`);

    for (const query of queries) {
        try {
            const startedAt = performance.now();
            const response = await fetchWithTimeout(`${ANIME_SCHEDULE_API_BASE}/anime?${query}`, {}, 4500);
            const elapsed = Math.round(performance.now() - startedAt);
            if (!response.ok) {
                if (currentNewEpisodeAlertSource === 'japanese') {
                    verboseTraceLog('[JP Schedule Trace]', { title: label, cacheKey, source: 'network', query, ms: elapsed, ok: false, statusCode: response.status });
                }
                continue;
            }
            const payload = await response.json();
            const anime = normalizeAnimeSchedulePayload(payload);
            if (anime) {
                animeScheduleCache.set(cacheKey, { fetchedAt: Date.now(), anime });
                if (currentNewEpisodeAlertSource === 'japanese') {
                    verboseTraceLog('[JP Schedule Trace]', {
                        title: label,
                        cacheKey,
                        source: 'network',
                        query,
                        ms: elapsed,
                        ok: true,
                        status: anime.status || null,
                        episodes: anime.episodes ?? null,
                        delayedTimetable: anime.delayedTimetable || null,
                        delayedUntil: anime.delayedUntil || null
                    });
                }
                return anime;
            }
            if (currentNewEpisodeAlertSource === 'japanese') {
                verboseTraceLog('[JP Schedule Trace]', { title: label, cacheKey, source: 'network', query, ms: elapsed, ok: true, empty: true });
            }
        } catch (error) {
            if (currentNewEpisodeAlertSource === 'japanese') {
                verboseTraceLog('[JP Schedule Trace]', { title: label, cacheKey, source: 'network', query, error: error?.message || String(error) });
            }
        }
    }
    if (currentNewEpisodeAlertSource === 'japanese') {
        verboseTraceLog('[JP Schedule Trace]', { title: label, cacheKey, source: 'miss', queries: queries.length });
    }
    return null;
}

function getAnimeScheduleAiringState(anime, previousEntry = null, nowUnix = Math.floor(Date.now() / 1000)) {
    if (!anime) return null;

    const total = getFiniteEpisodeNumber(anime.episodes);
    const status = String(anime.status || '').toLowerCase();
    const jpnTime = anime.jpnTime;
    const premierAt = combineAnimeScheduleDateWithJpnTime(anime.premier, jpnTime);
    const normalLabel = formatJstScheduleLabel(premierAt, false);
    const delayedUntilAt = combineAnimeScheduleDateWithJpnTime(anime.delayedUntil, jpnTime);
    const delayedFromAt = combineAnimeScheduleDateWithJpnTime(anime.delayedFrom, jpnTime);
    const delayKind = String(anime.delayedTimetable || '').trim();
    const delayDesc = String(anime.delayedDesc || '').trim();
    const delayText = (delayDesc || delayKind).trim();
    const override = anime.episodeOverride || {};
    const overrideAt = combineAnimeScheduleDateWithJpnTime(override.overrideDate, jpnTime);
    const overrideEpisode = getFiniteEpisodeNumber(override.overrideEpisode);
    const overrideAired = getFiniteEpisodeNumber(override.episodesAired);
    const hasDelayedUntil = delayedUntilAt !== null;
    const delaySignal = `${delayKind} ${delayDesc}`.trim();
    const hasExplicitDelaySignal = /\b(delayed|delay|break|hiatus|postponed|paused|suspended)\b/i.test(delaySignal);
    const delayDateHasArrived = delayedUntilAt !== null && isSameLocalCalendarDay(delayedUntilAt, nowUnix);
    const delayIsActive = delayedUntilAt === null || (!delayDateHasArrived && delayedUntilAt > nowUnix);
    const isDelayed = delayIsActive && (status === 'delayed'
        || hasExplicitDelaySignal
        || (hasDelayedUntil && Boolean(delayKind || delayDesc)));

    if (status === 'finished') {
        return {
            source: 'anime_schedule',
            status: 'Finished',
            airing: false,
            isDelayed: false,
            total,
            available: total,
            nextAt: null,
            label: 'Finished',
            delayText: null,
            delayKind: null,
            delayedUntil: null
        };
    }

    if (isDelayed) {
        let available = getFiniteEpisodeNumber(previousEntry?.available_eps) ?? 0;
        if (delayedFromAt !== null && premierAt !== null) {
            const delayedEpisode = Math.max(1, Math.floor((delayedFromAt - premierAt) / DEFAULT_RELEASE_INTERVAL_SECONDS) + 1);
            available = Math.max(available, delayedEpisode - 1);
        } else if (total !== null) {
            available = Math.max(available, total - 1);
        }

        const visibleDelayKind = delayKind || 'Delayed';
        const delayPrefix = visibleDelayKind.toLowerCase() === 'delayed' ? 'Delayed to' : `${visibleDelayKind} until`;

        return {
            source: 'anime_schedule',
            status: 'Delayed',
            airing: true,
            isDelayed: true,
            total,
            available: total !== null ? Math.min(available, Math.max(0, total - 1)) : available,
            nextAt: delayedUntilAt,
            label: delayedUntilAt ? `${delayPrefix} ${formatJstScheduleLabel(delayedUntilAt, true)}` : visibleDelayKind,
            delayText: delayText || null,
            delayKind: visibleDelayKind,
            delayedUntil: delayedUntilAt,
            normalLabel
        };
    }

    if (overrideAt !== null && overrideEpisode !== null) {
        const aired = overrideAired !== null ? overrideAired : (nowUnix >= overrideAt ? overrideEpisode : overrideEpisode - 1);
        return {
            source: 'anime_schedule',
            status: anime.status || 'Ongoing',
            airing: status !== 'finished',
            isDelayed: false,
            total,
            available: total !== null ? Math.min(Math.max(0, aired), total) : Math.max(0, aired),
            nextAt: nowUnix < overrideAt ? overrideAt : null,
            label: nowUnix < overrideAt ? formatJstScheduleLabel(overrideAt, true) : normalLabel,
            delayText: null,
            delayKind: null,
            delayedUntil: null,
            normalLabel
        };
    }

    let available = getFiniteEpisodeNumber(previousEntry?.available_eps) ?? 0;
    let nextAt = null;
    if (premierAt !== null) {
        const elapsed = nowUnix >= premierAt ? Math.floor((nowUnix - premierAt) / DEFAULT_RELEASE_INTERVAL_SECONDS) + 1 : 0;
        available = Math.max(available, elapsed);
        if (total !== null && available >= total && status !== 'finished') {
            const finalAt = premierAt + ((total - 1) * DEFAULT_RELEASE_INTERVAL_SECONDS);
            return {
                source: 'anime_schedule',
                status: anime.status || 'Ongoing',
                airing: true,
                isDelayed: false,
                total,
                available: Math.max(0, total - 1),
                nextAt: finalAt,
                label: formatJstScheduleLabel(finalAt, true) || normalLabel,
                delayText: null,
                delayKind: null,
                delayedUntil: null,
                normalLabel
            };
        }
        if (total !== null) available = Math.min(available, total);
        if (total === null || available < total) {
            nextAt = premierAt + (Math.max(available, 0) * DEFAULT_RELEASE_INTERVAL_SECONDS);
        }
    }

    return {
        source: 'anime_schedule',
        status: anime.status || 'Ongoing',
        airing: status === 'ongoing' || status === 'delayed',
        isDelayed: false,
        total,
        available,
        nextAt,
        label: normalLabel || (status === 'ongoing' ? 'Airing' : anime.status || 'Unknown'),
        delayText: null,
        delayKind: null,
        delayedUntil: null,
        normalLabel
    };
}

async function fetchAniListAiringAvailability(entry) {
    const id = getFiniteEpisodeNumber(entry?.anilist_id);
    if (id === null) return null;

    try {
        const q = `query ($id: Int) { Media(id: $id, type: ANIME) { episodes status nextAiringEpisode { episode airingAt } } }`;
        const data = await executeAniListQuery(q, { id });
        const media = data?.data?.Media;
        if (!media) return null;

        const total = getFiniteEpisodeNumber(media.episodes);
        const nextEpisode = getFiniteEpisodeNumber(media.nextAiringEpisode?.episode);
        const nextAt = getUnixTimestamp(media.nextAiringEpisode?.airingAt);
        const status = String(media.status || '');
        const available = status === 'RELEASING' && nextEpisode !== null
            ? Math.max(0, nextEpisode - 1)
            : (isActuallyFinishedStatus(status) && total !== null ? total : null);

        return { total, status, nextEpisode, nextAt, available };
    } catch (e) {
        return null;
    }
}

async function crossCheckAnimeScheduleStateWithAniList(entry, state) {
    if (!entry || !state || !state.airing) return state;
    const ani = await fetchAniListAiringAvailability(entry);
    if (!ani) return state;

    const next = { ...state };
    if (ani.total !== null) next.total = ani.total;

    if (ani.available !== null) {
        const stateAvailable = getFiniteEpisodeNumber(next.available);
        next.available = stateAvailable !== null
            ? Math.min(stateAvailable, ani.available)
            : ani.available;
    }

    if (ani.nextAt !== null) {
        const stateNext = getUnixTimestamp(next.nextAt);
        if (stateNext === null || Math.abs(stateNext - ani.nextAt) <= DEFAULT_RELEASE_INTERVAL_SECONDS) {
            next.nextAt = next.isDelayed ? (next.nextAt || ani.nextAt) : ani.nextAt;
        }
    }

    if (next.isDelayed && next.total !== null && next.available !== null) {
        next.available = Math.min(next.available, Math.max(0, next.total - 1));
    }

    return next;
}

function applyAnimeScheduleState(entry, state, progressCandidates = null) {
    if (!entry || !state) return false;
    const crunchyrollAlertMode = currentNewEpisodeAlertSource === 'crunchyroll';
    const previousAiring = Boolean(entry.airing);
    if (state.total !== null) entry.total_eps = state.total;
    entry.next_airing_time = state.nextAt;
    entry.airing = crunchyrollAlertMode && !state.airing ? previousAiring : Boolean(state.airing);
    entry.is_delayed = Boolean(state.isDelayed);
    entry.anime_schedule_status = state.status || null;
    entry.anime_schedule_delayed_until = state.delayedUntil || null;
    entry.anime_schedule_delay_text = state.delayText || null;
    entry.anime_schedule_delay_kind = state.delayKind || null;
    entry.anime_schedule_next_episode = state.nextEpisode ?? null;
    entry.anime_schedule_next_at = state.nextAt ?? null;
    entry.anime_schedule_latest_aired_episode = state.latestAiredEpisode ?? null;
    entry.anime_schedule_latest_aired_at = state.latestAiredAt ?? null;
    entry.broadcast = state.label || null;
    entry.broadcast_source = 'anime_schedule';
    const alertSource = state.modeSource || 'anime_schedule';
    const timingSource = alertSource === 'crunchyroll' ? 'crunchyroll' : 'japanese';
    const scheduleAvailable = getFiniteEpisodeNumber(state.available);
    const preserveCrunchyrollAvailability = currentNewEpisodeAlertSource === 'crunchyroll'
        || alertSource === 'crunchyroll';
    const crunchyrollAvailable = preserveCrunchyrollAvailability
        ? getLocalCrunchyrollEpisode(entry)
        : null;
    const effectiveAvailable = scheduleAvailable !== null && crunchyrollAvailable !== null
        ? Math.max(scheduleAvailable, crunchyrollAvailable)
        : (crunchyrollAvailable ?? scheduleAvailable);
    entry.available_eps = effectiveAvailable;

    if (state.isDelayed) {
        if (!crunchyrollAlertMode) {
            entry.has_new_ep = false;
            entry.new_ep_count = 0;
            entry.new_ep_count_source = alertSource;
        }
        clearRecentlyFinishedAiringState(entry);
        return true;
    }

    if (!state.airing && String(state.status || '').toLowerCase() === 'finished') {
        if (!crunchyrollAlertMode) {
            entry.has_new_ep = false;
            entry.new_ep_count = 0;
            entry.new_ep_count_source = alertSource;
        }
        entry.is_delayed = false;
        return true;
    }

    if (!crunchyrollAlertMode && effectiveAvailable !== null) {
        setNewEpisodeState(entry, effectiveAvailable, progressCandidates, alertSource);
    }
    if (state.nextAt) {
        if (crunchyrollAlertMode) {
            entry.cr_next_expected_at = state.nextAt;
        } else {
            updateReleaseTiming(entry, timingSource, effectiveAvailable, (state.nextAt - DEFAULT_RELEASE_INTERVAL_SECONDS), state.nextAt);
        }
    }
    return true;
}

function hasStoredAnimeScheduleDelay(entry) {
    const storedBroadcast = String(entry?.broadcast || '');
    const storedBroadcastSource = String(entry?.broadcast_source || '');
    const delayLikeBroadcast = storedBroadcastSource === 'anime_schedule'
        && /\b(delayed|break|hiatus|postponed|paused|suspended)\b/i.test(storedBroadcast);

    return Boolean(
        entry?.is_delayed
        || entry?.anime_schedule_delay_text
        || entry?.anime_schedule_delay_kind
        || String(entry?.anime_schedule_status || '').toLowerCase() === 'delayed'
        || delayLikeBroadcast
    );
}

function isStoredAnimeScheduleDelayActive(entry, nowUnix = Math.floor(Date.now() / 1000)) {
    if (!hasStoredAnimeScheduleDelay(entry)) return false;
    const delayedUntil = getUnixTimestamp(entry?.anime_schedule_delayed_until);
    if (delayedUntil !== null && delayedUntil <= nowUnix) return false;
    return Boolean(entry?.is_delayed);
}

function clearAnimeScheduleDelayState(entry) {
    if (!entry) return;
    entry.is_delayed = false;
    entry.anime_schedule_delayed_until = null;
    entry.anime_schedule_delay_text = null;
    entry.anime_schedule_delay_kind = null;
}

function normalizeStaleDelayState(entry) {
    if (!entry?.is_delayed) return false;

    const scheduleStatus = String(entry.anime_schedule_status || '').toLowerCase();
    const hasDelayEvidence = Boolean(
        entry.anime_schedule_delay_text
        || entry.anime_schedule_delay_kind
        || entry.anime_schedule_delayed_until
        || /\b(delayed|break|hiatus|postponed|paused|suspended)\b/.test(scheduleStatus)
    );

    if (hasDelayEvidence) return false;

    const hasNormalSchedule = Boolean(
        entry.broadcast
        || entry.next_airing_time
        || entry.jp_next_expected_at
        || entry.cr_next_expected_at
        || scheduleStatus === 'ongoing'
    );

    if (!hasNormalSchedule) return false;
    clearAnimeScheduleDelayState(entry);
    return true;
}

function isAiringCandidateForEpisodeAlerts(entry) {
    if (!entry) return false;
    const scheduleStatus = String(entry.anime_schedule_status || '').toLowerCase();
    const statusSource = String(entry.status_source || entry.media_status || '').toUpperCase();
    return Boolean(
        entry.airing
        || statusSource === 'RELEASING'
        || scheduleStatus === 'ongoing'
        || scheduleStatus === 'delayed'
    );
}

function reconcileAvailableEpisodeState(entry, progressCandidates, source = 'anime_schedule') {
    if (!entry || entry.is_delayed) return false;
    if (!isAiringCandidateForEpisodeAlerts(entry)) {
        if (entry.has_new_ep && ['anime_schedule', 'available'].includes(String(entry.new_ep_count_source || ''))) {
            clearNewEpisodeState(entry);
            entry.new_ep_count_source = null;
            return true;
        }
        return false;
    }

    const available = getLocalAvailableEpisode(entry);
    if (available === null) return false;

    const total = getFiniteEpisodeNumber(entry.total_eps);
    if (total !== null && total > 0 && available > total) return false;

    const watched = getFiniteEpisodeNumber(entry.eps);
    const latestCr = getLocalCrunchyrollEpisode(entry);
    const trustedLatest = latestCr !== null ? Math.max(available, latestCr) : available;
    if (watched !== null && trustedLatest <= watched) {
        if (!entry.has_new_ep) return false;
        clearNewEpisodeState(entry);
        return true;
    }

    const alertLatest = source === 'crunchyroll'
        ? (getFiniteEpisodeNumber(entry.cr_latest_episode) ?? trustedLatest)
        : trustedLatest;
    return setNewEpisodeState(entry, alertLatest, progressCandidates, source);
}

function getEpisodeAlertReconcileSource(entry) {
    if (currentNewEpisodeAlertSource === 'crunchyroll') return 'crunchyroll';
    return entry?.broadcast_source === 'anime_schedule' ? 'anime_schedule' : 'available';
}

async function refreshAnimeScheduleBroadcastState(entry, progressCandidates = null, previousEntry = null) {
    if (!entry) return null;
    const anime = await fetchAnimeScheduleAnime(entry);
    if (!anime) return null;
    let state = getAnimeScheduleAiringState(anime, previousEntry || entry);
    if (!state) return null;
    state = await crossCheckAnimeScheduleStateWithAniList(entry, state);
    applyAnimeScheduleState(entry, state, progressCandidates);
    return state;
}

function isFreshAiringDataDelayed(previousNextAiringTime, freshAvailable, previousAvailable, freshNextAiringTime, nowUnix) {
    const previousNext = getUnixTimestamp(previousNextAiringTime);
    if (!isPastReleaseBuffer(previousNext, nowUnix)) return false;

    const freshAvail = getFiniteEpisodeNumber(freshAvailable);
    const previousAvail = getFiniteEpisodeNumber(previousAvailable);
    const freshNext = getUnixTimestamp(freshNextAiringTime);
    return freshAvail !== null
        && previousAvail !== null
        && freshAvail <= previousAvail
        && (freshNext === null || freshNext > previousNext);
}

function applyCrunchyrollTaskIdentity(entry, task) {
    if (!entry || !task) return false;
    let changed = false;

    if (task.rawSeriesId && !entry.cr_series_id) {
        entry.cr_series_id = task.rawSeriesId;
        changed = true;
    }

    if (task.seasonNum && !entry.cr_season_sequence) {
        entry.cr_season_sequence = task.seasonNum;
        changed = true;
    }

    if (task.seasonId && !entry.cr_season_id) {
        entry.cr_season_id = task.seasonId;
        changed = true;
    }

    if (task.rawSeries && !entry.cr_series_title) {
        entry.cr_series_title = task.rawSeries;
        changed = true;
    }

    if (task.seasonTitle && !entry.cr_season_title) {
        entry.cr_season_title = task.seasonTitle;
        changed = true;
    }

    return changed;
}

function parsePositiveSeasonNumber(value) {
    const parsed = parseInt(String(value ?? '').trim(), 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function isCrunchyrollSpecialSeasonMeta(meta) {
    const haystack = [
        meta?.season_title,
        meta?.identifier
    ].filter(Boolean).join(' ').toLowerCase();

    return /\b(ova|oad|special|movie|film|extra|extras|recap)\b/.test(haystack)
        || /\|m\|/i.test(String(meta?.identifier || ''));
}

function getCrunchyrollSeasonNumber(meta) {
    const displaySeason = parsePositiveSeasonNumber(meta?.season_display_number);
    if (displaySeason !== null) return displaySeason;

    const seasonNumber = parsePositiveSeasonNumber(meta?.season_number);
    const seasonSequence = parsePositiveSeasonNumber(meta?.season_sequence_number);

    if (isCrunchyrollSpecialSeasonMeta(meta)) {
        if (seasonSequence !== null && (seasonNumber === null || seasonNumber > 12)) return seasonSequence;
        if (seasonNumber !== null) return seasonNumber;
        if (seasonSequence !== null) return seasonSequence;
        return 1;
    }

    if (seasonNumber !== null) return seasonNumber;
    if (seasonSequence !== null) return seasonSequence;

    return 1;
}

function getUnixTimestamp(value) {
    if (!value) return null;
    if (typeof value === 'number' && Number.isFinite(value)) {
        return value > 100000000000 ? Math.floor(value / 1000) : Math.floor(value);
    }
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : null;
}

function getObservedReleaseInterval(previousAt, nextAt, fallback = DEFAULT_RELEASE_INTERVAL_SECONDS) {
    const prev = getUnixTimestamp(previousAt);
    const next = getUnixTimestamp(nextAt);
    if (prev !== null && next !== null && next > prev) {
        const diff = next - prev;
        if (diff >= 12 * 60 * 60 && diff <= 14 * 24 * 60 * 60) return diff;
    }
    return fallback;
}

function updateReleaseTiming(animeData, source, latestEpisode, releasedAt, nextExpectedAt = null) {
    const latest = getFiniteEpisodeNumber(latestEpisode);
    const released = getUnixTimestamp(releasedAt);
    if (latest === null || released === null) return;

    const prefix = source === 'crunchyroll' ? 'cr' : 'jp';
    const previousEpisode = getFiniteEpisodeNumber(animeData[`${prefix}_latest_episode`]);
    const previousReleasedAt = getUnixTimestamp(animeData[`${prefix}_latest_public_at`]);
    const existingInterval = getFiniteEpisodeNumber(animeData[`${prefix}_release_interval_seconds`]) || DEFAULT_RELEASE_INTERVAL_SECONDS;

    if (previousEpisode !== null && latest > previousEpisode && previousReleasedAt !== null && released > previousReleasedAt) {
        animeData[`${prefix}_release_interval_seconds`] = getObservedReleaseInterval(previousReleasedAt, released, existingInterval);
    } else if (!animeData[`${prefix}_release_interval_seconds`]) {
        animeData[`${prefix}_release_interval_seconds`] = existingInterval;
    }

    animeData[`${prefix}_latest_episode`] = latest;
    animeData[`${prefix}_latest_public_at`] = released;
    animeData[`${prefix}_next_expected_at`] = getUnixTimestamp(nextExpectedAt) || (released + animeData[`${prefix}_release_interval_seconds`]);
    animeData[`${prefix}_available_eps`] = latest;
}

function getExpectedReleaseTime(animeData, source) {
    const prefix = source === 'crunchyroll' ? 'cr' : 'jp';
    return getUnixTimestamp(animeData?.[`${prefix}_next_expected_at`]);
}

function formatBroadcastTime(timestamp) {
    const unixTime = getUnixTimestamp(timestamp);
    if (unixTime === null) return null;

    const localDate = new Date(unixTime * 1000);
    const time = localDate.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
    const today = new Date();
    const tomorrow = new Date();
    tomorrow.setDate(today.getDate() + 1);

    if (localDate.toDateString() === today.toDateString()) return `Today ${time}`;
    if (localDate.toDateString() === tomorrow.toDateString()) return `Tomorrow ${time}`;
    if (shouldUseDatedScheduleLabel(unixTime)) {
        return localDate.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    }
    return `${localDate.toLocaleDateString('en-US', { weekday: 'short' })} ${time}`;
}

function getCrunchyrollBroadcastLabel(animeData) {
    if (!animeData) return null;

    const total = getFiniteEpisodeNumber(animeData.total_eps);
    const available = getLocalAvailableEpisode(animeData);
    const latestCr = getLocalCrunchyrollEpisode(animeData);
    const allEpisodesReleased = total !== null && total > 0 && (
        (available !== null && available >= total)
        || (latestCr !== null && latestCr >= total)
    );
    if (allEpisodesReleased) return "Completed";

    const latestPublicAt = getUnixTimestamp(animeData.cr_latest_public_at);
    const nextExpectedAt = getUnixTimestamp(animeData.cr_next_expected_at);
    const targetTime = animeData.has_new_ep && latestPublicAt !== null
        ? latestPublicAt
        : (nextExpectedAt ?? latestPublicAt);

    return formatBroadcastTime(targetTime);
}

function getJapaneseBroadcastLabel(animeData) {
    if (!animeData) return null;
    if (animeData.broadcast_source === 'anime_schedule' && animeData.broadcast) return animeData.broadcast;
    if (animeData.is_delayed && animeData.anime_schedule_delayed_until) {
        return `Delayed to ${formatJstScheduleLabel(animeData.anime_schedule_delayed_until, true) || 'Delayed'}`;
    }

    const total = getFiniteEpisodeNumber(animeData.total_eps);
    const available = getLocalAvailableEpisode(animeData);
    const latestCr = getLocalCrunchyrollEpisode(animeData);
    const allEpisodesReleased = total !== null && total > 0 && (
        (available !== null && available >= total)
        || (latestCr !== null && latestCr >= total)
    );
    if (allEpisodesReleased) return "Completed";

    const latestPublicAt = getUnixTimestamp(animeData.jp_latest_public_at || animeData.cr_latest_public_at);
    const nextExpectedAt = getUnixTimestamp(animeData.next_airing_time || animeData.jp_next_expected_at);
    const targetTime = animeData.has_new_ep && latestPublicAt !== null
        ? latestPublicAt
        : (nextExpectedAt ?? latestPublicAt);

    return formatBroadcastTime(targetTime);
}

function isPastReleaseBuffer(expectedAt, nowUnix = Math.floor(Date.now() / 1000)) {
    return expectedAt !== null && nowUnix >= expectedAt + RELEASE_DELAY_BUFFER_SECONDS;
}

const JP_SCHEDULE_PRE_RELEASE_WINDOW_SECONDS = 60 * 60;

function getStoredJapaneseScheduleTime(entry) {
    return getUnixTimestamp(entry?.next_airing_time)
        ?? getUnixTimestamp(entry?.jp_next_expected_at)
        ?? getExpectedReleaseTime(entry, 'japanese');
}

function shouldRefreshAnimeScheduleNow(entry, nowUnix = Math.floor(Date.now() / 1000), options = {}) {
    if (options.force || forceAnimeScheduleRefreshActive) return true;
    if (!entry || !['japanese', 'crunchyroll'].includes(currentNewEpisodeAlertSource)) return false;
    if (entry.is_delayed || hasStoredAnimeScheduleDelay(entry)) return true;

    const expectedAt = currentNewEpisodeAlertSource === 'crunchyroll'
        ? getExpectedReleaseTime(entry, 'crunchyroll')
        : getStoredJapaneseScheduleTime(entry);
    if (expectedAt === null) return true;

    const secondsUntilRelease = expectedAt - nowUnix;
    if (secondsUntilRelease >= 0 && secondsUntilRelease <= JP_SCHEDULE_PRE_RELEASE_WINDOW_SECONDS) return true;
    return nowUnix >= expectedAt + RELEASE_DELAY_BUFFER_SECONDS;
}

function logSkippedAnimeScheduleRefresh(entry) {
    if (!['japanese', 'crunchyroll'].includes(currentNewEpisodeAlertSource)) return;
    const expectedAt = currentNewEpisodeAlertSource === 'crunchyroll'
        ? getExpectedReleaseTime(entry, 'crunchyroll')
        : getStoredJapaneseScheduleTime(entry);
    verboseTraceLog(currentNewEpisodeAlertSource === 'crunchyroll' ? '[CR Schedule Trace]' : '[JP Schedule Trace]', {
        title: entry?.title || entry?.cr_season_title || entry?.cr_series_title || 'Unknown',
        source: 'skip-window',
        expectedAt,
        secondsUntilRelease: expectedAt !== null ? expectedAt - Math.floor(Date.now() / 1000) : null,
        reason: 'outside 1h before / 5m after release window'
    });
}

async function maybeFetchAnimeScheduleState(entry, previousEntry = null, options = {}) {
    if (!shouldRefreshAnimeScheduleNow(entry, Math.floor(Date.now() / 1000), options)) {
        logSkippedAnimeScheduleRefresh(entry);
        return null;
    }

    const scheduleAnime = await fetchAnimeScheduleAnime(entry);
    let animeState = getAnimeScheduleAiringState(scheduleAnime, previousEntry || entry);
    if (animeState?.isDelayed) {
        animeState = await crossCheckAnimeScheduleStateWithAniList(entry, animeState);
        return animeState;
    }

    const timetableState = await fetchAnimeScheduleTimetableState(entry, currentNewEpisodeAlertSource);
    if (timetableState) return timetableState;

    const releasePageState = await fetchAnimeScheduleReleaseTimeState(entry, currentNewEpisodeAlertSource);
    if (releasePageState) return releasePageState;

    animeState = await crossCheckAnimeScheduleStateWithAniList(entry, animeState);
    return animeState;
}

function findExistingSyncEntry(keys, animeData = null) {
    for (const key of keys) {
        if (key && syncMemory[key]) return syncMemory[key];
    }

    if (!animeData) return null;

    const incomingFormat = String(animeData.format || '').toUpperCase();
    const incomingSeasonId = animeData.cr_season_id ? String(animeData.cr_season_id) : null;
    const incomingTitle = sanitizeTitle(animeData.title || animeData.cr_season_title || animeData.cr_series_title || '').toLowerCase();
    const incomingIsSpecialLike = ["OVA", "OAD", "SPECIAL", "MOVIE", "ONA"].includes(incomingFormat);

    return Object.values(syncMemory).find((entry) => {
        if (!entry) return false;
        if (animeData.anilist_id && entry.anilist_id && Number(entry.anilist_id) === Number(animeData.anilist_id)) return true;
        if (animeData.mal_id && entry.mal_id && Number(entry.mal_id) === Number(animeData.mal_id)) return true;
        if (animeData.cr_series_id && entry.cr_series_id && animeData.cr_series_id === entry.cr_series_id) {
            const entryFormat = String(entry.format || '').toUpperCase();
            const entrySeasonId = entry.cr_season_id ? String(entry.cr_season_id) : null;
            const entryTitle = sanitizeTitle(entry.title || entry.cr_season_title || entry.cr_series_title || '').toLowerCase();
            const entryIsSpecialLike = ["OVA", "OAD", "SPECIAL", "MOVIE", "ONA"].includes(entryFormat);

            if (incomingSeasonId && entrySeasonId && incomingSeasonId !== entrySeasonId) return false;
            if (incomingIsSpecialLike !== entryIsSpecialLike) return false;
            if (incomingIsSpecialLike && incomingTitle && entryTitle && incomingTitle !== entryTitle) return false;

            if (animeData.cr_season_sequence && entry.cr_season_sequence) {
                return Number(animeData.cr_season_sequence) === Number(entry.cr_season_sequence);
            }
            return true;
        }
        return false;
    }) || null;
}

function getComparableProgress(animeData, currentAbs, fallbackEntry = null) {
    return getFiniteEpisodeNumber(animeData?.eps)
        ?? getFiniteEpisodeNumber(fallbackEntry?.eps)
        ?? getFiniteEpisodeNumber(currentAbs)
        ?? 0;
}

function shouldKeepKnownBroadcastAlert(animeData, currentAbs, fallbackEntry = null) {
    const source = fallbackEntry || animeData;
    if (!source) return false;

    const knownAvailable = getFiniteEpisodeNumber(source.available_eps);
    if (knownAvailable !== null) {
        return knownAvailable > getComparableProgress(animeData, currentAbs, source);
    }

    return Boolean(source.has_new_ep);
}

function isCaughtUpForCrunchyrollFinale(entry, latestEpisode, watchedProgress = null) {
    if (currentNewEpisodeAlertSource !== 'crunchyroll' || !entry) return false;
    const total = getFiniteEpisodeNumber(entry.total_eps);
    const localLatest = getLocalCrunchyrollEpisode(entry, latestEpisode);
    const watched = getFiniteEpisodeNumber(watchedProgress) ?? getFiniteEpisodeNumber(entry.eps);
    return total !== null
        && total > 1
        && localLatest === total
        && watched === total - 1;
}

function carryKnownBroadcastAlertState(target, source) {
    if (!target || !source) return;
    if (source.available_eps !== undefined) target.available_eps = source.available_eps;
    if (source.next_airing_time !== undefined) target.next_airing_time = source.next_airing_time;
    if (source.last_silent_check !== undefined) target.last_silent_check = source.last_silent_check;
    if (source.last_alert_count_check !== undefined) target.last_alert_count_check = source.last_alert_count_check;
    ['jp', 'cr'].forEach((prefix) => {
        ['latest_episode', 'latest_public_at', 'next_expected_at', 'release_interval_seconds'].forEach((field) => {
            const key = `${prefix}_${field}`;
            if (source[key] !== undefined) target[key] = source[key];
        });
    });
    if (source.has_new_ep) {
        target.has_new_ep = true;
        if (source.new_ep_count !== undefined) target.new_ep_count = source.new_ep_count;
        target.is_delayed = source.is_delayed || false;
    }
}

function applyCrunchyrollNewEpisodeAlert(seriesId, animeData, currentAbs, previousEntry = null, progressCandidates = null, fallbackLatest = null) {
    if (currentNewEpisodeAlertSource !== 'crunchyroll') return false;

    const fallbackEpisode = getFiniteEpisodeNumber(fallbackLatest?.episodeNumber ?? fallbackLatest);
    const resolvedLatest = getCrunchyrollLatestEpisode(seriesId, animeData, { allowSimulcastFallback: true });
    const latest = resolvedLatest || (
        fallbackEpisode !== null
            ? { episodeNumber: fallbackEpisode, lastPublic: fallbackLatest?.lastPublic || null }
            : null
    );
    const traceBase = currentNewEpisodeAlertSource === 'crunchyroll'
        ? {
            title: animeData?.title || animeData?.cr_season_title || animeData?.cr_series_title || seriesId,
            seriesId,
            crSeriesId: animeData?.cr_series_id || null,
            crSeasonSequence: animeData?.cr_season_sequence || null,
            expectedAt: getExpectedReleaseTime(animeData, 'crunchyroll'),
            secondsUntilRelease: (() => {
                const expectedAt = getExpectedReleaseTime(animeData, 'crunchyroll');
                return expectedAt !== null ? expectedAt - Math.floor(Date.now() / 1000) : null;
            })(),
            fallbackEpisode,
            indexLatest: resolvedLatest || null,
            currentAbs,
            storedEps: animeData?.eps,
            offset: animeData?.offset
        }
        : null;
    if (!latest || !Number.isFinite(latest.episodeNumber)) {
        if (previousEntry) {
            carryKnownBroadcastAlertState(animeData, previousEntry);
        }
        if (previousEntry && getFiniteEpisodeNumber(previousEntry.available_eps) !== null) {
            setNewEpisodeState(animeData, previousEntry.available_eps, progressCandidates || currentAbs, 'preserved');
        } else {
            animeData.has_new_ep = Boolean(previousEntry && shouldKeepKnownBroadcastAlert(animeData, currentAbs, previousEntry));
            animeData.new_ep_count = animeData.has_new_ep ? (getFiniteEpisodeNumber(previousEntry?.new_ep_count) || 1) : 0;
        }
        if (!animeData.has_new_ep) {
            const crExpectedAt = getExpectedReleaseTime(animeData, 'crunchyroll');
            animeData.is_delayed = isPastReleaseBuffer(crExpectedAt);
            animeData.new_ep_count = 0;
        }
        animeData.last_cr_alert_check = Math.floor(Date.now() / 1000);
        if (traceBase) {
            verboseTraceLog('[CR Latest Trace]', {
                ...traceBase,
                result: 'no-latest-found',
                hasNew: animeData.has_new_ep,
                newCount: animeData.new_ep_count || 0,
                source: animeData.new_ep_count_source || null
            });
        }
        return true;
    }

    const latestEpisode = latest?.episodeNumber;
    setNewEpisodeState(animeData, latestEpisode, progressCandidates || currentAbs, 'crunchyroll');
    const localLatestEpisode = getLocalCrunchyrollEpisode(animeData, latestEpisode);
    if (localLatestEpisode !== null) {
        animeData.available_eps = localLatestEpisode;
    }
    animeData.is_delayed = false;
    animeData.last_cr_alert_check = Math.floor(Date.now() / 1000);
    animeData.cr_latest_episode = latestEpisode;
    animeData.cr_latest_public_at = latest.lastPublic || animeData.cr_latest_public_at || null;
    updateReleaseTiming(animeData, 'crunchyroll', latestEpisode, latest.lastPublic || Math.floor(Date.now() / 1000));
    if (traceBase) {
            verboseTraceLog('[CR Latest Trace]', {
                ...traceBase,
                result: 'latest-found',
                latestEpisode,
                localLatestEpisode,
                latestPublic: latest.lastPublic || null,
                latestSource: latest.source || (resolvedLatest ? 'browse-newly-added' : (fallbackEpisode !== null ? 'task-fallback' : null)),
                hasNew: animeData.has_new_ep,
                newCount: animeData.new_ep_count || 0,
                source: animeData.new_ep_count_source || null
            });
        }
    return true;
}

async function getForceRefreshCrunchyrollLatest(seriesId, entry, task) {
    const latest = getCrunchyrollLatestEpisode(seriesId, entry)
        || getCrunchyrollLatestEpisode(task?.series_id, entry);
    let latestEpisode = getFiniteEpisodeNumber(latest?.episodeNumber)
        ?? getFiniteEpisodeNumber(task?.crLatestEpisode)
        ?? getFiniteEpisodeNumber(entry?.cr_latest_episode);
    let lastPublic = latest?.lastPublic || task?.crLatestPublicAt || entry?.cr_latest_public_at || null;

    return latestEpisode !== null ? { episodeNumber: latestEpisode, lastPublic } : null;
}

async function forceRefreshCrunchyrollEpisodeCount(requestedSeriesId, task, refreshedPill = null) {
    const refreshedSeriesId = refreshedPill?.series_id || requestedSeriesId;
    const entry = syncMemory[refreshedSeriesId] || syncMemory[requestedSeriesId];
    if (!entry) return { updated: false };
    applyCrunchyrollTaskIdentity(entry, task);

    const latest = await getForceRefreshCrunchyrollLatest(refreshedSeriesId, entry, task);
    if (!latest) return { updated: false };

    const before = {
        eps: entry.eps,
        status: entry.status,
        has_new_ep: entry.has_new_ep,
        new_ep_count: entry.new_ep_count,
        cr_latest_episode: entry.cr_latest_episode
    };

    const accountState = await fetchManualAccountState(entry.mal_id, entry.anilist_id);
    if (accountState.found) {
        if (getFiniteEpisodeNumber(accountState.eps) !== null) {
            entry.eps = accountState.eps;
            if (getFiniteEpisodeNumber(entry.cr_eps) !== null) {
                entry.offset = Number(entry.cr_eps) - Number(entry.eps);
                delete entry.needs_offset_calc;
            }
        }
        if (accountState.status && entry.status !== 'select') entry.status = accountState.status;
        if (accountState.userRating !== undefined && accountState.userRating !== null) entry.userRating = accountState.userRating;
    }

    const mediaDetails = await fetchManualMediaDetails(entry.mal_id, entry.anilist_id);
    if (mediaDetails && Object.keys(mediaDetails).length > 0) {
        entry.mal_id = Number.isFinite(Number(mediaDetails.mal_id)) ? Number(mediaDetails.mal_id) : entry.mal_id;
        entry.anilist_id = Number.isFinite(Number(mediaDetails.anilist_id)) ? Number(mediaDetails.anilist_id) : entry.anilist_id;
        entry.title = mediaDetails.title || entry.title;
        entry.cover = mediaDetails.cover || entry.cover;
        entry.coverLg = mediaDetails.coverLg || entry.coverLg;
        entry.total_eps = mediaDetails.total_eps || entry.total_eps;
        entry.available_eps = mediaDetails.available_eps ?? entry.available_eps;
        entry.next_airing_time = mediaDetails.next_airing_time;
        entry.airing = Boolean(mediaDetails.airing);
        entry.status_source = mediaDetails.status_source || entry.status_source;
        entry.score = mediaDetails.score || entry.score || null;
        entry.popularity = mediaDetails.popularity || entry.popularity || null;
    }
    const latestEpisode = getFiniteEpisodeNumber(latest.episodeNumber);
    const totalEpisodes = getFiniteEpisodeNumber(entry.total_eps);
    const offset = Number(entry.offset);
    let comparableLatestEpisode = latestEpisode;
    if (latestEpisode !== null) {
        if (Number.isFinite(offset)) {
            comparableLatestEpisode = Math.max(0, latestEpisode - offset);
        } else if ((entry.format === "OVA" || entry.format === "SPECIAL" || entry.format === "MOVIE") && totalEpisodes !== null) {
            comparableLatestEpisode = Math.min(latestEpisode, totalEpisodes);
        }

        const currentAvailable = getLocalAvailableEpisode(entry);
        entry.available_eps = currentAvailable !== null
            ? Math.max(currentAvailable, comparableLatestEpisode)
            : comparableLatestEpisode;
    }

    const scheduleState = await maybeFetchAnimeScheduleState(entry, entry, { force: true });
    if (scheduleState) {
        applyAnimeScheduleState(entry, scheduleState, {
            tracking: [entry.eps],
            crunchyroll: [entry.cr_eps, entry.eps]
        });
    }

    repairHiddenSpecialProgressBleed(refreshedSeriesId, entry);
    finalizeCompletedReleaseState(entry);

    const accountProgress = getFiniteEpisodeNumber(accountState.eps) ?? getFiniteEpisodeNumber(entry.eps) ?? 0;
    if (isAiringEntry(entry)) {
        setNewEpisodeState(entry, comparableLatestEpisode ?? latest.episodeNumber, [accountProgress], 'crunchyroll-force');
    } else {
        clearNewEpisodeState(entry);
        clearFutureBroadcastState(entry);
    }
    if (!scheduleState?.isDelayed) entry.is_delayed = false;
    entry.last_cr_alert_check = Math.floor(Date.now() / 1000);
    entry.cr_latest_episode = latest.episodeNumber;
    entry.cr_latest_public_at = latest.lastPublic || entry.cr_latest_public_at || null;
    updateReleaseTiming(entry, 'crunchyroll', latest.episodeNumber, entry.cr_latest_public_at || Math.floor(Date.now() / 1000));

    const matchingCacheKeys = new Set([refreshedSeriesId, requestedSeriesId].filter(Boolean));
    for (const [key, candidate] of Object.entries(syncMemory || {})) {
        if (!candidate) continue;
        if (candidate === entry || taskMatchesEntry(task, key, candidate)) {
            matchingCacheKeys.add(key);
            continue;
        }
        if (entry.anilist_id && candidate.anilist_id && Number(entry.anilist_id) === Number(candidate.anilist_id)) matchingCacheKeys.add(key);
        if (entry.mal_id && candidate.mal_id && Number(entry.mal_id) === Number(candidate.mal_id)) matchingCacheKeys.add(key);
        if (entry.cr_series_id && candidate.cr_series_id === entry.cr_series_id) {
            const entrySeason = Number(entry.cr_season_sequence);
            const candidateSeason = Number(candidate.cr_season_sequence);
            if (!Number.isFinite(entrySeason) || !Number.isFinite(candidateSeason) || entrySeason === candidateSeason) {
                matchingCacheKeys.add(key);
            }
        }
    }

    for (const key of matchingCacheKeys) {
        const cached = syncMemory[key] || {};
        syncMemory[key] = {
            ...cached,
            eps: entry.eps,
            status: entry.status,
            userRating: entry.userRating,
            has_new_ep: entry.has_new_ep,
            new_ep_count: entry.new_ep_count || 0,
            new_ep_count_source: entry.new_ep_count_source || null,
            recently_finished_airing: entry.recently_finished_airing || false,
            recently_finished_airing_at: entry.recently_finished_airing_at || null,
            is_delayed: entry.is_delayed,
            anime_schedule_status: entry.anime_schedule_status || null,
            anime_schedule_delayed_until: entry.anime_schedule_delayed_until || null,
            anime_schedule_delay_text: entry.anime_schedule_delay_text || null,
            anime_schedule_delay_kind: entry.anime_schedule_delay_kind || null,
            anime_schedule_next_episode: entry.anime_schedule_next_episode ?? null,
            anime_schedule_next_at: entry.anime_schedule_next_at ?? null,
            anime_schedule_latest_aired_episode: entry.anime_schedule_latest_aired_episode ?? null,
            anime_schedule_latest_aired_at: entry.anime_schedule_latest_aired_at ?? null,
            airing: entry.airing,
            status_source: entry.status_source,
            available_eps: entry.available_eps,
            next_airing_time: entry.next_airing_time,
            total_eps: entry.total_eps,
            cr_series_id: entry.cr_series_id,
            cr_season_sequence: entry.cr_season_sequence,
            cr_season_id: entry.cr_season_id,
            cr_series_title: entry.cr_series_title,
            cr_season_title: entry.cr_season_title,
            last_cr_alert_check: entry.last_cr_alert_check,
            cr_latest_episode: entry.cr_latest_episode,
            cr_latest_public_at: entry.cr_latest_public_at,
            cr_next_expected_at: entry.cr_next_expected_at,
            cr_release_interval_seconds: entry.cr_release_interval_seconds
        };
    }
    await chrome.storage.local.set({ syncMemory });

    const updated = before.eps !== entry.eps
        || before.status !== entry.status
        || Boolean(before.has_new_ep) !== Boolean(entry.has_new_ep)
        || Number(before.new_ep_count || 0) !== Number(entry.new_ep_count || 0)
        || Number(before.cr_latest_episode || 0) !== Number(entry.cr_latest_episode || 0);

    const pill = attachCrunchyrollGroup(
        {
            ...(refreshedPill || {}),
            ...entry,
            series_id: refreshedSeriesId,
            action: refreshedPill?.action || 'Up To Date',
            is_new: false,
            is_airing: isAiringEntry(entry),
            has_new_ep: entry.has_new_ep,
            new_ep_count: entry.new_ep_count || 0,
            new_ep_count_source: entry.new_ep_count_source || null,
            is_delayed: entry.is_delayed
        },
        entry.cr_series_id || task?.rawSeriesId,
        refreshedPill?.group_title || task?.rawSeries,
        entry.cr_season_sequence || task?.seasonNum
    );

    const existingIdx = syncSessionState.feed.findIndex((item) => item.series_id === refreshedSeriesId);
    if (existingIdx >= 0) syncSessionState.feed[existingIdx] = pill;
    else syncSessionState.feed.push(pill);
    broadcastToPopup("PILL_UPDATE", { stats: stats, pill });

    return { updated, pill };
}

// ==========================================
// 2.5 CR CMS META CACHE & FETCHER (LAZY LOAD)
// ==========================================
let crSeriesMetaCache = {};

async function fetchCRSeasonMeta(seriesId, seasonId) {
    const cacheKey = `${seriesId}_${seasonId}`;
    if (crSeriesMetaCache[cacheKey]) {
        console.log(`[Sync Engine] [Cache Hit] [Crunchyroll CMS] metadata found for seriesId: ${seriesId}, seasonId: ${seasonId}:`, crSeriesMetaCache[cacheKey]);
        return crSeriesMetaCache[cacheKey];
    }

    console.log(`[Sync Engine] [API Request] [Crunchyroll CMS] Fetching seasons metadata for seriesId: ${seriesId}, seasonId: ${seasonId}`);
    let token = await getValidCrToken();
    const startTime = Date.now();

    try {
        const url = `https://www.crunchyroll.com/content/v2/cms/series/${seriesId}/seasons?locale=en-US`;
        let res = await fetch(url, { headers: { "authorization": `Bearer ${token}` } });

        if (res.status === 401 || res.status === 403) {
            console.warn(`[Sync Engine] [API Response] [Crunchyroll CMS] Auth expired (HTTP ${res.status}). Refreshing token...`);
            await chrome.storage.local.remove("cr_token");
            token = await fetchTokenFromActiveOrGhost();
            res = await fetch(url, { headers: { "authorization": `Bearer ${token}` } });
        }

        const elapsed = Date.now() - startTime;
        if (!res.ok) {
            console.error(`[Sync Engine] [API Response] [Crunchyroll CMS] Fetch failed (HTTP ${res.status}) in ${elapsed}ms for seriesId: ${seriesId}`);
            return null;
        }

        let json = await res.json();
        console.log(`[Sync Engine] [API Response] [Crunchyroll CMS] Fetch succeeded (HTTP ${res.status}) in ${elapsed}ms. Found ${json.data ? json.data.length : 0} seasons.`);

        let targetTotal = null;
        let accumulatedOffset = 0;
        let foundCurrentSeason = false;

        for (let season of json.data) {
            const isMatch = season.id === seasonId || (Array.isArray(season.versions) && season.versions.some(v => v.guid === seasonId));
            if (isMatch) {
                targetTotal = season.number_of_episodes;
                foundCurrentSeason = true;
            }

            if (!foundCurrentSeason) {
                accumulatedOffset += (season.number_of_episodes || 0);
            }

            crSeriesMetaCache[`${seriesId}_${season.id}`] = {
                total_eps: season.number_of_episodes,
                calculated_offset: accumulatedOffset
            };
            if (Array.isArray(season.versions)) {
                for (let v of season.versions) {
                    if (v.guid) {
                        crSeriesMetaCache[`${seriesId}_${v.guid}`] = {
                            total_eps: season.number_of_episodes,
                            calculated_offset: accumulatedOffset
                        };
                    }
                }
            }
        }

        const finalMeta = crSeriesMetaCache[cacheKey] || null;
        console.log(`[Sync Engine] [Crunchyroll CMS] Resolved metadata for cacheKey: ${cacheKey}:`, finalMeta);
        return finalMeta;
    } catch (e) {
        console.error(`[Sync Engine] [API Failure] [Crunchyroll CMS] Fetch failed for seriesId: ${seriesId} in ${Date.now() - startTime}ms:`, e);
        return null;
    }
}

// ==========================================
// 3. THE SMART MATCHING ENGINE (UPDATED EXACT MATCH & OVA LOGIC)
// ==========================================
let malCooldownUntil = 0;

function sanitizeTitle(title) {
    if (!title) return "";
    let cleaned = title;
    const junk = [
        /\(?[a-zA-Z]*\s*Dub\)?/gi, /\[?[a-zA-Z]*\s*Dub\]?/gi,
        /\(?[a-zA-Z]*\s*Sub\)?/gi, /\[?[a-zA-Z]*\s*Sub\]?/gi,
        /\([a-zA-Z]*\s*Voiceovers\)/gi, /\(Russian\)/gi, /\(French\)/gi,
        /\(German\)/gi, /\(Spanish\)/gi, /\(Portuguese\)/gi, /\(Italian\)/gi,
        /\(Arabic\)/gi, /\(Hindi\)/gi
    ];
    junk.forEach(p => cleaned = cleaned.replace(p, ''));
    cleaned = cleaned.replace(/^[-:\s]+|[-:\s]+$/g, '');
    return cleaned.replace(/\s+/g, ' ').trim();
}

function escapeRegExp(value) {
    return String(value || "").replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function removeRepeatedBaseTitle(seasonTitle, baseTitle) {
    const cleanSeason = sanitizeTitle(seasonTitle);
    const cleanBase = sanitizeTitle(baseTitle);
    if (!cleanSeason || !cleanBase) return cleanSeason;

    const directPrefix = new RegExp(`^${escapeRegExp(cleanBase)}\\s*[:\\-|]*\\s*`, 'i');
    const stripped = cleanSeason.replace(directPrefix, '').trim();
    if (stripped && stripped.toLowerCase() !== cleanSeason.toLowerCase()) return stripped;

    return cleanSeason;
}

function buildSeasonSubtitleFragments(seriesTitle, seasonTitle) {
    const fragments = [];
    const cleanSeason = sanitizeTitle(seasonTitle);
    const cleanBase = sanitizeTitle(seriesTitle);
    if (!cleanSeason) return fragments;
    const isGenericSeasonLabel = /^(season\s+\d+|s\d+)$/i.test(cleanSeason);

    const strippedSeasonNumber = cleanSeason.replace(/\bseason\s+\d+\b/gi, '').trim();
    const withoutRepeatedBase = removeRepeatedBaseTitle(strippedSeasonNumber, cleanBase)
        .replace(/^[:\-|]\s*/, '')
        .trim();

    if (!isGenericSeasonLabel && cleanSeason.toLowerCase() !== cleanBase.toLowerCase()) fragments.push(cleanSeason);
    if (withoutRepeatedBase && withoutRepeatedBase.toLowerCase() !== cleanSeason.toLowerCase()) fragments.push(withoutRepeatedBase);
    if (strippedSeasonNumber && strippedSeasonNumber.toLowerCase() !== cleanSeason.toLowerCase()) fragments.push(strippedSeasonNumber);

    return [...new Set(fragments.map(fragment => fragment.replace(/\s+/g, ' ').trim()).filter(Boolean))];
}

function isMeaningfulStandaloneSeasonFragment(fragment, baseTitle = "") {
    const cleanFragment = sanitizeTitle(fragment);
    const cleanBase = sanitizeTitle(baseTitle);
    if (!cleanFragment) return false;

    const normalizedFragment = normalizeTitleForComparison(cleanFragment);
    const normalizedBase = normalizeTitleForComparison(cleanBase);
    if (normalizedFragment && normalizedBase && normalizedFragment === normalizedBase) return false;
    if (normalizedFragment && normalizedBase && normalizedFragment.includes(normalizedBase)) return true;

    if (cleanFragment.length < 4) return false;
    if (/^(season\s+\d+|s\d+|part\s+\d+|cour\s+\d+|arc\s+\d+|\d+(?:st|nd|rd|th)?\s+(?:season|part|cour|arc)|part\s+[ivx]+|cour\s+[ivx]+|arc\s+[ivx]+)$/i.test(cleanFragment)) {
        return false;
    }

    const reduced = cleanFragment
        .toLowerCase()
        .replace(/\b(the|a|an|final|season|part|cour|arc|chapter|stage|series)\b/gi, ' ')
        .replace(/\b\d+\b/g, ' ')
        .replace(/\b[ivx]+\b/gi, ' ')
        .replace(/[^a-z]+/g, ' ')
        .trim();

    return reduced.length >= 3;
}

function generateSearchQueries(seriesTitle, seasonTitle, seasonNum) {
    let queries = [];
    const base = sanitizeTitle(seriesTitle);
    let sTitleClean = sanitizeTitle(seasonTitle);

    const lowerSeasonTitle = sTitleClean.toLowerCase();
    const isOva = lowerSeasonTitle.includes("ova") || lowerSeasonTitle.includes("oad");
    const isFragmented = lowerSeasonTitle.includes("part") || lowerSeasonTitle.includes("cour") || lowerSeasonTitle.includes("arc");

    let realSeasonNum = seasonNum;
    const seasonMatch = lowerSeasonTitle.match(/season\s+(\d+)/);
    if (seasonMatch) realSeasonNum = parseInt(seasonMatch[1]);

    if (isOva) {
        queries.push(`${base} OVA`);
        queries.push(`${base} OAD`);
    } else {
        const subtitleFragments = buildSeasonSubtitleFragments(base, sTitleClean);
        queries.push(...subtitleFragments.filter(fragment => isMeaningfulStandaloneSeasonFragment(fragment, base)));

        if (realSeasonNum > 1 && !isFragmented) {
            queries.push(`${base} Season ${realSeasonNum}`);
            queries.push(`${base} ${realSeasonNum}`);
        }

        if (subtitleFragments.length > 0) {
            for (const fragment of subtitleFragments) {
                const normalizedFragment = normalizeTitleForComparison(fragment);
                const normalizedBase = normalizeTitleForComparison(base);
                if (normalizedFragment && normalizedBase && !normalizedFragment.includes(normalizedBase)) {
                    queries.push(`${base} ${fragment}`);
                }
            }
        }
    }

    queries.push(base);
    return [...new Set(queries.map(q => q.replace(/\s+/g, ' ').trim()).filter(q => q.length > 0 && q.toLowerCase() !== "season"))];
}

function extractWatchProgress(item, meta) {
    const epStr = (meta.episode || meta.episode_number || "").toString().toLowerCase();
    const epTitleStr = (item.panel?.title || "").toLowerCase();
    const isSpecial = epStr.includes('sp')
        || epStr.includes('ova')
        || epStr.includes('oad')
        || epStr.includes('.')
        || epTitleStr.includes('recap')
        || isCrunchyrollSpecialMeta(meta, item);

    const parseEpisodeField = (value) => {
        if (value === null || value === undefined || String(value).trim() === '') return null;
        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : null;
    };

    const seq = parseEpisodeField(meta?.sequence_number);
    const epNum = parseEpisodeField(meta?.episode_number) ?? parseEpisodeField(meta?.episode);

    let absEps = 1;
    let relEps = 1;

    if (seq !== null && seq > 0 && epNum !== null && epNum > 0) {
        if (seq !== epNum) {
            absEps = Math.max(seq, epNum);
            relEps = Math.min(seq, epNum);
        } else {
            absEps = seq;
            relEps = seq;
        }
    } else if (seq !== null && seq > 0) {
        absEps = seq;
        relEps = seq;
    } else if (epNum !== null && epNum > 0) {
        absEps = epNum;
        relEps = epNum;
    }

    const playhead = item.playhead || 0;
    const isNew = item.new || false;
    const fullyWatched = item.fully_watched || false;
    const neverWatched = item.never_watched || false;
    const durationSec = meta.duration_ms ? Math.floor(meta.duration_ms / 1000) : 0;

    let isCompleted = fullyWatched || (durationSec > 0 && playhead > (durationSec * 0.8));
    let watchedAbs = isCompleted ? absEps : Math.max(0, absEps - 1);
    let watchedRel = isCompleted ? relEps : Math.max(0, relEps - 1);

    let status = 'watching';
    if (playhead === 0 && isNew) {
        watchedAbs = Math.max(0, absEps - 1);
        watchedRel = Math.max(0, relEps - 1);
        isCompleted = false;
        status = watchedAbs === 0 ? 'plan_to_watch' : 'watching';
    } else if (isCompleted) status = 'completed';
    else if (neverWatched || (absEps <= 1 && playhead === 0)) {
        if (absEps > 1 || relEps > 1) {
            watchedAbs = Math.max(0, absEps - 1);
            watchedRel = Math.max(0, relEps - 1);
            status = 'watching';
        } else {
            watchedAbs = 0;
            watchedRel = 0;
            status = 'plan_to_watch';
        }
    }

    let activeAbs = (playhead > 0 || isCompleted) ? absEps : Math.max(0, absEps - 1);
    let activeRel = (playhead > 0 || isCompleted) ? relEps : Math.max(0, relEps - 1);
    if (status === 'plan_to_watch') {
        activeAbs = watchedAbs;
        activeRel = watchedRel;
    }

    return { watchedAbs, watchedRel, currentAbs: activeAbs, currentRel: activeRel, status, playhead, durationSec, isSpecial, rawEpStr: epStr };
}

function getCrunchyrollItemMeta(item) {
    return item?.panel?.episode_metadata || item?.episode_metadata || {};
}

function getCrunchyrollHistoryTime(item) {
    const parsed = Date.parse(item?.date_played || item?.updated_at || item?.last_modified || 0);
    return Number.isFinite(parsed) ? parsed : 0;
}

function getCrunchyrollBaseId(item, meta) {
    return meta?.series_id || item?.parent_id || meta?.series_title || item?.panel?.title || "Unknown";
}

function getCrunchyrollUniqueKey(item) {
    const meta = getCrunchyrollItemMeta(item);
    const baseId = getCrunchyrollBaseId(item, meta);
    const seasonNum = getCrunchyrollSeasonNumber(meta);
    return `${baseId}_S${seasonNum}`;
}

function getCrunchyrollHistoryPreKey(item) {
    const meta = getCrunchyrollItemMeta(item);
    if (meta && (meta.series_id || meta.series_title)) return getCrunchyrollUniqueKey(item);
    return item?.id ? `episode:${item.id}` : (item?.parent_id ? `parent:${item.parent_id}` : null);
}

function chooseLatestCrunchyrollHistoryItem(existing, candidate) {
    if (!existing) return candidate;
    const existingTime = getCrunchyrollHistoryTime(existing);
    const candidateTime = getCrunchyrollHistoryTime(candidate);
    if (candidateTime !== existingTime) return candidateTime > existingTime ? candidate : existing;

    const existingEpisode = parseCrunchyrollEpisodeNumber(getCrunchyrollItemMeta(existing)) || 0;
    const candidateEpisode = parseCrunchyrollEpisodeNumber(getCrunchyrollItemMeta(candidate)) || 0;
    return candidateEpisode >= existingEpisode ? candidate : existing;
}

async function hydrateCrunchyrollHistoryItem(item) {
    const meta = getCrunchyrollItemMeta(item);
    if (meta && (meta.series_id || meta.series_title)) return item;
    if (!item?.id) return item;

    try {
        const panel = await fetchEpisodeMetadata(item.id);
        if (panel && panel.episode_metadata) {
            return { ...item, panel };
        }
    } catch (error) {
        console.warn("[Watch History] Could not hydrate history item:", item.id, error);
    }

    return item;
}

async function hydrateCrunchyrollWatchlistItem(item) {
    const meta = getCrunchyrollItemMeta(item);
    const hasUsefulMeta = Boolean(meta && (meta.series_id || meta.series_title));
    const hasEpisodeTitle = Boolean(item?.panel?.title || item?.title);
    if (hasUsefulMeta && hasEpisodeTitle) return item;
    if (!item?.id) return item;

    try {
        const panel = await fetchEpisodeMetadata(item.id);
        if (panel && panel.episode_metadata) {
            return { ...item, panel, title: item.title || panel.title || "" };
        }
    } catch (error) {
        console.warn("[Watchlist] Could not hydrate watchlist item:", item.id, error);
    }

    return item;
}

async function prepareCrunchyrollSyncItems(rawList, target) {
    const limitedList = Array.isArray(rawList) ? rawList.slice(0, 100) : [];

    if (target !== 'History') {
        const uniqueSeriesMap = new Map();
        for (let item of limitedList) {
            const meta = getCrunchyrollItemMeta(item);
            const baseId = getCrunchyrollBaseId(item, meta);
            const uniqueKey = `${baseId}_S${getCrunchyrollSeasonNumber(meta)}`;

            if (!uniqueSeriesMap.has(uniqueKey)) uniqueSeriesMap.set(uniqueKey, item);
        }
        const hydratedItems = [];
        for (const item of uniqueSeriesMap.values()) {
            const hydrated = await hydrateCrunchyrollWatchlistItem(item);
            hydratedItems.push(hydrated);
            if (hydrated !== item) await sleep(40);
        }
        return hydratedItems;
    }

    const sortedHistory = limitedList
        .slice()
        .sort((a, b) => getCrunchyrollHistoryTime(b) - getCrunchyrollHistoryTime(a));

    const preHydrationMap = new Map();
    for (const item of sortedHistory) {
        const key = getCrunchyrollHistoryPreKey(item);
        if (key && !preHydrationMap.has(key)) preHydrationMap.set(key, item);
    }

    const hydratedItems = [];
    for (const item of preHydrationMap.values()) {
        const hydrated = await hydrateCrunchyrollHistoryItem(item);
        hydratedItems.push(hydrated);
        if (hydrated !== item) await sleep(40);
    }

    const latestBySeason = new Map();
    for (const item of hydratedItems) {
        const meta = getCrunchyrollItemMeta(item);
        if (!meta || (!meta.series_id && !meta.series_title && !item.parent_id)) continue;

        const uniqueKey = getCrunchyrollUniqueKey(item);
        const existing = latestBySeason.get(uniqueKey);
        latestBySeason.set(uniqueKey, chooseLatestCrunchyrollHistoryItem(existing, item));
    }

    return Array.from(latestBySeason.values())
        .sort((a, b) => getCrunchyrollHistoryTime(b) - getCrunchyrollHistoryTime(a));
}

function buildCrunchyrollQueueTask(item, target) {
    const meta = getCrunchyrollItemMeta(item);
    if (!meta || (!meta.series_id && !meta.series_title && !item.parent_id)) return null;

    const rawSeries = meta.series_title || item.panel?.title || "Unknown";
    const crYear = meta.episode_air_date ? parseInt(meta.episode_air_date.substring(0,4)) : 0;
    const sNum = getCrunchyrollSeasonNumber(meta);
    const epTitle = item.panel?.title || item.title || "";
    const baseId = getCrunchyrollBaseId(item, meta);
    const uniqueKey = `${baseId}_S${sNum}`;
    const progress = extractWatchProgress(item, meta);
    const rawCrSeriesId = meta.series_id || item.parent_id || null;
    const crLatestEpisode = parseCrunchyrollEpisodeNumber(meta);

    return {
        series_id: uniqueKey,
        rawSeriesId: rawCrSeriesId,
        seasonId: meta.season_id,
        rawSeries: rawSeries,
        seasonTitle: meta.season_title || "",
        seasonNum: sNum,
        episodeTitle: epTitle,
        searchQueries: generateSearchQueries(rawSeries, meta.season_title || "", sNum),
        year: crYear,
        progress,
        crLatestEpisode,
        crLatestPublicAt: item.last_public || meta.premium_available_date || item.episode_metadata?.premium_available_date || null,
        source: target,
        historyDate: item.date_played || null
    };
}

function getDebugMediaTitle(media) {
    return media?.title?.english || media?.title?.romaji || media?.title || "Untitled";
}

function logAniListMatchDebug(stage, payload = {}) {
    if (!DEBUG_ANILIST_MATCHING) return;
}

function normalizeTitleForComparison(value) {
    return sanitizeTitle(value || "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "");
}

function isLikelySequelMarkerTitle(title = "") {
    return /\bx\s*2\b|\bx2\b|\bseason\s*[2-9]\b|\bpart\s*[2-9]\b|\b2nd\b|\b3rd\b|\b4th\b|\b5th\b|\bsecond\s+arc\b|\bthird\s+arc\b|\bshou\b|\bten\b|\bketsu\b/i.test(title);
}

function looksLikeClearlyWrongSpecialPool(candidates, crTotalEps = null, seasonTitle = "") {
    const targetTotal = Number(crTotalEps);
    if (!Array.isArray(candidates) || candidates.length === 0 || !Number.isFinite(targetTotal) || targetTotal < 8) return false;
    if (/\bova\b|\boad\b|\bspecial\b|\bmovie\b|\bfilm\b/i.test(String(seasonTitle || ''))) return false;

    return candidates.every((candidate) => {
        const format = String(candidate?.format || '').toUpperCase();
        const episodes = Number(candidate?.episodes || 0);
        const isAiring = candidate.status === "RELEASING" || candidate.status === "Currently Airing" || candidate.airing;
        if (isAiring) return false;
        const specialLike = format === 'OVA' || format === 'MOVIE' || format === 'SPECIAL';
        const tinyRuntimeBucket = episodes > 0 && episodes <= Math.max(4, Math.floor(targetTotal / 2));
        return specialLike && tinyRuntimeBucket;
    });
}

function executeSmartSort(candidates, targetYear, progress, sq = "", baseSq = "", sTitleClean = "", targetCrTotalEps = null, seasonNum = 1) {
    return candidates.sort((a, b) => {
        let aTitleEn = (a.title?.english || "").toLowerCase();
        let aTitleRo = (a.title?.romaji || "").toLowerCase();
        let bTitleEn = (b.title?.english || "").toLowerCase();
        let bTitleRo = (b.title?.romaji || "").toLowerCase();
        const aFuseScore = Number.isFinite(Number(a.__fuseScore)) ? Number(a.__fuseScore) : null;
        const bFuseScore = Number.isFinite(Number(b.__fuseScore)) ? Number(b.__fuseScore) : null;

        // 0. SPECIFIC SUBTITLE MATCH PRIORITY
        if (sTitleClean) {
            let sCleanLower = sTitleClean.toLowerCase();
            let aHasSpecificId = (aTitleEn.includes(sCleanLower) || aTitleRo.includes(sCleanLower)) ? 0 : 1;
            let bHasSpecificId = (bTitleEn.includes(sCleanLower) || bTitleRo.includes(sCleanLower)) ? 0 : 1;
            if (aHasSpecificId !== bHasSpecificId) return aHasSpecificId - bHasSpecificId;
        }
        // 0.2 UNAIRED PENALTY
        let aIsUpcoming = (a.status === "NOT_YET_RELEASED") ? 1 : 0;
        let bIsUpcoming = (b.status === "NOT_YET_RELEASED") ? 1 : 0;
        if (aIsUpcoming !== bIsUpcoming) return aIsUpcoming - bIsUpcoming;

        // 0.5 EXACT EPISODE COUNT MATCH (CR Meta)
        if (targetCrTotalEps && targetCrTotalEps > 0) {
            const aIsAiring = a.status === "RELEASING" || a.status === "Currently Airing" || a.airing;
            const bIsAiring = b.status === "RELEASING" || b.status === "Currently Airing" || b.airing;

            let aEpsMatch = (!aIsAiring && a.episodes === targetCrTotalEps) ? 0 : (aIsAiring ? 999 : Math.abs((a.episodes || 0) - targetCrTotalEps));
            let bEpsMatch = (!bIsAiring && b.episodes === targetCrTotalEps) ? 0 : (bIsAiring ? 999 : Math.abs((b.episodes || 0) - targetCrTotalEps));

            if (aEpsMatch === 0 && bEpsMatch !== 0) return -1;
            if (bEpsMatch === 0 && aEpsMatch !== 0) return 1;
            if (aEpsMatch !== bEpsMatch) return aEpsMatch - bEpsMatch;

            let crImpliesFullSeason = (targetCrTotalEps > 3);
            let aIsShortOva = (a.format === "OVA" || a.format === "MOVIE" || a.format === "SPECIAL") && (a.episodes <= 3);
            let bIsShortOva = (b.format === "OVA" || b.format === "MOVIE" || b.format === "SPECIAL") && (b.episodes <= 3);

            if (crImpliesFullSeason && aIsShortOva !== bIsShortOva) return aIsShortOva - bIsShortOva;
        }

        // 0.8 STRICT ANTI-SEQUEL PENALTY
        if (seasonNum === 1) {
            let aIsSequel = (isLikelySequelMarkerTitle(aTitleEn) || isLikelySequelMarkerTitle(aTitleRo)) ? 1 : 0;
            let bIsSequel = (isLikelySequelMarkerTitle(bTitleEn) || isLikelySequelMarkerTitle(bTitleRo)) ? 1 : 0;
            if (aIsSequel !== bIsSequel) return aIsSequel - bIsSequel;

            const normalizedBase = normalizeTitleForComparison(baseSq);
            if (normalizedBase) {
                const aExactBase = (normalizeTitleForComparison(a.title?.english) === normalizedBase || normalizeTitleForComparison(a.title?.romaji) === normalizedBase) ? 0 : 1;
                const bExactBase = (normalizeTitleForComparison(b.title?.english) === normalizedBase || normalizeTitleForComparison(b.title?.romaji) === normalizedBase) ? 0 : 1;
                if (aExactBase !== bExactBase) return aExactBase - bExactBase;
            }
        }

        // 0.9 FUSE CONFIDENCE
        if (aFuseScore !== null && bFuseScore !== null) {
            const fuseGap = Math.abs(aFuseScore - bFuseScore);
            if (fuseGap > 0.00005) return aFuseScore - bFuseScore;
        }

        let aEps = a.episodes || a.total_eps || 999;
        let bEps = b.episodes || b.total_eps || 999;
        let wRel = progress.watchedRel; let wAbs = progress.watchedAbs;

        // 2. VALID EPISODE COUNT
        let aValid = (aEps >= wRel || aEps >= wAbs) ? 0 : 1;
        let bValid = (bEps >= wRel || bEps >= wAbs) ? 0 : 1;
        if (aValid !== bValid) return aValid - bValid;

        // 3. FORMAT
        let aIsMovieOva = (a.format === "MOVIE" || a.format === "OVA" || a.format === "SPECIAL") ? 1 : 0;
        let bIsMovieOva = (b.format === "MOVIE" || b.format === "OVA" || b.format === "SPECIAL") ? 1 : 0;

        if (wAbs > 3 || wRel > 3) {
            if (aIsMovieOva !== bIsMovieOva) return aIsMovieOva - bIsMovieOva;
        }

        let aIsTV = (a.format === "TV" || a.type === "TV" || a.format === "TV_SHORT" || a.format === "ONA") ? 0 : 1;
        let bIsTV = (b.format === "TV" || b.type === "TV" || b.format === "TV_SHORT" || b.format === "ONA") ? 0 : 1;
        if (aIsTV !== bIsTV) return aIsTV - bIsTV;

        // 4. YEAR DIFFERENCE
        let aYear = (a.startDate?.year || a.aired?.prop?.from?.year) || 0;
        let bYear = (b.startDate?.year || b.aired?.prop?.from?.year) || 0;
        let aDiff = aYear ? Math.abs(aYear - targetYear) : 99;
        let bDiff = bYear ? Math.abs(bYear - targetYear) : 99;
        if (aDiff !== bDiff) return aDiff - bDiff;

        return 0;
    });
}
async function fetchFromAnilist(searchTerm, targetYear, progress, returnTop10 = false, baseTitle = "", sTitleClean = "", crTotalEps = null) {
    const limit = returnTop10 ? 15 : 15;
    const query = `query ($search: String) { Page(page: 1, perPage: ${limit}) { media(search: $search, type: ANIME) { id idMal format startDate { year } title { romaji english } episodes status averageScore popularity description(asHtml:false) coverImage { medium large extraLarge } nextAiringEpisode { episode airingAt } } } }`;

    let data = await executeAniListQuery(query, { search: searchTerm });
    let mediaList = data.data?.Page?.media || [];
    logAniListMatchDebug("AniList raw search", {
        searchTerm,
        targetYear,
        progress,
        baseTitle,
        sTitleClean,
        crTotalEps,
        totalCandidates: mediaList.length,
        candidates: mediaList.map((media) => ({
            id: media.id,
            mal_id: media.idMal,
            title: getDebugMediaTitle(media),
            format: media.format,
            episodes: media.episodes,
            status: media.status,
            year: media.startDate?.year || null
        }))
    });

    if (returnTop10) return mediaList;
    if (mediaList.length === 0) return null;

    // FUSE.JS FUZZY MATCHING
    const fuseOptions = {
        includeScore: true,
        threshold: 0.45,
        keys: [
            { name: 'title.english', weight: 1.0 },
            { name: 'title.romaji', weight: 0.8 }
        ]
    };

    const fuse = new Fuse(mediaList, fuseOptions);
    const fuzzyResults = fuse.search(baseTitle);
    logAniListMatchDebug("Fuse results", {
        searchTerm,
        baseTitle,
        threshold: fuseOptions.threshold,
        results: fuzzyResults.map((result) => ({
            score: result.score,
            id: result.item?.id,
            mal_id: result.item?.idMal,
            title: getDebugMediaTitle(result.item),
            format: result.item?.format,
            episodes: result.item?.episodes,
            status: result.item?.status,
            year: result.item?.startDate?.year || null
        }))
    });

    let candidates = fuzzyResults.map((result, index) => ({
        ...result.item,
        __fuseScore: result.score,
        __fuseRank: index
    }));
    if (candidates.length === 0) {
        candidates = mediaList.map((media, index) => ({
            ...media,
            __fuseScore: 1,
            __fuseRank: index
        }));
    } // Fallback if Fuse filters everything
    logAniListMatchDebug("Post-Fuse candidate pool", {
        searchTerm,
        usedFallbackPool: fuzzyResults.length === 0,
        candidates: candidates.map((media) => ({
            id: media.id,
            mal_id: media.idMal,
            title: getDebugMediaTitle(media),
            format: media.format,
            episodes: media.episodes,
            status: media.status,
            year: media.startDate?.year || null
        }))
    });

    if (looksLikeClearlyWrongSpecialPool(candidates, crTotalEps, sTitleClean || searchTerm)) {
        logAniListMatchDebug("Rejected tiny special-only pool", {
            searchTerm,
            crTotalEps,
            seasonTitle: sTitleClean,
            candidates: candidates.map((media) => ({
                id: media.id,
                mal_id: media.idMal,
                title: getDebugMediaTitle(media),
                format: media.format,
                episodes: media.episodes
            }))
        });
        return [];
    }

    return candidates;
}

function buildAnimeDataFromAniListMedia(media, rawSeriesId = null, seasonNum = null, extra = {}) {
    let currentAvailable = media.episodes || 0;
    let nextTime = null;
    if (media.status === "RELEASING" && media.nextAiringEpisode) {
        currentAvailable = media.nextAiringEpisode.episode - 1;
        nextTime = media.nextAiringEpisode.airingAt;
    }

    const animeData = {
        anilist_id: media.id,
        mal_id: media.idMal,
        title: media.title?.english || media.title?.romaji,
        total_eps: media.episodes,
        available_eps: currentAvailable,
        next_airing_time: nextTime,
        status: media.status,
        score: media.averageScore,
        popularity: media.popularity,
        description: media.description,
        cover: media.coverImage?.medium || media.coverImage?.large || media.coverImage?.extraLarge,
        coverLg: media.coverImage?.extraLarge || media.coverImage?.large || media.coverImage?.medium,
        source: "AniList",
        cr_series_id: rawSeriesId || null,
        cr_season_sequence: seasonNum || null,
        ...extra
    };

    finalizeCompletedReleaseState(animeData);

    if (currentAvailable > 0 && nextTime) {
        updateReleaseTiming(animeData, 'japanese', currentAvailable, nextTime - DEFAULT_RELEASE_INTERVAL_SECONDS, nextTime);
    }

    return animeData;
}

function getMediaTitleText(media) {
    return `${media?.title?.english || ''} ${media?.title?.romaji || ''}`.toLowerCase();
}

function getPartRoman(partIndex) {
    return { 2: 'ii', 3: 'iii', 4: 'iv', 5: 'v' }[partIndex] || String(partIndex);
}

function titleHasPartIndex(title, partIndex) {
    const roman = getPartRoman(partIndex);
    return new RegExp(`\\bpart\\s*${partIndex}\\b|\\bpart\\s*${roman}\\b|\\b${partIndex}(?:nd|rd|th)?\\s*(?:part|cour)\\b`, 'i').test(title);
}

function buildCombinedSeasonPartQueries(rawSeries, seasonTitle, seasonNum, partIndex) {
    const base = sanitizeTitle(rawSeries);
    const cleanSeason = sanitizeTitle(seasonTitle);
    const cleanedSeasonWithoutPart = cleanSeason.replace(/\bpart\s*\d+\b/gi, '').replace(/\b\d+(?:nd|rd|th)?\s*part\b/gi, '').trim();
    const queries = [];

    if (base && seasonNum) {
        queries.push(`${base} Season ${seasonNum} Part ${partIndex}`);
        queries.push(`${base} ${seasonNum} Part ${partIndex}`);
    }
    if (base && cleanedSeasonWithoutPart && cleanedSeasonWithoutPart.toLowerCase() !== base.toLowerCase()) {
        queries.push(`${base} ${cleanedSeasonWithoutPart} Part ${partIndex}`);
    }
    if (base) {
        queries.push(`${base} Part ${partIndex}`);
        queries.push(`${base} Part ${getPartRoman(partIndex).toUpperCase()}`);
    }

    return [...new Set(queries.map(q => q.replace(/\s+/g, ' ').trim()).filter(Boolean))];
}

function scoreCombinedPartCandidate(media, baseAnimeData, baseSq, seasonNum, partIndex, partEps, crYear) {
    if (!media) return -9999;
    if (baseAnimeData?.anilist_id && Number(media.id) === Number(baseAnimeData.anilist_id)) return -9999;
    if (baseAnimeData?.mal_id && media.idMal && Number(media.idMal) === Number(baseAnimeData.mal_id)) return -9999;

    const title = getMediaTitleText(media);
    const baseWords = baseSq.toLowerCase().split(/\s+/).filter(word => word.length > 2);
    let score = 0;

    const hasPartMarker = titleHasPartIndex(title, partIndex);
    if (hasPartMarker) score += 90;
    else score -= 80;
    if (seasonNum && new RegExp(`\\bseason\\s*${seasonNum}\\b|\\b${seasonNum}(?:nd|rd|th)?\\s*season\\b`, 'i').test(title)) score += 25;
    if (baseWords.length > 0) {
        const matchedWords = baseWords.filter(word => title.includes(word)).length;
        score += Math.min(25, matchedWords * 5);
    }

    const mediaEpisodes = Number(media.episodes);
    if (Number.isFinite(mediaEpisodes) && mediaEpisodes > 0) {
        score += partEps <= mediaEpisodes ? 45 : -120;
    } else {
        score += 5;
    }

    if (media.status === "NOT_YET_RELEASED" && partEps > 0) score -= 100;
    if (["OVA", "MOVIE", "SPECIAL"].includes(media.format)) score -= 35;
    if (["TV", "TV_SHORT", "ONA"].includes(media.format)) score += 15;

    const mediaYear = Number(media.startDate?.year || 0);
    if (mediaYear && crYear) {
        const diff = Math.abs(mediaYear - crYear);
        if (diff <= 1) score += 15;
        else if (diff <= 3) score += 5;
        else score -= Math.min(40, diff * 4);
    }

    return score;
}

async function findCombinedSeasonPartCandidate(rawSeries, seasonTitle, seasonNum, crYear, partIndex, partEps, baseAnimeData) {
    const baseSq = sanitizeTitle(rawSeries);
    const queries = buildCombinedSeasonPartQueries(rawSeries, seasonTitle, seasonNum, partIndex);
    let best = null;
    let bestScore = -9999;

    for (const query of queries) {
        try {
            const candidates = await fetchFromAnilist(query, crYear, { watchedAbs: partEps, watchedRel: partEps }, false, query, "", null);
            if (!candidates || candidates.length === 0) continue;

            for (const candidate of candidates) {
                const score = scoreCombinedPartCandidate(candidate, baseAnimeData, baseSq, seasonNum, partIndex, partEps, crYear);
                if (score > bestScore) {
                    best = candidate;
                    bestScore = score;
                }
            }
        } catch (e) { }
    }

    return best && bestScore >= 35 ? best : null;
}

async function ensureCachedEntryAniListId(entry, key) {
    if (!entry || entry.anilist_id || !entry.mal_id) return entry;

    try {
        const q = `query ($id: Int) { Media(idMal: $id, type: ANIME) { id } }`;
        const data = await executeAniListQuery(q, { id: parseInt(entry.mal_id, 10) });
        if (data.data?.Media?.id) {
            entry.anilist_id = data.data.Media.id;
            if (key && syncMemory[key]) {
                syncMemory[key] = entry;
                chrome.storage.local.set({ syncMemory: syncMemory });
            }
        }
    } catch (e) { }

    return entry;
}

function findOffsetBackedCrunchyrollEntry(baseUniqueKey, rawSeriesId, seasonNum, absEps, rawSeries = "", seasonId = null) {
    const absoluteEpisode = Number(absEps);
    if (!Number.isFinite(absoluteEpisode) || absoluteEpisode <= 0) return null;
    const cleanRawSeries = sanitizeTitle(rawSeries).toLowerCase();

    let bestMatch = null;
    let bestScore = -Infinity;

    for (const [seriesId, entry] of Object.entries(syncMemory || {})) {
        if (!entry || isHiddenEntry(entry)) continue;

        const sameBaseKey = seriesId === baseUniqueKey || entry.cr_base_unique_key === baseUniqueKey;
        const sameSeries = rawSeriesId && entry.cr_series_id === rawSeriesId;
        const sameSeasonId = seasonId && entry.cr_season_id && String(entry.cr_season_id) === String(seasonId);
        const entryTitleCandidates = [
            entry.cr_series_title,
            entry.cr_season_title,
            entry.title
        ].filter(Boolean).map((title) => sanitizeTitle(title).toLowerCase());
        const titleMatches = cleanRawSeries && entryTitleCandidates.some((title) => {
            return title === cleanRawSeries || title.includes(cleanRawSeries) || cleanRawSeries.includes(title);
        });
        const entrySeason = Number(entry.cr_season_sequence);
        const taskSeason = Number(seasonNum);
        const seasonMatches = !Number.isFinite(entrySeason) || !Number.isFinite(taskSeason) || entrySeason === taskSeason;
        const hasExplicitSeasonMismatch = Number.isFinite(entrySeason) && Number.isFinite(taskSeason) && entrySeason !== taskSeason;
        const taskNeedsSeasonIdentity = Number.isFinite(taskSeason) && taskSeason > 1;
        if (hasExplicitSeasonMismatch && !sameBaseKey && !sameSeasonId) continue;
        if (taskNeedsSeasonIdentity && !sameBaseKey && !sameSeasonId && (!Number.isFinite(entrySeason) || entrySeason !== taskSeason)) continue;
        if (!sameBaseKey && !sameSeasonId && !sameSeries && !titleMatches) continue;

        const offset = Number(entry.offset);
        if (!Number.isFinite(offset)) continue;

        const localEpisode = absoluteEpisode - offset;
        if (!Number.isFinite(localEpisode) || localEpisode < 0) continue;

        const totalEpisodes = Number(entry.total_eps);
        if (Number.isFinite(totalEpisodes) && totalEpisodes > 0 && localEpisode > totalEpisodes) continue;

        const offsetDistance = Math.abs(absoluteEpisode - offset);
        const score = (sameBaseKey ? 1000 : 0)
            + (sameSeries ? 500 : 0)
            + (sameSeasonId ? 650 : 0)
            + (titleMatches ? 120 : 0)
            + (seasonMatches ? 250 : 0)
            + (entry.cr_combined_part ? 80 : 0)
            + (entry.status === 'watching' ? 30 : 0)
            + (Number.isFinite(totalEpisodes) && totalEpisodes > 0 ? 20 : 0)
            + offset
            - (offsetDistance * 0.01);

        if (score <= bestScore) continue;
        bestScore = score;
        bestMatch = {
            animeData: {
                ...entry,
                cr_series_id: entry.cr_series_id || rawSeriesId || null,
                cr_season_sequence: entry.cr_season_sequence || seasonNum || null,
                cr_base_unique_key: entry.cr_base_unique_key || baseUniqueKey,
                offset
            },
            seriesId,
            activeEps: Math.max(0, localEpisode),
            isSplinter: false
        };
    }

    return bestMatch;
}

function findCrunchyrollIdentityEntry(baseUniqueKey, rawSeriesId, seasonNum, progress = {}, rawSeries = "", seasonId = null) {
    const taskSeason = Number(seasonNum);
    const taskSeasonId = seasonId || progress?.seasonId || null;
    const watchedEpisodeCandidates = [
        progress?.watchedAbs,
        progress?.currentAbs,
        progress?.latestAbs,
        progress?.cr_eps
    ].map(Number).filter((value) => Number.isFinite(value) && value >= 0);
    const identityEpisodeCandidates = [
        ...watchedEpisodeCandidates,
        progress?.crLatestEpisode
    ].map(Number).filter((value) => Number.isFinite(value) && value >= 0);
    const relativeEpisode = Number(progress?.watchedRel);
    const cleanRawSeries = sanitizeTitle(rawSeries).toLowerCase();

    let bestMatch = null;
    let bestScore = -Infinity;

    for (const [seriesId, entry] of Object.entries(syncMemory || {})) {
        if (!entry || isHiddenEntry(entry)) continue;

        const sameBaseKey = seriesId === baseUniqueKey || entry.cr_base_unique_key === baseUniqueKey;
        const sameSeries = rawSeriesId && entry.cr_series_id === rawSeriesId;
        const sameSeasonId = taskSeasonId && entry.cr_season_id && String(entry.cr_season_id) === String(taskSeasonId);
        const entrySeason = Number(entry.cr_season_sequence);
        const sameSeason = Number.isFinite(entrySeason) && Number.isFinite(taskSeason) && entrySeason === taskSeason;
        if (!sameBaseKey && !sameSeasonId && (!sameSeries || !sameSeason)) continue;

        const entryTitleCandidates = [
            entry.cr_series_title,
            entry.cr_season_title,
            entry.title
        ].filter(Boolean).map((title) => sanitizeTitle(title).toLowerCase());
        const titleMatches = cleanRawSeries && entryTitleCandidates.some((title) => {
            return title === cleanRawSeries || title.includes(cleanRawSeries) || cleanRawSeries.includes(title);
        });

        if (!sameBaseKey && !sameSeries && !titleMatches) continue;

        const offset = Number(entry.offset);
        let localEpisode = null;
        if (Number.isFinite(offset) && watchedEpisodeCandidates.length > 0) {
            const totalEpisodes = Number(entry.total_eps);
            const localCandidates = watchedEpisodeCandidates
                .map((absoluteEpisode) => absoluteEpisode <= offset ? absoluteEpisode : absoluteEpisode - offset)
                .filter((episode) => {
                    if (!Number.isFinite(episode) || episode < 0) return false;
                    return !Number.isFinite(totalEpisodes) || totalEpisodes <= 0 || episode <= totalEpisodes;
                });
            if (localCandidates.length > 0) {
                localEpisode = Math.max(...localCandidates);
            }
        }
        if (!Number.isFinite(localEpisode) && Number.isFinite(relativeEpisode)) {
            localEpisode = relativeEpisode;
        }
        if (!Number.isFinite(localEpisode) && Number.isFinite(offset) && identityEpisodeCandidates.length > 0) {
            const totalEpisodes = Number(entry.total_eps);
            const identityCandidates = identityEpisodeCandidates
                .map((absoluteEpisode) => absoluteEpisode <= offset ? absoluteEpisode : absoluteEpisode - offset)
                .filter((episode) => {
                    if (!Number.isFinite(episode) || episode < 0) return false;
                    return !Number.isFinite(totalEpisodes) || totalEpisodes <= 0 || episode <= totalEpisodes;
                });
            if (identityCandidates.length === 1) {
                localEpisode = identityCandidates[0];
            }
        }

        if (!Number.isFinite(localEpisode) || localEpisode < 0) continue;

        const totalEpisodes = Number(entry.total_eps);
        const hasValidOffset = Number.isFinite(Number(entry.offset));
        if (hasValidOffset && Number.isFinite(totalEpisodes) && totalEpisodes > 0 && localEpisode > totalEpisodes) continue;

        const score = (sameBaseKey ? 1000 : 0)
            + (sameSeries ? 500 : 0)
            + (sameSeasonId ? 650 : 0)
            + (sameSeason ? 350 : 0)
            + (titleMatches ? 120 : 0)
            + (Number.isFinite(offset) ? 80 : 0)
            + (entry.status === 'watching' ? 30 : 0);

        if (score <= bestScore) continue;
        bestScore = score;
        bestMatch = {
            animeData: {
                ...entry,
                cr_series_id: entry.cr_series_id || rawSeriesId || null,
                cr_season_sequence: entry.cr_season_sequence || seasonNum || null,
                cr_base_unique_key: entry.cr_base_unique_key || baseUniqueKey,
                offset: Number.isFinite(offset) ? offset : entry.offset
            },
            seriesId,
            activeEps: Math.max(0, localEpisode),
            isSplinter: false
        };
    }

    return bestMatch;
}

function findExistingCrunchyrollSeasonEntry(baseUniqueKey, rawSeriesId, seasonNum, seasonId, rawSeries = "") {
    const taskSeason = Number(seasonNum);
    const taskNeedsSeasonIdentity = Number.isFinite(taskSeason) && taskSeason > 1;
    const cleanRawSeries = sanitizeTitle(rawSeries).toLowerCase();

    for (const [seriesId, entry] of Object.entries(syncMemory || {})) {
        if (!entry || isHiddenEntry(entry) || entry.isError) continue;

        const sameBaseKey = seriesId === baseUniqueKey || entry.cr_base_unique_key === baseUniqueKey;
        const sameSeasonId = seasonId && entry.cr_season_id && String(entry.cr_season_id) === String(seasonId);
        const sameSeries = rawSeriesId && entry.cr_series_id === rawSeriesId;
        const entrySeason = Number(entry.cr_season_sequence);
        const sameSeason = Number.isFinite(entrySeason) && Number.isFinite(taskSeason) && entrySeason === taskSeason;
        if (sameBaseKey || sameSeasonId || (sameSeries && sameSeason)) {
            return { seriesId, entry };
        }

        if (taskNeedsSeasonIdentity) continue;
        if (!sameSeries || !cleanRawSeries) continue;
        const entryTitleCandidates = [
            entry.cr_series_title,
            entry.cr_season_title,
            entry.title
        ].filter(Boolean).map((title) => sanitizeTitle(title).toLowerCase());
        if (entryTitleCandidates.some((title) => title === cleanRawSeries || title.includes(cleanRawSeries) || cleanRawSeries.includes(title))) {
            return { seriesId, entry };
        }
    }

    return null;
}

async function resolveCombinedSeasonOverflow(baseUniqueKey, baseAnimeData, rawSeries, seasonTitle, seasonNum, crYear, absEps, rawSeriesId) {
    const baseTotal = Number(baseAnimeData?.total_eps);
    if (!Number.isFinite(baseTotal) || baseTotal <= 0 || absEps <= baseTotal) return null;

    let partEps = absEps - baseTotal;
    for (let partIndex = 2; partIndex <= 5; partIndex++) {
        const partKey = `${baseUniqueKey}_P${partIndex}`;
        let partAnimeData = syncMemory[partKey] || null;

        if (partAnimeData) {
            partAnimeData = await ensureCachedEntryAniListId(partAnimeData, partKey);
            if (Number.isFinite(Number(partAnimeData.offset))) {
                partEps = absEps - Number(partAnimeData.offset);
            }

            const partTotal = Number(partAnimeData.total_eps);
            if (Number.isFinite(partTotal) && partTotal > 0 && partEps > partTotal && partIndex < 5) {
                partEps -= partTotal;
                continue;
            }

            return {
                animeData: {
                    ...partAnimeData,
                    cr_series_id: partAnimeData.cr_series_id || rawSeriesId || baseAnimeData.cr_series_id || null,
                    cr_season_sequence: partAnimeData.cr_season_sequence || seasonNum || null,
                    cr_combined_part: partIndex,
                    cr_base_unique_key: baseUniqueKey,
                    offset: absEps - partEps
                },
                seriesId: partKey,
                activeEps: Math.max(0, partEps),
                isSplinter: false
            };
        }

        const candidate = await findCombinedSeasonPartCandidate(rawSeries, seasonTitle, seasonNum, crYear, partIndex, partEps, baseAnimeData);
        if (!candidate) return null;

        const partTotal = Number(candidate.episodes);
        if (Number.isFinite(partTotal) && partTotal > 0 && partEps > partTotal && partIndex < 5) {
            partEps -= partTotal;
            continue;
        }

        const animeData = buildAnimeDataFromAniListMedia(candidate, rawSeriesId || baseAnimeData.cr_series_id || null, seasonNum, {
            cr_combined_part: partIndex,
            cr_base_unique_key: baseUniqueKey,
            offset: absEps - partEps,
            cr_eps: absEps
        });

        return {
            animeData,
            seriesId: partKey,
            activeEps: Math.max(0, partEps),
            isSplinter: false
        };
    }

    return null;
}

function getSeasonLocalEpisodeCandidate(absEps, relEps, totalEps, crMetaData = null, seriesId = null, seasonNum = null) {
    const absoluteEpisode = Number(absEps);
    const relativeEpisode = Number(relEps);
    const totalEpisodes = Number(totalEps);
    const hasTotal = Number.isFinite(totalEpisodes) && totalEpisodes > 0;

    if (Number.isFinite(relativeEpisode) && relativeEpisode >= 0 && (!hasTotal || relativeEpisode <= totalEpisodes)) {
        return {
            episode: relativeEpisode,
            offset: Number.isFinite(absoluteEpisode) ? absoluteEpisode - relativeEpisode : null,
            source: 'relative'
        };
    }

    if (Number.isFinite(absoluteEpisode) && seriesId && Number.isFinite(Number(seasonNum)) && Number(seasonNum) > 1) {
        const prevSeasonNum = Number(seasonNum) - 1;
        let prevEntry = null;
        for (const [key, entry] of Object.entries(syncMemory || {})) {
            if (entry && entry.cr_series_id === seriesId && Number(entry.cr_season_sequence) === prevSeasonNum) {
                prevEntry = entry;
                break;
            }
        }
        if (prevEntry && Number.isFinite(Number(prevEntry.offset)) && Number.isFinite(Number(prevEntry.eps))) {
            const successionOffset = Number(prevEntry.offset) + Number(prevEntry.eps);
            const localEpisode = absoluteEpisode - successionOffset;
            if (Number.isFinite(localEpisode) && localEpisode >= 0 && (!hasTotal || localEpisode <= totalEpisodes)) {
                return {
                    episode: localEpisode,
                    offset: successionOffset,
                    source: 'succession'
                };
            }
        }
    }

    const cmsOffset = Number(crMetaData?.calculated_offset);
    if (Number.isFinite(absoluteEpisode) && Number.isFinite(cmsOffset)) {
        const localEpisode = absoluteEpisode - cmsOffset;
        if (Number.isFinite(localEpisode) && localEpisode >= 0 && (!hasTotal || localEpisode <= totalEpisodes)) {
            return {
                episode: localEpisode,
                offset: cmsOffset,
                source: 'cms'
            };
        }
    }

    if (Number.isFinite(absoluteEpisode) && Number.isFinite(cmsOffset)) {
        const diff = Math.abs(absoluteEpisode - cmsOffset);
        if (diff <= 3) {
            const adjustedOffset = Math.max(0, absoluteEpisode - 1);
            return {
                episode: absoluteEpisode - adjustedOffset,
                offset: adjustedOffset,
                source: 'cms-fuzzy'
            };
        }
    }

    return null;
}

function specialTitleMatches(episodeTitle, candidateTitle, rawSeries = '') {
    const titleTokens = getUsefulTitleTokens(episodeTitle, rawSeries);
    if (titleTokens.length === 0) return false;

    const candidateText = normalizeWatchOrderText(candidateTitle);
    if (!candidateText) return false;

    const matchedTokens = titleTokens.filter((token) => candidateText.includes(token)).length;
    return matchedTokens >= Math.min(2, titleTokens.length) || (titleTokens.length === 1 && matchedTokens === 1);
}

function getResolvedSpecialSeriesId(baseUniqueKey, animeData, episodeTitle = '') {
    const mediaId = animeData?.anilist_id || animeData?.mal_id || normalizeWatchOrderText(episodeTitle || animeData?.title || 'special');
    return `${baseUniqueKey}_SPECIAL_${mediaId || 'special'}`.replace(/[^a-zA-Z0-9_-]/g, '_');
}

async function findOverflowSpecialFromHistory({
    rawSeriesId,
    seasonId,
    seasonNum,
    rawSeries,
    episodeTitle,
    absEps,
    relEps,
    baseTotal
}) {
    if (!rawSeriesId) return null;

    const accountId = await getActiveCrunchyrollProfileId();
    if (!accountId) return null;

    const history = await fetchCrunchyrollWatchHistory(accountId);
    if (!Array.isArray(history) || history.length === 0) return null;

    const targetTitle = String(episodeTitle || '').trim();
    const normalizedTargetTitle = normalizeWatchOrderText(targetTitle);
    const total = getFiniteEpisodeNumber(baseTotal) || 0;
    const absNumber = getFiniteEpisodeNumber(absEps);
    const relNumber = getFiniteEpisodeNumber(relEps);
    const sortedHistory = history
        .slice(0, 100)
        .sort((a, b) => getCrunchyrollHistoryTime(b) - getCrunchyrollHistoryTime(a));

    let fallbackHydrations = 0;
    const fallbackHydrationLimit = 12;

    for (let item of sortedHistory) {
        let candidate = item;
        let meta = getCrunchyrollItemMeta(candidate);
        let historySeriesId = meta?.series_id || candidate?.parent_id || null;

        if ((!historySeriesId || historySeriesId !== rawSeriesId) && fallbackHydrations < fallbackHydrationLimit && candidate?.id) {
            candidate = await hydrateCrunchyrollHistoryItem(candidate);
            fallbackHydrations++;
            meta = getCrunchyrollItemMeta(candidate);
            historySeriesId = meta?.series_id || candidate?.parent_id || null;
        }

        if (historySeriesId !== rawSeriesId) continue;

        const progress = extractWatchProgress(candidate, meta);
        if (!candidate?.fully_watched && !(progress.playhead > 0) && progress.status !== 'completed') continue;

        const historyTitle = candidate?.panel?.title || candidate?.title || '';
        const normalizedHistoryTitle = normalizeWatchOrderText(historyTitle);
        const historySeasonId = meta?.season_id ? String(meta.season_id) : null;
        const sameSeason = seasonId && historySeasonId ? historySeasonId === String(seasonId) : Number(getCrunchyrollSeasonNumber(meta)) === Number(seasonNum);
        const historyAbs = getFiniteEpisodeNumber(meta?.sequence_number ?? meta?.episode_number ?? meta?.episode);
        const historyRel = getFiniteEpisodeNumber(meta?.episode_number ?? meta?.episode);
        const titleMatches = normalizedTargetTitle && normalizedHistoryTitle && (
            normalizedTargetTitle === normalizedHistoryTitle
            || normalizedHistoryTitle.includes(normalizedTargetTitle)
            || normalizedTargetTitle.includes(normalizedHistoryTitle)
        );
        const numberMatches = sameSeason && (
            (absNumber !== null && historyAbs !== null && absNumber === historyAbs)
            || (relNumber !== null && historyRel !== null && relNumber === historyRel)
        );
        const overflowsKnownSeason = total > 0 && (
            (historyRel !== null && historyRel > total)
            || (historyAbs !== null && historyAbs > total)
            || (relNumber !== null && relNumber > total)
            || (absNumber !== null && absNumber > total)
        );

        if (!titleMatches && !numberMatches) continue;
        if (!overflowsKnownSeason && !isCrunchyrollSpecialMeta(meta, candidate)) continue;

        return { item: candidate, title: historyTitle || targetTitle };
    }

    return null;
}

async function tryResolveOvaMatch({
    baseUniqueKey,
    baseAnimeData,
    rawSeries,
    seasonTitle,
    seasonNum,
    crYear,
    absEps,
    relEps,
    activeEps,
    episodeTitle,
    forceOvaSearch,
    rawSeriesId,
    seasonId,
    baseSq,
    allowHistoryLookup = false
}) {
    const baseTotal = baseAnimeData ? Number(baseAnimeData.total_eps || 0) : 0;
    let overage = activeEps > baseTotal ? activeEps - baseTotal : activeEps;
    if (forceOvaSearch) overage = absEps;

    const epTitleStr = episodeTitle ? episodeTitle.toLowerCase().trim() : "";
    const looksStandaloneTitle = epTitleStr.length > 2 && !/\b(ep|episode)\b/.test(epTitleStr);
    const isLikelyOva = forceOvaSearch
        || overage <= 5
        || epTitleStr.includes("ova")
        || epTitleStr.includes("oad")
        || epTitleStr.includes("special")
        || epTitleStr.includes("extra")
        || (looksStandaloneTitle && overage <= 2);

    if (!isLikelyOva) return null;

    const historySpecial = allowHistoryLookup
        ? await findOverflowSpecialFromHistory({
            rawSeriesId,
            seasonId,
            seasonNum,
            rawSeries,
            episodeTitle,
            absEps,
            relEps,
            baseTotal
        })
        : null;
    const cleanHistoryTitle = historySpecial?.title || "";
    const searchEpisodeTitle = cleanHistoryTitle || episodeTitle || "";
    let ovaEps = overage;
    let ovaAnimeData = null;
    let matchedHistoryItem = historySpecial?.item || null;

    {
        const ovaQueries = [];
        const cleanEpTitle = searchEpisodeTitle
            ? searchEpisodeTitle.replace(/Episode\s*\d+/gi, '').replace(/[-:]/g, ' ').trim()
            : "";
        if (!forceOvaSearch && !historySpecial && cleanEpTitle.length <= 2) return null;

        if (cleanEpTitle.length > 2) {
            const directQuery = `query ($search: String) {
                Page(page: 1, perPage: 8) {
                    media(search: $search, type: ANIME) {
                        id
                        idMal
                        format
                        episodes
                        status
                        title { romaji english }
                        coverImage { medium extraLarge }
                    }
                }
            }`;

            const directTerms = [
                `${rawSeries} ${cleanEpTitle}`,
                cleanEpTitle
            ];

            for (const term of directTerms) {
                try {
                    const data = await executeAniListQuery(directQuery, { search: term });
                    const directCandidates = data?.data?.Page?.media || [];
                    const cleanNeedle = cleanEpTitle.toLowerCase();
                    const directMatch = directCandidates.find((media) => {
                        const titleText = `${media?.title?.english || ''} ${media?.title?.romaji || ''}`.toLowerCase();
                        const isShortFormat = media?.format === "OVA" || media?.format === "OAD" || media?.format === "SPECIAL" || media?.format === "MOVIE";
                        return isShortFormat && specialTitleMatches(cleanEpTitle, titleText, rawSeries);
                    });
                    if (directMatch) {
                        ovaAnimeData = {
                            anilist_id: directMatch.id,
                            mal_id: directMatch.idMal,
                            title: directMatch.title.english || directMatch.title.romaji,
                            total_eps: directMatch.episodes,
                            status: directMatch.status,
                            cover: directMatch.coverImage?.medium,
                            coverLg: directMatch.coverImage?.extraLarge,
                            source: "AniList"
                        };
                        break;
                    }
                } catch (e) {}
            }
        }

        if (!ovaAnimeData && cleanEpTitle.length > 2) {
            ovaQueries.push(`${rawSeries} ${cleanEpTitle}`);
            ovaQueries.push(cleanEpTitle);
        }

        if (forceOvaSearch || historySpecial || cleanEpTitle.length > 2) {
            ovaQueries.push(`${rawSeries} OVA`);
            ovaQueries.push(`${rawSeries} OAD`);
            ovaQueries.push(`${rawSeries} Special`);
        }

        if (!ovaAnimeData) {
            for (const q of ovaQueries) {
                try {
                    const cands = await fetchFromAnilist(q, crYear, { watchedAbs: ovaEps, watchedRel: ovaEps }, false, baseSq, "", null);
                    const specialCands = (cands || []).filter((candidate) => {
                        const format = String(candidate?.format || '').toUpperCase();
                        const titleText = `${candidate?.title?.english || ''} ${candidate?.title?.romaji || ''}`.toLowerCase();
                        return ["OVA", "OAD", "SPECIAL", "MOVIE"].includes(format)
                            && (!cleanEpTitle || specialTitleMatches(cleanEpTitle, titleText, rawSeries));
                    });
                    if (specialCands.length > 0) {
                        const sortedOvas = executeSmartSort(specialCands, crYear, { watchedAbs: ovaEps, watchedRel: ovaEps }, q.toLowerCase(), baseSq, "", null, 1);
                        const m = sortedOvas[0];
                        ovaAnimeData = {
                            anilist_id: m.id,
                            mal_id: m.idMal,
                            title: m.title.english || m.title.romaji,
                            total_eps: m.episodes,
                            status: m.status,
                            cover: m.coverImage?.medium,
                            coverLg: m.coverImage?.extraLarge,
                            source: "AniList"
                        };
                        break;
                    }
                } catch (e) {}
            }
        }
    }

    if (!ovaAnimeData) return null;

    const existingSpecialKey = findCachedSeriesIdByMedia(syncMemory, ovaAnimeData.mal_id, ovaAnimeData.anilist_id, (entry, key) => key !== baseUniqueKey);
    const specialSeriesId = existingSpecialKey || getResolvedSpecialSeriesId(baseUniqueKey, ovaAnimeData, searchEpisodeTitle);
    const existingSpecialEntry = existingSpecialKey ? syncMemory[existingSpecialKey] : syncMemory[specialSeriesId];
    if (existingSpecialEntry && isHiddenEntry(existingSpecialEntry)) {
        return { animeData: null, seriesId: specialSeriesId, activeEps: 0, isSplinter: true, hiddenSpecial: true };
    }

    ovaAnimeData = {
        ...(existingSpecialEntry || {}),
        ...ovaAnimeData,
        userRating: existingSpecialEntry?.userRating || null,
        manual_added: false,
        manual_only: false,
        cr_base_unique_key: baseUniqueKey,
        cr_special_source_title: searchEpisodeTitle || null
    };

    applyCrunchyrollTaskIdentity(ovaAnimeData, {
        rawSeriesId,
        seasonId,
        rawSeries,
        seasonTitle,
        seasonNum
    });

    if (ovaAnimeData.offset !== undefined) {
        if (!forceOvaSearch) ovaEps = (absEps - baseTotal) - ovaAnimeData.offset;
        else ovaEps = absEps - ovaAnimeData.offset;
        if (ovaEps < 0) ovaEps = 0;
    }

    const total = getFiniteEpisodeNumber(ovaAnimeData.total_eps) ?? 1;
    const progress = matchedHistoryItem ? extractWatchProgress(matchedHistoryItem, getCrunchyrollItemMeta(matchedHistoryItem)) : null;
    const activeSpecialEps = progress?.status === 'completed'
        ? total
        : Math.min(total, Math.max(1, getFiniteEpisodeNumber(ovaEps) ?? 1));
    ovaAnimeData.total_eps = total;
    ovaAnimeData.available_eps = total;
    ovaAnimeData.offset = Number.isFinite(Number(absEps)) ? Number(absEps) - activeSpecialEps : ovaAnimeData.offset;

    return {
        animeData: ovaAnimeData,
        seriesId: specialSeriesId,
        activeEps: activeSpecialEps,
        isSplinter: true,
        parentCompletion: baseTotal > 0 ? { seriesId: baseUniqueKey, total: baseTotal } : null
    };
}

// ==========================================
// 4. MASTER RESOLVER: UNIFIES MATCHING & OVAS
// ==========================================
async function resolveAnimeMatch(baseUniqueKey, rawSeries, seasonTitle, seasonNum, crYear, absEps, relEps, episodeTitle, isSpecial, rawSeriesId, seasonId, options = {}) {
    let activeEps = Number.isFinite(Number(relEps)) && Number(relEps) >= 0 && Number(relEps) !== Number(absEps)
        ? Number(relEps)
        : Number(absEps);
    let resolvedOffset = null;
    let baseAnimeData = null;
    let crSeasonMeta = null;

    let forceOvaSearch = isSpecial || (seasonTitle && (seasonTitle.toLowerCase().includes("ova") || seasonTitle.toLowerCase().includes("oad")));
    const ensureCRSeasonMeta = async () => {
        if (crSeasonMeta || forceOvaSearch || !rawSeriesId || !seasonId) return crSeasonMeta;
        crSeasonMeta = await fetchCRSeasonMeta(rawSeriesId, seasonId);
        return crSeasonMeta;
    };
    const baseSq = sanitizeTitle(rawSeries);
    const sTitleClean = sanitizeTitle(seasonTitle);
    if (forceOvaSearch && getHiddenSpecialEntryKey(baseUniqueKey)) {
        return { animeData: null, seriesId: `${baseUniqueKey}_OVA`, activeEps: absEps, isSplinter: true, hiddenSpecial: true };
    }

    if (!forceOvaSearch) {
        const existingIdentityMatch = findCrunchyrollIdentityEntry(baseUniqueKey, rawSeriesId, seasonNum, { watchedAbs: absEps, currentAbs: absEps, watchedRel: relEps }, rawSeries, seasonId);
        if (existingIdentityMatch) {
            const matchedTotal = Number(existingIdentityMatch.entry?.total_eps || 0);
            const cleanEpTitle = (episodeTitle || "").trim().toLowerCase();
            const looksStandaloneTitle = cleanEpTitle.length > 2 && !/\b(ep|episode)\b/.test(cleanEpTitle);
            const relOverflow = Number.isFinite(Number(relEps)) && matchedTotal > 0 && Number(relEps) > matchedTotal;
            const absOverflow = Number.isFinite(Number(absEps)) && matchedTotal > 0 && Number(absEps) > matchedTotal;
            const shouldDeferReuseForSpecial = looksStandaloneTitle && (relOverflow || absOverflow);

            if (!shouldDeferReuseForSpecial) {
                return existingIdentityMatch;
            }
        }

        const existingOffsetMatch = findOffsetBackedCrunchyrollEntry(baseUniqueKey, rawSeriesId, seasonNum, absEps, rawSeries, seasonId);
        if (existingOffsetMatch) {
            const matchedTotal = Number(existingOffsetMatch.entry?.total_eps || 0);
            const cleanEpTitle = (episodeTitle || "").trim().toLowerCase();
            const looksStandaloneTitle = cleanEpTitle.length > 2 && !/\b(ep|episode)\b/.test(cleanEpTitle);
            const relOverflow = Number.isFinite(Number(relEps)) && matchedTotal > 0 && Number(relEps) > matchedTotal;
            const absOverflow = Number.isFinite(Number(absEps)) && matchedTotal > 0 && Number(absEps) > matchedTotal;
            const shouldDeferReuseForSpecial = looksStandaloneTitle && (relOverflow || absOverflow);

            if (!shouldDeferReuseForSpecial) {
                return existingOffsetMatch;
            }
        }
    }

    if (syncMemory[baseUniqueKey] && syncMemory[baseUniqueKey].mal_id) {
        baseAnimeData = syncMemory[baseUniqueKey];
        if (!baseAnimeData.anilist_id) {
            try {
                const q = `query ($id: Int) { Media(idMal: $id, type: ANIME) { id } }`;
                let data = await executeAniListQuery(q, { id: parseInt(baseAnimeData.mal_id) });
                if (data.data && data.data.Media && data.data.Media.id) {
                    baseAnimeData.anilist_id = data.data.Media.id;
                    syncMemory[baseUniqueKey] = baseAnimeData;
                    chrome.storage.local.set({ syncMemory: syncMemory });
                }
            } catch (e) {}
        }
    } else {
        if (!forceOvaSearch) {
            await ensureCRSeasonMeta();
            const queries = generateSearchQueries(rawSeries, seasonTitle, seasonNum);
            for (let q of queries) {
                try {
                    let candidates = await fetchFromAnilist(
                        q,
                        crYear,
                        { watchedAbs: absEps, watchedRel: relEps },
                        false,
                        baseSq,
                        sTitleClean,
                        crSeasonMeta?.total_eps || null
                    );

                    if (candidates && candidates.length > 0) {
                        let sortedCandidates = executeSmartSort(
                            candidates,
                            crYear,
                            { watchedAbs: absEps, watchedRel: relEps },
                            q.toLowerCase(),
                            baseSq,
                            sTitleClean,
                            crSeasonMeta?.total_eps || null,
                            seasonNum
                        );
                        let bestMatch = sortedCandidates[0];
                        let runnerUp = sortedCandidates[1];

                        let isConfused = false;

                        // CHECK 1: Episode Overflow
                        if (bestMatch && bestMatch.episodes && activeEps > bestMatch.episodes) isConfused = true;

                        // CHECK 2: TV vs OVA Ambiguity
                        if (bestMatch && runnerUp && activeEps <= 3) {
                            let bestIsShort = (bestMatch.format === "OVA" || bestMatch.format === "MOVIE");
                            let runnerIsShort = (runnerUp.format === "OVA" || runnerUp.format === "MOVIE");
                            if (bestIsShort !== runnerIsShort) isConfused = true;
                        }

                        // CHECK 3: Title / Fingerprint Ambiguity
                        if (bestMatch && runnerUp && (bestMatch.episodes !== runnerUp.episodes)) isConfused = true;

                        // CHECK 4: Watching multiple episodes of a Movie/OVA
                        if (bestMatch && (bestMatch.format === "MOVIE" || bestMatch.format === "OVA" || bestMatch.format === "SPECIAL") && activeEps > 3) isConfused = true;

                        // CHECK 5: Status mismatch (Anime is upcoming but user has watched episodes)
                        if (bestMatch && bestMatch.status === "NOT_YET_RELEASED" && activeEps > 0) isConfused = true;

                        // CHECK 6: Fuzziness Threshold (Year + Name Mismatch)
                        if (bestMatch) {
                            let bYear = (bestMatch.startDate?.year || 0);
                            let yearDiff = (bYear && crYear) ? Math.abs(bYear - crYear) : 0;
                            let aTitleEn = (bestMatch.title?.english || "").toLowerCase();
                            let aTitleRo = (bestMatch.title?.romaji || "").toLowerCase();
                            let isExactName = (aTitleEn === baseSq || aTitleRo === baseSq);

                            if (yearDiff > 1 && !isExactName) isConfused = true;
                        }

                        // THE PANIC BUTTON
                        if (isConfused && rawSeriesId && seasonId) {
                            let crMetaData = await ensureCRSeasonMeta();

                            const bestMatchIsAiring = bestMatch && (bestMatch.status === "RELEASING" || bestMatch.status === "Currently Airing" || bestMatch.airing);
                            const totalEpsToUse = bestMatchIsAiring ? null : crMetaData?.total_eps;

                            if (crMetaData && totalEpsToUse) {
                                const localCandidate = getSeasonLocalEpisodeCandidate(absEps, relEps, totalEpsToUse, crMetaData, rawSeriesId, seasonNum);
                                if (localCandidate && activeEps > Number(totalEpsToUse || 0)) {
                                    activeEps = localCandidate.episode;
                                    relEps = localCandidate.episode;
                                    if (Number.isFinite(Number(localCandidate.offset))) resolvedOffset = Number(localCandidate.offset);
                                }
                            }

                            if (crMetaData) {
                                sortedCandidates = executeSmartSort(candidates, crYear, { watchedAbs: absEps, watchedRel: relEps }, q.toLowerCase(), baseSq, sTitleClean, totalEpsToUse, seasonNum);
                                bestMatch = sortedCandidates[0];
                            }

                            if (bestMatch?.episodes && activeEps > bestMatch.episodes) {
                                console.log(`[Sync Engine] Automated offset failed. Fallback to 0 progress.`);
                                const animeTitle = bestMatch.title?.english || bestMatch.title?.romaji || rawSeries;
                                broadcastToPopup("GLOBAL_TOAST", {
                                    type: 'warning',
                                    message: `Could not calculate episode number. Please set it manually for: ${animeTitle}`
                                });
                                activeEps = 0;
                                relEps = 0;
                                resolvedOffset = Number.isFinite(Number(absEps)) ? Number(absEps) : 0;
                            }
                        }

                        let m = bestMatch;
                        logAniListMatchDebug("Final AniList selection", {
                            rawSeries,
                            seasonTitle,
                            seasonNum,
                            query: q,
                            targetYear: crYear,
                            activeEps,
                            relEps,
                            selected: m ? {
                                id: m.id,
                                mal_id: m.idMal,
                                title: getDebugMediaTitle(m),
                                format: m.format,
                                episodes: m.episodes,
                                status: m.status,
                                year: m.startDate?.year || null
                            } : null,
                            runnerUp: runnerUp ? {
                                id: runnerUp.id,
                                mal_id: runnerUp.idMal,
                                title: getDebugMediaTitle(runnerUp),
                                format: runnerUp.format,
                                episodes: runnerUp.episodes,
                                status: runnerUp.status,
                                year: runnerUp.startDate?.year || null
                            } : null
                        });
                        baseAnimeData = buildAnimeDataFromAniListMedia(m, rawSeriesId || null, seasonNum || null, {
                            cr_season_id: seasonId || null,
                            cr_series_title: rawSeries || null,
                            cr_season_title: seasonTitle || null,
                            offset: Number.isFinite(Number(resolvedOffset)) ? Number(resolvedOffset) : undefined
                        });
                        break;
                    }
                } catch(e) {}
            }
        }
    }

    if (baseAnimeData) {
        applyCrunchyrollTaskIdentity(baseAnimeData, {
            rawSeriesId,
            seasonId,
            rawSeries,
            seasonTitle,
            seasonNum
        });
    }

    if (baseAnimeData) {
        const localCandidate = getSeasonLocalEpisodeCandidate(
            absEps,
            relEps,
            baseAnimeData.total_eps,
            baseAnimeData.offset !== undefined ? { calculated_offset: baseAnimeData.offset } : null
        );
        if (localCandidate) {
            activeEps = localCandidate.episode;
            if (Number.isFinite(Number(localCandidate.offset))) {
                baseAnimeData.offset = Number(localCandidate.offset);
            }
        }
    }
    if (!forceOvaSearch && baseAnimeData && rawSeriesId && seasonId && seasonNum > 1 && baseAnimeData.total_eps && activeEps > baseAnimeData.total_eps) {
        const crMetaData = await ensureCRSeasonMeta();
        const localCandidate = getSeasonLocalEpisodeCandidate(absEps, relEps, baseAnimeData.total_eps, crMetaData);
        if (localCandidate) {
            activeEps = localCandidate.episode;
            relEps = localCandidate.episode;
            if (Number.isFinite(Number(localCandidate.offset))) {
                baseAnimeData.offset = Number(localCandidate.offset);
            }
        }
    }
    if (!forceOvaSearch && baseAnimeData && activeEps > (baseAnimeData.total_eps || 12)) {
        const baseTotal = Number(baseAnimeData.total_eps || 12);
        const existingCrunchyrollMatch = findCrunchyrollIdentityEntry(
            baseUniqueKey,
            rawSeriesId,
            seasonNum,
            { watchedAbs: absEps, currentAbs: absEps, watchedRel: relEps },
            rawSeries,
            seasonId
        ) || findOffsetBackedCrunchyrollEntry(baseUniqueKey, rawSeriesId, seasonNum, absEps, rawSeries, seasonId);
        if (existingCrunchyrollMatch) {
            console.log(`[Sync Engine] Reusing Crunchyroll entry ${existingCrunchyrollMatch.seriesId} for absolute episode ${absEps}.`);
            return existingCrunchyrollMatch;
        }

        const combinedPartMatch = await resolveCombinedSeasonOverflow(baseUniqueKey, baseAnimeData, rawSeries, seasonTitle, seasonNum, crYear, activeEps, rawSeriesId);
        if (combinedPartMatch) return combinedPartMatch;

        const overflowOvaMatch = await tryResolveOvaMatch({
            baseUniqueKey,
            baseAnimeData,
            rawSeries,
            seasonTitle,
            seasonNum,
            crYear,
            absEps,
            relEps,
            activeEps,
            episodeTitle,
            forceOvaSearch: false,
            rawSeriesId,
            seasonId,
            baseSq,
            allowHistoryLookup: options.allowHistoryLookup === true
        });
        if (overflowOvaMatch) return overflowOvaMatch;

        const overflowEps = Number.isFinite(baseTotal) && baseTotal > 0 ? Math.max(1, activeEps - baseTotal) : activeEps;
        return { animeData: null, seriesId: `${baseUniqueKey}_P2`, activeEps: overflowEps, isSplinter: false };
    }
    if (forceOvaSearch || (baseAnimeData && baseAnimeData.total_eps && activeEps > baseAnimeData.total_eps)) {
        const ovaMatch = await tryResolveOvaMatch({
            baseUniqueKey,
            baseAnimeData,
            rawSeries,
            seasonTitle,
            seasonNum,
            crYear,
            absEps,
            relEps,
            activeEps,
            episodeTitle,
            forceOvaSearch,
            rawSeriesId,
            seasonId,
            baseSq,
            allowHistoryLookup: options.allowHistoryLookup === true
        });
        if (ovaMatch) return ovaMatch;
        if (baseAnimeData) baseAnimeData.needs_offset_calc = true;
    }

    return { animeData: baseAnimeData, seriesId: baseUniqueKey, activeEps: activeEps, isSplinter: false };
}

// ==========================================
// 5. THE QUEUE SYSTEM & SYNC MEMORY CACHE
// ==========================================
let processQueue = [];
let isProcessing = false;
let syncWorkerRunId = 0;
let syncPrepareRunId = 0;
let syncCancelRequested = false;
let stats = { total: 0, updated: 0, skipped: 0, failed: 0 };
let syncMemory = {};
chrome.storage.local.get("syncMemory", (data) => {
    if (data.syncMemory) syncMemory = data.syncMemory;
});
let syncSessionState = { isActive: false, stats: { total: 0, updated: 0, skipped: 0, failed: 0 }, feed: [], target: '' };
let currentNewEpisodeAlertSource = 'japanese';
let forceAnimeScheduleRefreshActive = false;
let crLatestEpisodeIndex = new Map();
let crSimulcastEpisodeIndex = new Map();

function applyModeSpecificPillState(pill) {
    if (!pill || typeof pill !== 'object' || pill.is_sequel_hint) return pill;
    const next = { ...pill };
    const modePrefix = currentNewEpisodeAlertSource === 'crunchyroll' ? 'cr' : 'jp';

    if (next[`${modePrefix}_has_new_ep`] !== undefined) {
        next.has_new_ep = Boolean(next[`${modePrefix}_has_new_ep`]);
        next.new_ep_count = getFiniteEpisodeNumber(next[`${modePrefix}_new_ep_count`]) || 0;
        next.new_ep_count_source = next[`${modePrefix}_new_ep_count_source`] || currentNewEpisodeAlertSource;
    } else if (currentNewEpisodeAlertSource === 'crunchyroll' && String(next.new_ep_count_source || '').match(/anime_schedule|japanese|available/)) {
        next.has_new_ep = false;
        next.new_ep_count = 0;
        next.new_ep_count_source = null;
    } else if (currentNewEpisodeAlertSource === 'japanese' && String(next.new_ep_count_source || '').match(/crunchyroll/)) {
        next.has_new_ep = false;
        next.new_ep_count = 0;
        next.new_ep_count_source = null;
    }

    const modeAvailable = getFiniteEpisodeNumber(next[`${modePrefix}_available_eps`]);
    if (modeAvailable !== null) next.available_eps = modeAvailable;

    const modeNextAt = getUnixTimestamp(next[`${modePrefix}_next_expected_at`]);
    if (modeNextAt !== null) {
        if (currentNewEpisodeAlertSource === 'crunchyroll') {
            next.cr_next_expected_at = modeNextAt;
        } else {
            next.next_airing_time = modeNextAt;
            next.jp_next_expected_at = modeNextAt;
        }
    }

    return next;
}

function emitAiringPillTrace(stage, seriesId, entry, details = {}) {
    if (!ENABLE_VERBOSE_TRACE_LOGS) return;
    if (!entry || (!entry.airing && entry.status !== 'RELEASING' && !entry.is_delayed && !entry.recently_finished_airing)) return;
    const crLatest = getFiniteEpisodeNumber(entry.cr_latest_episode);
    const offset = getFiniteEpisodeNumber(entry.offset);
    chrome.runtime.sendMessage({
        action: "AIRING_PILL_TRACE",
        payload: {
            stage,
            title: entry.title || entry.cr_season_title || entry.cr_series_title || 'Unknown',
            seriesId: seriesId || entry.series_id || null,
            crSeriesId: entry.cr_series_id || null,
            crSeasonId: entry.cr_season_id || null,
            crSeasonSequence: entry.cr_season_sequence || null,
            anilistId: entry.anilist_id || null,
            malId: entry.mal_id || null,
            animeScheduleRoute: entry.anime_schedule_route || null,
            mode: currentNewEpisodeAlertSource,
            syncRunId: syncWorkerRunId,
            watched: getFiniteEpisodeNumber(entry.eps),
            total: getFiniteEpisodeNumber(entry.total_eps),
            available: getFiniteEpisodeNumber(entry.available_eps),
            crLatest,
            offset,
            normalizedCrLatest: crLatest !== null && offset !== null ? Math.max(0, crLatest - offset) : crLatest,
            delayed: Boolean(entry.is_delayed),
            scheduleNextEpisode: getFiniteEpisodeNumber(entry.anime_schedule_next_episode),
            scheduleNextAt: getUnixTimestamp(entry.anime_schedule_next_at),
            scheduleLatestAiredEpisode: getFiniteEpisodeNumber(entry.anime_schedule_latest_aired_episode),
            scheduleLatestAiredAt: getUnixTimestamp(entry.anime_schedule_latest_aired_at),
            recentlyFinished: Boolean(entry.recently_finished_airing),
            ...details
        }
    }).catch(() => {});
}

function broadcastToPopup(action, payload) {
    if (action === "PILL_UPDATE" && payload?.pill) {
        payload = { ...payload, pill: applyModeSpecificPillState(payload.pill) };
        emitAiringPillTrace('stored-state-sent-to-popup', payload.pill.series_id, payload.pill, {
            hasNewEpisode: Boolean(payload.pill.has_new_ep),
            newEpisodeCount: getFiniteEpisodeNumber(payload.pill.new_ep_count) || 0,
            broadcast: payload.pill.broadcast || null,
            broadcastSource: payload.pill.broadcast_source || null
        });
    }
    chrome.runtime.sendMessage({ action: action, payload: payload }).catch(() => {});
}

function broadcastSyncPhase(text) {
    broadcastToPopup("SYNC_PHASE", { text });
}

function getAuditTargetLabel(mode) {
    if (mode === "both") return "MAL + AniList";
    if (mode === "anilist") return "AniList";
    if (mode === "mal") return "MAL";
    return mode || "Local";
}

async function addAuditLogEntry(entry) {
    try {
        if (`${entry?.action || ''} ${entry?.target || ''} ${entry?.title || ''} ${entry?.details || ''} ${entry?.error || ''}`.toLowerCase().includes('cloud')) {
            return;
        }
        const data = await chrome.storage.local.get(AUDIT_LOG_KEY);
        const current = Array.isArray(data[AUDIT_LOG_KEY]) ? data[AUDIT_LOG_KEY] : [];
        const nextEntry = {
            id: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
            at: new Date().toISOString(),
            type: entry.type || "info",
            action: entry.action || "Activity",
            target: entry.target || "Local",
            title: entry.title || "Unknown title",
            details: entry.details || "",
            error: entry.error || ""
        };
        await chrome.storage.local.set({ [AUDIT_LOG_KEY]: [nextEntry, ...current].slice(0, AUDIT_LOG_LIMIT) });
    } catch (error) {
        console.error("Audit log write failed:", error);
    }
}

function createManualSeriesId(memory, malId, anilistId) {
    for (const key in memory) {
        const entry = memory[key];
        if (!entry || !entry.manual_added) continue;
        if (malId && Number(entry.mal_id) === Number(malId)) return key;
        if (anilistId && Number(entry.anilist_id) === Number(anilistId)) return key;
    }

    let baseId = null;
    if (malId) baseId = `manual_mal_${malId}`;
    else if (anilistId) baseId = `manual_al_${anilistId}`;
    else baseId = `manual_${Date.now()}`;

    if (!memory[baseId]) return baseId;

    let suffix = 2;
    let candidate = `${baseId}_${suffix}`;
    while (memory[candidate]) {
        suffix++;
        candidate = `${baseId}_${suffix}`;
    }
    return candidate;
}

function mapAniListStatus(status) {
    const statusMap = { CURRENT: 'watching', COMPLETED: 'completed', PAUSED: 'on_hold', DROPPED: 'dropped', PLANNING: 'plan_to_watch', REPEATING: 'rewatching' };
    return statusMap[status] || null;
}

async function fetchManualAccountState(malId, anilistId) {
    console.log(`[Sync Engine] [API Request] [Manual Account State] Fetching remote state. malId: ${malId}, anilistId: ${anilistId}`);
    const tokens = await chrome.storage.local.get(['mal_access_token', 'anilist_access_token']);

    if (malId && tokens.mal_access_token) {
        console.log(`[Sync Engine] [API Request] [Manual Account State] Fetching MAL status for mal_id: ${malId}`);
        const startTime = Date.now();
        try {
            const res = await fetch(`https://api.myanimelist.net/v2/anime/${malId}?fields=my_list_status`, {
                headers: { 'Authorization': `Bearer ${tokens.mal_access_token}` }
            });
            const elapsed = Date.now() - startTime;
            if (res.ok) {
                const data = await res.json();
                const list = data.my_list_status;
                if (list) {
                    const resolved = {
                        found: true,
                        status: list.is_rewatching ? 'rewatching' : (list.status || null),
                        eps: Number.isFinite(Number(list.num_episodes_watched)) ? Number(list.num_episodes_watched) : null,
                        userRating: list.score || null
                    };
                    console.log(`[Sync Engine] [API Response] [Manual Account State] MAL resolved status in ${elapsed}ms:`, resolved);
                    return resolved;
                }
            } else {
                console.warn(`[Sync Engine] [API Response] [Manual Account State] MAL fetch failed (HTTP ${res.status}) in ${elapsed}ms`);
            }
        } catch (e) {
            console.error(`[Sync Engine] [API Failure] [Manual Account State] MAL fetch error:`, e);
        }
    }

    if (anilistId && tokens.anilist_access_token) {
        console.log(`[Sync Engine] [API Request] [Manual Account State] Fetching AniList status for anilistId: ${anilistId}`);
        const startTime = Date.now();
        try {
            const query = `query ($id: Int) { Media(id: $id, type: ANIME) { mediaListEntry { status progress score(format: POINT_10) } } }`;
            const res = await fetch('https://graphql.anilist.co', {
                method: 'POST',
                headers: { 'Authorization': `Bearer ${tokens.anilist_access_token}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({ query, variables: { id: parseInt(anilistId, 10) } })
            });
            const elapsed = Date.now() - startTime;
            if (res.ok) {
                const data = await res.json();
                const list = data.data?.Media?.mediaListEntry;
                if (list) {
                    const resolved = {
                        found: true,
                        status: mapAniListStatus(list.status),
                        eps: Number.isFinite(Number(list.progress)) ? Number(list.progress) : null,
                        userRating: list.score || null
                    };
                    console.log(`[Sync Engine] [API Response] [Manual Account State] AniList resolved status in ${elapsed}ms:`, resolved);
                    return resolved;
                }
            } else {
                console.warn(`[Sync Engine] [API Response] [Manual Account State] AniList fetch failed (HTTP ${res.status}) in ${elapsed}ms`);
            }
        } catch (e) {
            console.error(`[Sync Engine] [API Failure] [Manual Account State] AniList fetch error:`, e);
        }
    }

    console.log(`[Sync Engine] [Manual Account State] No remote state found for malId: ${malId}, anilistId: ${anilistId}`);
    return { found: false };
}

async function shouldAllowProgressDowngrade(previousEntry, animeData, nextWatched, nextStatus) {
    const previousEps = getFiniteEpisodeNumber(previousEntry?.eps);
    const candidateEps = getFiniteEpisodeNumber(nextWatched);
    if (previousEps === null || candidateEps === null || candidateEps >= previousEps) {
        return { allow: true, accountState: null };
    }

    const previousCompleted = previousEntry?.status === 'completed';
    const candidateCompleted = nextStatus === 'completed';
    if (previousCompleted || candidateCompleted) {
        return { allow: true, accountState: null };
    }

    const accountState = await fetchManualAccountState(animeData?.mal_id, animeData?.anilist_id);
    const accountCompleted = accountState?.found && (accountState.status === 'completed' || accountState.status === 'rewatching');
    return { allow: Boolean(accountCompleted), accountState };
}

async function fetchManualMediaDetails(malId, anilistId) {
    try {
        const query = `query ($idMal: Int, $idAnilist: Int) { Media(idMal: $idMal, id: $idAnilist, type: ANIME) { id idMal episodes status averageScore popularity description(asHtml:false) coverImage { medium large extraLarge } title { romaji english } nextAiringEpisode { episode airingAt } } }`;
        const variables = malId ? { idMal: parseInt(malId, 10) } : { idAnilist: parseInt(anilistId, 10) };
        const data = await executeAniListQuery(query, variables);
        const media = data.data?.Media;
        if (!media) return {};

        let availableEps = media.episodes || 0;
        let nextAiringTime = null;
        if (media.status === "RELEASING" && media.nextAiringEpisode) {
            availableEps = media.nextAiringEpisode.episode - 1;
            nextAiringTime = media.nextAiringEpisode.airingAt;
        }

        return {
            anilist_id: media.id || anilistId,
            mal_id: media.idMal || malId,
            title: media.title?.english || media.title?.romaji,
            total_eps: media.episodes || '?',
            available_eps: availableEps,
            next_airing_time: nextAiringTime,
            airing: media.status === "RELEASING",
            status_source: media.status,
            score: media.averageScore || null,
            popularity: media.popularity || null,
            cover: media.coverImage?.medium || media.coverImage?.large || media.coverImage?.extraLarge || null,
            coverLg: media.coverImage?.extraLarge || media.coverImage?.large || media.coverImage?.medium || null
        };
    } catch (e) {
        return {};
    }
}

function isAiringEntry(entry) {
    if (entry && entry.airing === false) return false;

    const total = getFiniteEpisodeNumber(entry?.total_eps);
    const available = getLocalAvailableEpisode(entry);
    const latestCr = getLocalCrunchyrollEpisode(entry);
    const releasedByCrunchyroll = latestCr !== null && latestCr >= total;
    const releasedByAvailable = available !== null && available >= total;
    const allEpisodesReleased = total !== null && total > 0 && (
        currentNewEpisodeAlertSource === 'crunchyroll'
            ? releasedByCrunchyroll
            : (releasedByAvailable || releasedByCrunchyroll)
    );
    return Boolean(entry && (
        (entry.airing && !allEpisodesReleased)
        || String(entry.anime_schedule_status || '').toLowerCase() === 'delayed'
        || String(entry.anime_schedule_status || '').toLowerCase() === 'ongoing'
        || entry.status_source === "RELEASING"
        || entry.media_status === "RELEASING"
        || (entry.next_airing_time && entry.status !== "completed" && !allEpisodesReleased)
    ));
}

function buildManualPill(seriesId, entry) {
    return { ...entry, series_id: seriesId, action: "Manual", is_new: false, is_airing: isAiringEntry(entry), has_new_ep: false, new_ep_count: 0, is_delayed: false };
}

function isHiddenEntry(entry) {
    return Boolean(entry && (entry.hidden || entry.manual_hidden));
}

function repairHiddenSpecialProgressBleed(seriesId, entry) {
    if (!seriesId || !entry || !isHiddenEntry(syncMemory?.[`${seriesId}_OVA`])) return false;

    const watched = getFiniteEpisodeNumber(entry.eps);
    const total = getFiniteEpisodeNumber(entry.total_eps);
    const available = getFiniteEpisodeNumber(entry.available_eps)
        ?? (watched !== null && getFiniteEpisodeNumber(entry.new_ep_count) !== null
            ? watched + getFiniteEpisodeNumber(entry.new_ep_count)
            : null);

    const looksLikeHiddenSpecialBleed = entry.status === "completed"
        && entry.has_new_ep
        && watched !== null
        && total !== null
        && total <= watched
        && available !== null
        && available > watched;

    if (!looksLikeHiddenSpecialBleed) return false;

    entry.eps = available;
    entry.status = "watching";
    entry.total_eps = isAiringEntry(entry) ? "?" : Math.max(available, total);
    entry.has_new_ep = false;
    entry.new_ep_count = 0;
    entry.new_ep_count_source = null;

    const offset = Number(entry.offset);
    entry.cr_eps = Number.isFinite(offset) ? available + offset : available;
    return true;
}

function findCachedSeriesIdByMedia(memory, malId, anilistId, predicate = null) {
    for (const [key, entry] of Object.entries(memory || {})) {
        if (!entry) continue;
        const matchesMedia = (malId && Number(entry.mal_id) === Number(malId))
            || (anilistId && Number(entry.anilist_id) === Number(anilistId));
        if (matchesMedia && (!predicate || predicate(entry, key))) return key;
    }
    return null;
}

function findManualMigrationEntry(memory, targetSeriesId, animeData = null) {
    if (!animeData) return null;
    const manualKey = findCachedSeriesIdByMedia(
        memory,
        animeData.mal_id,
        animeData.anilist_id,
        (entry, key) => key !== targetSeriesId && entry.manual_added && entry.manual_only
    );
    return manualKey ? { seriesId: manualKey, entry: memory[manualKey] } : null;
}

function mergeManualEntryIntoCrunchyrollEntry(crEntry, manualEntry) {
    if (!crEntry || !manualEntry) return crEntry;
    return {
        ...crEntry,
        userRating: crEntry.userRating || manualEntry.userRating || null,
        status_locked: crEntry.status_locked || false,
        hidden: Boolean(crEntry.hidden || manualEntry.hidden),
        manual_hidden: Boolean(crEntry.manual_hidden || manualEntry.manual_hidden),
        show_in_watchlist: crEntry.show_in_watchlist || manualEntry.show_in_watchlist || false,
        sequel_hint: crEntry.sequel_hint || manualEntry.sequel_hint,
        watch_order_hint: crEntry.watch_order_hint || manualEntry.watch_order_hint,
        group_id: crEntry.group_id || manualEntry.group_id,
        group_title: crEntry.group_title || manualEntry.group_title,
        group_label: crEntry.group_label || manualEntry.group_label,
        group_order: crEntry.group_order ?? manualEntry.group_order,
        manual_added: false,
        manual_only: false
    };
}

function removeMigratedManualEntry(manualMigration) {
    if (!manualMigration?.seriesId) return;
    delete syncMemory[manualMigration.seriesId];
    syncSessionState.feed = (syncSessionState.feed || []).filter((item) => item.series_id !== manualMigration.seriesId);
    broadcastToPopup("ENTRY_DELETED", { series_id: manualMigration.seriesId });
}

function hasUserRating(entry) {
    const rating = entry?.userRating;
    const numericRating = Number(rating);
    if (Number.isFinite(numericRating)) return numericRating > 0;
    return rating !== undefined && rating !== null && rating !== '' && rating !== '➕' && rating !== 'âž•';
}

function buildStoredPill(seriesId, entry, action = "Needs Rating") {
    normalizeCompletedUserStatus(entry);
    normalizeStaleDelayState(entry);
    finalizeCompletedReleaseState(entry);
    return applyModeSpecificPillState({ ...entry, series_id: seriesId, action, is_new: false, is_airing: isAiringEntry(entry), has_new_ep: entry.has_new_ep, new_ep_count: entry.new_ep_count || 0, new_ep_count_source: entry.new_ep_count_source || null, is_delayed: entry.is_delayed });
}

function isSpecialLikeFormat(value) {
    return ["MOVIE", "OVA", "OAD", "SPECIAL", "ONA"].includes(String(value || '').toUpperCase());
}

function titleLooksLikeSameWork(left, right) {
    const a = sanitizeTitle(left || '').toLowerCase();
    const b = sanitizeTitle(right || '').toLowerCase();
    if (!a || !b) return false;
    return a === b || a.includes(b) || b.includes(a);
}

function buildCrunchyrollGroupMeta(groupId, groupTitle, seasonOrder) {
    if (!groupId) return {};

    const numericSeason = Number(seasonOrder);
    return {
        group_id: `cr:${groupId}`,
        group_title: groupTitle || "Crunchyroll Series",
        group_label: `${groupTitle || "Crunchyroll Series"} Series`,
        group_order: Number.isFinite(numericSeason) ? numericSeason : 999
    };
}

function attachCrunchyrollGroup(pill, groupId, groupTitle, seasonOrder) {
    return {
        ...pill,
        ...buildCrunchyrollGroupMeta(groupId, groupTitle, seasonOrder)
    };
}

let queuedSequelHintKeys = new Set();
let watchOrderTrackedPresenceCache = new Map();

function hasMediaInMemoryOrSession(anilistId, malId) {
    return [...Object.values(syncMemory || {}), ...(syncSessionState.feed || [])].some((entry) => {
        if (!entry || entry.is_sequel_hint) return false;
        if (anilistId && Number(entry.anilist_id) === Number(anilistId)) return true;
        if (malId && Number(entry.mal_id) === Number(malId)) return true;
        return false;
    });
}

function getWatchOrderPresenceCacheKey(anilistId, malId) {
    const a = anilistId ? `a:${Number(anilistId)}` : '';
    const m = malId ? `m:${Number(malId)}` : '';
    return `${a}|${m}`;
}

async function isMediaAlreadyTracked(anilistId, malId) {
    if (hasMediaInMemoryOrSession(anilistId, malId)) return true;

    const cacheKey = getWatchOrderPresenceCacheKey(anilistId, malId);
    if (watchOrderTrackedPresenceCache.has(cacheKey)) {
        return watchOrderTrackedPresenceCache.get(cacheKey);
    }

    const accountState = await fetchManualAccountState(malId, anilistId);
    const found = Boolean(accountState?.found);
    watchOrderTrackedPresenceCache.set(cacheKey, found);
    return found;
}

function removeSequelHintPillsForMedia(anilistId, malId) {
    if (!anilistId && !malId) return;
    const removedIds = [];
    syncSessionState.feed = (syncSessionState.feed || []).filter((entry) => {
        const matches = entry?.is_sequel_hint
            && ((anilistId && Number(entry.anilist_id) === Number(anilistId))
                || (malId && Number(entry.mal_id) === Number(malId)));
        if (matches) {
            removedIds.push(entry.series_id);
            return false;
        }
        return true;
    });
    removedIds.forEach((seriesId) => broadcastToPopup("ENTRY_DELETED", { series_id: seriesId }));
}

function clearQueuedWatchOrderKeysForSource(sourcePill) {
    if (!sourcePill?.series_id || !sourcePill?.group_id) return;

    const sourcePrefix = `watch-order-source:${sourcePill.series_id}:${sourcePill.anilist_id}`;
    const groupPrefix = `watch-order:${sourcePill.group_id}:`;
    queuedSequelHintKeys = new Set(
        Array.from(queuedSequelHintKeys).filter((key) => key !== sourcePrefix && !key.startsWith(groupPrefix))
    );
}

function clearWatchOrderHintPillsForSource(sourcePill) {
    if (!sourcePill?.group_id) return;
    const removedIds = [];
    syncSessionState.feed = (syncSessionState.feed || []).filter((entry) => {
        const matches = entry?.is_sequel_hint && entry.group_id === sourcePill.group_id;
        if (matches) {
            removedIds.push(entry.series_id);
            return false;
        }
        return true;
    });
    removedIds.forEach((seriesId) => broadcastToPopup("ENTRY_DELETED", { series_id: seriesId }));
}

function findDebugSequelSourcePill(request = {}) {
    const seriesId = request.series_id || request.seriesId || null;
    const query = String(request.query || request.title || "").trim().toLowerCase();

    if (seriesId) {
        const exactMatch = (syncSessionState.feed || []).find((pill) => {
            return pill && pill.series_id === seriesId && pill.group_id && pill.anilist_id;
        });
        if (exactMatch) return exactMatch;
    }

    const candidates = (syncSessionState.feed || []).filter((pill) => {
        if (!pill || pill.is_sequel_hint || !pill.group_id || !pill.anilist_id) return false;
        if (seriesId) return pill.series_id === seriesId;
        if (query) {
            const haystack = `${pill.title || ""} ${pill.group_title || ""}`.toLowerCase();
            return haystack.includes(query);
        }
        return false;
    });

    return candidates[0] || null;
}

function findSessionHintPillByGroupAndAniList(groupId, anilistId) {
    if (!groupId || !anilistId) return null;
    return (syncSessionState.feed || []).find((entry) => {
        return entry
            && entry.group_id === groupId
            && entry.is_sequel_hint
            && Number(entry.anilist_id) === Number(anilistId);
    }) || null;
}

function hasStartedOrFinishedRelease(media) {
    if (!media || media.status === "NOT_YET_RELEASED") return false;
    if (media.status === "FINISHED") return true;
    if (media.status === "RELEASING") {
        const nextEp = Number(media.nextAiringEpisode?.episode);
        if (Number.isFinite(nextEp) && nextEp > 1) return true;
        const start = media.startDate || {};
        if (!start.year || !start.month || !start.day) return true;
        const startDate = new Date(start.year, start.month - 1, start.day);
        return startDate.getTime() <= Date.now();
    }
    return false;
}

async function fetchImmediateReleasedSequel(anilistId) {
    if (!anilistId) return null;

    const query = `query ($id: Int) {
        Media(id: $id, type: ANIME) {
            relations {
                edges {
                    relationType
                    node {
                        id
                        idMal
                        format
                        episodes
                        status
                        averageScore
                        popularity
                        description(asHtml:false)
                        startDate { year month day }
                        title { romaji english }
                        coverImage { medium extraLarge }
                        nextAiringEpisode { episode airingAt }
                    }
                }
            }
        }
    }`;

    try {
        const data = await executeAniListQuery(query, { id: parseInt(anilistId, 10) });
        const sequels = data.data?.Media?.relations?.edges
            ?.filter((edge) => edge.relationType === "SEQUEL" && hasStartedOrFinishedRelease(edge.node))
            ?.map((edge) => edge.node) || [];

        return sequels[0] || null;
    } catch (e) {
        console.warn("[Watchlist] Could not fetch sequel hint:", e);
        return null;
    }
}

function getMediaDateValue(media) {
    const date = media?.startDate || {};
    if (!date.year) return null;
    const month = date.month || 1;
    const day = date.day || 1;
    return new Date(date.year, month - 1, day).getTime();
}

function isReleasedBetween(media, startValue, endValue, options = {}) {
    const { includeUnknownDate = true } = options;
    const mediaValue = getMediaDateValue(media);
    if (mediaValue === null) return includeUnknownDate;
    if (Number.isFinite(startValue) && mediaValue <= startValue) return false;
    if (Number.isFinite(endValue) && mediaValue > endValue) return false;
    return true;
}

function isOptionalWatchOrderFormat(format) {
    return ["OVA", "ONA", "SPECIAL", "TV_SHORT"].includes(format);
}

function isStoryMovieRelation(edge) {
    return edge?.node?.format === "MOVIE" && ["SIDE_STORY", "OTHER", "SUMMARY"].includes(edge.relationType);
}

function isOptionalRelation(edge) {
    return isOptionalWatchOrderFormat(edge?.node?.format) && ["SIDE_STORY", "OTHER", "SUMMARY"].includes(edge.relationType);
}

function isBeforeCurrentRelation(edge) {
    const format = edge?.node?.format;
    const relationType = edge?.relationType;
    return isOptionalWatchOrderFormat(format) && ["PREQUEL", "SIDE_STORY", "OTHER", "SUMMARY"].includes(relationType);
}

function getWatchOrderMediaTitle(media, fallback = "Untitled") {
    return media?.title?.english || media?.title?.romaji || fallback;
}

function buildWatchOrderHintFromMedia(media, type, relationType = null, orderOffset = 0.1) {
    if (!media) return null;
    const labels = {
        before_current: { status: "before_current", action: "Watch First", label: "Before This" },
        main_next: { status: "sequel", action: "Sequel", label: "Main Story" },
        story_movie: { status: "story_movie", action: "Story Movie", label: "Story Movie" },
        optional: { status: "optional", action: "Optional", label: "Optional" }
    };
    const label = labels[type] || labels.main_next;

    return {
        anilist_id: media.id || null,
        mal_id: media.idMal || null,
        title: getWatchOrderMediaTitle(media, label.label),
        cover: media.coverImage?.medium || media.coverImage?.extraLarge || null,
        coverLg: media.coverImage?.extraLarge || media.coverImage?.medium || null,
        total_eps: media.episodes || "?",
        status_source: media.status || null,
        format: media.format || null,
        relation_type: relationType,
        watch_order_type: type,
        watch_order_status: label.status,
        watch_order_action: label.action,
        watch_order_label: label.label,
        group_order_offset: orderOffset,
        startDate: media.startDate || null,
        is_airing: media.status === "RELEASING",
        score: media.averageScore || null,
        popularity: media.popularity || null,
        description: media.description || null,
        cached_at: Date.now()
    };
}

function getWatchOrderHintLists(watchOrderHint = null) {
    if (!watchOrderHint || typeof watchOrderHint !== 'object') return [];
    return [
        ...(Array.isArray(watchOrderHint.before_current) ? watchOrderHint.before_current : []),
        ...(Array.isArray(watchOrderHint.before_next) ? watchOrderHint.before_next : []),
        ...(Array.isArray(watchOrderHint.optional) ? watchOrderHint.optional : []),
        ...(watchOrderHint.main_next ? [watchOrderHint.main_next] : [])
    ].filter(Boolean);
}

function getWatchOrderSpecialHints(watchOrderHint = null) {
    return getWatchOrderHintLists(watchOrderHint).filter((hint) => isSpecialLikeFormat(hint?.format));
}

function normalizeWatchOrderText(value) {
    return sanitizeTitle(value || '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, ' ')
        .replace(/\b(english|dub|sub|season|episode|ova|oad|special|movie|film|the|a|an|and)\b/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function getUsefulTitleTokens(value, rawSeries = '') {
    const seriesTokens = new Set(normalizeWatchOrderText(rawSeries).split(' ').filter(Boolean));
    return normalizeWatchOrderText(value)
        .split(' ')
        .filter((token) => token.length > 2 && !seriesTokens.has(token));
}

function getWatchOrderHintTitleVariants(hint, rawSeries = '') {
    const title = hint?.title || '';
    const variants = new Set([
        normalizeWatchOrderText(title),
        normalizeWatchOrderText(String(title).replace(rawSeries || '', '')),
        normalizeWatchOrderText(String(title).split(/[:\-~]/).pop() || title)
    ]);
    return Array.from(variants).filter((variant) => variant.length >= 3);
}

function getCrunchyrollItemSearchText(item, meta = getCrunchyrollItemMeta(item)) {
    return normalizeWatchOrderText([
        item?.panel?.title,
        item?.title,
        item?.panel?.slug_title,
        meta?.season_title,
        meta?.season_slug_title,
        meta?.series_title,
        meta?.identifier
    ].filter(Boolean).join(' '));
}

function scoreCrunchyrollItemAgainstWatchOrderHint(item, hint, rawSeries = '') {
    if (!item || !hint) return 0;
    const meta = getCrunchyrollItemMeta(item);
    const historyText = getCrunchyrollItemSearchText(item, meta);
    if (!historyText) return 0;

    let score = 0;
    const format = String(hint.format || '').toUpperCase();
    const identifier = String(meta?.identifier || '').toUpperCase();
    const titleVariants = getWatchOrderHintTitleVariants(hint, rawSeries);

    for (const variant of titleVariants) {
        if (variant && historyText.includes(variant)) score = Math.max(score, 95);
    }

    const titleTokens = getUsefulTitleTokens(hint.title, rawSeries);
    if (titleTokens.length > 0) {
        const matchedTokens = titleTokens.filter((token) => historyText.includes(token)).length;
        const ratio = matchedTokens / titleTokens.length;
        if (matchedTokens >= 2 || ratio >= 0.65) score = Math.max(score, 45 + Math.round(ratio * 45));
        else if (matchedTokens === 1 && titleTokens.length <= 2) score = Math.max(score, 55);
    }

    if (format === 'MOVIE' && /\|M\|/.test(identifier)) score += 35;
    if ((format === 'OVA' || format === 'OAD' || format === 'SPECIAL') && isCrunchyrollSpecialMeta(meta, item)) score += 20;
    if (item.fully_watched) score += 10;

    return score;
}

function findWatchOrderHintForCrunchyrollItem(item, watchOrderHint, rawSeries = '') {
    const hints = getWatchOrderSpecialHints(watchOrderHint);
    let best = null;
    let bestScore = 0;

    for (const hint of hints) {
        const score = scoreCrunchyrollItemAgainstWatchOrderHint(item, hint, rawSeries);
        if (score > bestScore) {
            bestScore = score;
            best = hint;
        }
    }

    return best && bestScore >= 70 ? { hint: best, score: bestScore } : null;
}

function getWatchOrderEntrySeriesId(sourceSeriesId, hint) {
    const mediaId = hint?.anilist_id || hint?.mal_id || hint?.title || 'special';
    return `watch-order-completed:${sourceSeriesId}:${mediaId}`.replace(/[^a-zA-Z0-9_-]/g, '_');
}

function buildAnimeDataFromWatchOrderHint(hint, rawSeriesId = null, seasonNum = null, extra = {}) {
    const total = getFiniteEpisodeNumber(hint?.total_eps) ?? 1;
    const animeData = {
        anilist_id: hint?.anilist_id || null,
        mal_id: hint?.mal_id || null,
        title: hint?.title || 'Watch Order Entry',
        total_eps: total,
        available_eps: hint?.status_source === 'RELEASING' ? (hint?.available_eps ?? 0) : total,
        next_airing_time: hint?.next_airing_time || null,
        status: hint?.status_source || 'FINISHED',
        score: hint?.score || null,
        popularity: hint?.popularity || null,
        description: hint?.description || null,
        cover: hint?.cover || null,
        coverLg: hint?.coverLg || hint?.cover || null,
        source: 'AniList',
        format: hint?.format || null,
        relation_type: hint?.relation_type || null,
        watch_order_type: hint?.watch_order_type || null,
        cr_series_id: rawSeriesId || null,
        cr_season_sequence: seasonNum || null,
        ...extra
    };
    finalizeCompletedReleaseState(animeData);
    return animeData;
}

function getSpecialHistoryAbsoluteEpisode(meta, fallbackTotal = 1) {
    const candidates = [meta?.episode_number, meta?.episode, meta?.sequence_number]
        .map(Number)
        .filter((value) => Number.isFinite(value) && value > 0);
    return candidates.length ? Math.max(...candidates) : Math.max(1, getFiniteEpisodeNumber(fallbackTotal) ?? 1);
}

function sortReleasedMedia(a, b) {
    const aDate = getMediaDateValue(a) || Number.MAX_SAFE_INTEGER;
    const bDate = getMediaDateValue(b) || Number.MAX_SAFE_INTEGER;
    if (aDate !== bDate) return aDate - bDate;
    return String(getWatchOrderMediaTitle(a)).localeCompare(String(getWatchOrderMediaTitle(b)));
}

async function fetchWatchOrderHint(anilistId, options = {}) {
    if (!anilistId) return null;
    const includeUndatedSideStories = Boolean(options.includeUndatedSideStories);
    const maxSideEntries = Number.isFinite(Number(options.maxSideEntries)) ? Math.max(1, Number(options.maxSideEntries)) : 6;
    const includeNextNeighborhood = options.includeNextNeighborhood !== false;

    const query = `query ($id: Int) {
        Media(id: $id, type: ANIME) {
            id
            startDate { year month day }
            relations {
                edges {
                    relationType
                    node {
                        id
                        idMal
                        format
                        episodes
                        status
                        averageScore
                        popularity
                        description(asHtml:false)
                        startDate { year month day }
                        title { romaji english }
                        coverImage { medium extraLarge }
                        nextAiringEpisode { episode airingAt }
                        relations {
                            edges {
                                relationType
                                node {
                                    id
                                    idMal
                                    format
                                    episodes
                                    status
                                    averageScore
                                    popularity
                                    description(asHtml:false)
                                    startDate { year month day }
                                    title { romaji english }
                                    coverImage { medium extraLarge }
                                    nextAiringEpisode { episode airingAt }
                                }
                            }
                        }
                    }
                }
            }
        }
    }`;

    try {
        const data = await executeAniListQuery(query, { id: parseInt(anilistId, 10) });
        const media = data.data?.Media;
        const currentEdges = media?.relations?.edges || [];
        const sequels = currentEdges
            .filter((edge) => edge.relationType === "SEQUEL" && hasStartedOrFinishedRelease(edge.node))
            .map((edge) => edge.node)
            .sort(sortReleasedMedia);
        const mainNext = sequels[0] || null;

        const currentDate = getMediaDateValue(media) || 0;
        const nextDate = mainNext ? (getMediaDateValue(mainNext) || Number.POSITIVE_INFINITY) : Number.POSITIVE_INFINITY;
        const neighborhoodEdges = [
            ...currentEdges.map((edge) => ({ edge, source: "current" })),
            ...(includeNextNeighborhood ? ((mainNext?.relations?.edges || []).map((edge) => ({ edge, source: "next" }))) : [])
        ];
        const seen = new Set([
            Number(media.id),
            ...(mainNext?.id ? [Number(mainNext.id)] : [])
        ]);
        const beforeCurrent = [];
        const storyMovies = [];
        const optional = [];

        neighborhoodEdges.forEach(({ edge, source }) => {
            const node = edge?.node;
            if (!node?.id || seen.has(Number(node.id))) return;
            if (!hasStartedOrFinishedRelease(node)) return;
            if (!isReleasedBetween(node, currentDate, nextDate, { includeUnknownDate: includeUndatedSideStories && source === "current" })) return;

            if (isStoryMovieRelation(edge)) {
                seen.add(Number(node.id));
                storyMovies.push({ node, relationType: edge.relationType, source });
            } else if (isOptionalRelation(edge)) {
                seen.add(Number(node.id));
                optional.push({ node, relationType: edge.relationType, source });
            }
        });

        currentEdges.forEach((edge) => {
            const node = edge?.node;
            if (!node?.id || seen.has(Number(node.id))) return;
            if (!hasStartedOrFinishedRelease(node)) return;
            if (!isBeforeCurrentRelation(edge)) return;
            if (!isReleasedBetween(node, Number.NEGATIVE_INFINITY, currentDate, { includeUnknownDate: includeUndatedSideStories })) return;

            seen.add(Number(node.id));
            beforeCurrent.push({ node, relationType: edge.relationType });
        });

        const orderedSideEntries = [...storyMovies, ...optional]
            .sort((a, b) => {
                const dateCompare = sortReleasedMedia(a.node, b.node);
                if (dateCompare !== 0) return dateCompare;
                if (a.source !== b.source) return a.source === "current" ? -1 : 1;
                return 0;
            });
        const orderedBeforeCurrent = beforeCurrent.sort((a, b) => sortReleasedMedia(a.node, b.node));

        const limitedSideEntries = orderedSideEntries.slice(0, maxSideEntries);
        const allowedSideIds = new Set(limitedSideEntries.map((entry) => Number(entry.node.id)));
        const limitedBeforeCurrent = orderedBeforeCurrent.slice(0, maxSideEntries);
        const limitedStoryMovies = storyMovies
            .filter((entry) => allowedSideIds.has(Number(entry.node.id)))
            .sort((a, b) => sortReleasedMedia(a.node, b.node));
        const limitedOptional = optional
            .filter((entry) => allowedSideIds.has(Number(entry.node.id)))
            .sort((a, b) => sortReleasedMedia(a.node, b.node));

        const beforeOffsets = new Map();
        limitedBeforeCurrent.forEach((entry, index) => {
            beforeOffsets.set(Number(entry.node.id), -0.12 + (index * 0.03));
        });
        const offsets = new Map();
        limitedSideEntries.forEach((entry, index) => {
            offsets.set(Number(entry.node.id), 0.03 + (index * 0.015));
        });

        const result = {
            before_current: limitedBeforeCurrent
                .map((entry) => buildWatchOrderHintFromMedia(entry.node, "before_current", entry.relationType, beforeOffsets.get(Number(entry.node.id)) || -0.08)),
            main_next: mainNext ? buildWatchOrderHintFromMedia(mainNext, "main_next", "SEQUEL", 0.1) : null,
            before_next: limitedStoryMovies
                .map((entry) => buildWatchOrderHintFromMedia(entry.node, "story_movie", entry.relationType, offsets.get(Number(entry.node.id)) || 0.05)),
            optional: limitedOptional
                .map((entry) => buildWatchOrderHintFromMedia(entry.node, "optional", entry.relationType, offsets.get(Number(entry.node.id)) || 0.07)),
            cached_at: Date.now()
        };

        if (!result.main_next && result.before_current.length === 0 && result.before_next.length === 0 && result.optional.length === 0) return null;
        return result;
    } catch (e) {
        console.warn("[Watchlist] Could not fetch watch-order hint:", e);
        return null;
    }
}

function isPillNearCompletion(pill) {
    const watched = Number(pill?.eps ?? pill?.cr_eps);
    const total = Number(pill?.total_eps);
    if (!Number.isFinite(watched) || !Number.isFinite(total) || total <= 0) return false;

    const remaining = total - watched;
    return watched > 0 && remaining >= 0 && remaining <= 2;
}

function buildSequelHintFromMedia(media) {
    return buildWatchOrderHintFromMedia(media, "main_next", "SEQUEL", 0.1);
}

function buildSequelPillFromHint(sourcePill, hint) {
    if (!sourcePill || !hint?.anilist_id || !sourcePill.group_id) return null;

    const hintType = hint.watch_order_type || "main_next";
    const hintKey = `watch-order:${sourcePill.group_id}:${hintType}:${hint.anilist_id}`;
    const currentOrder = Number(sourcePill.group_order);
    return {
        series_id: hintKey.replace(/[^a-zA-Z0-9_-]/g, "_"),
        hint_source_series_id: sourcePill.series_id,
        anilist_id: hint.anilist_id,
        mal_id: hint.mal_id || null,
        title: hint.title || "Untitled Sequel",
        cover: hint.cover || null,
        coverLg: hint.coverLg || hint.cover || null,
        eps: 0,
        total_eps: hint.total_eps || "?",
        status: hint.watch_order_status || (hintType === "main_next" ? "sequel" : "optional"),
        action: hint.watch_order_action || (hintType === "main_next" ? "Sequel" : "Optional"),
        is_new: false,
        is_airing: Boolean(hint.is_airing || hint.status_source === "RELEASING"),
        has_new_ep: false,
        is_delayed: false,
        is_sequel_hint: true,
        is_watch_order_hint: true,
        watch_order_type: hintType,
        watch_order_label: hint.watch_order_label || (hintType === "main_next" ? "Sequel" : "Optional"),
        relation_type: hint.relation_type || null,
        format: hint.format || null,
        source: "AniList",
        score: hint.score || null,
        popularity: hint.popularity || null,
        description: hint.description || null,
        group_id: sourcePill.group_id,
        group_title: sourcePill.group_title,
        group_label: sourcePill.group_label,
        group_order: Number.isFinite(currentOrder) ? currentOrder + (Number(hint.group_order_offset) || 0.1) : 999
    };
}

function publishSequelHintPill(sourcePill, hint) {
    const sequelPill = buildSequelPillFromHint(sourcePill, hint);
    if (!sequelPill) return false;
    if (hasMediaInMemoryOrSession(sequelPill.anilist_id, sequelPill.mal_id)) return false;

    const hintKey = `watch-order:${sourcePill.group_id}:${sequelPill.watch_order_type || "main_next"}:${sequelPill.anilist_id}`;
    if (queuedSequelHintKeys.has(hintKey)) return false;
    queuedSequelHintKeys.add(hintKey);

    syncSessionState.feed.push(sequelPill);
    broadcastToPopup("PILL_UPDATE", { stats: stats, pill: sequelPill });
    return true;
}

function publishWatchOrderHintPills(sourcePill, watchOrderHint) {
    if (!watchOrderHint) return false;
    let published = false;
    const hints = [
        ...(watchOrderHint.before_current || []),
        ...(watchOrderHint.before_next || []),
        ...(watchOrderHint.optional || []),
        watchOrderHint.main_next
    ].filter(Boolean).sort((a, b) => {
        const aOffset = Number(a.group_order_offset);
        const bOffset = Number(b.group_order_offset);
        const safeA = Number.isFinite(aOffset) ? aOffset : 0.1;
        const safeB = Number.isFinite(bOffset) ? bOffset : 0.1;
        if (safeA !== safeB) return safeA - safeB;
        return String(a.title || '').localeCompare(String(b.title || ''));
    });

    hints.forEach((hint) => {
        if (publishSequelHintPill(sourcePill, hint)) published = true;
    });
    return published;
}

async function filterWatchOrderHintAgainstTrackedEntries(watchOrderHint) {
    if (!watchOrderHint) return null;

    const keepList = async (list = []) => {
        const kept = [];
        for (const entry of list) {
            if (!entry) continue;
            if (await isMediaAlreadyTracked(entry.anilist_id, entry.mal_id)) continue;
            kept.push(entry);
        }
        return kept;
    };

    let mainNext = watchOrderHint.main_next || null;
    if (mainNext && await isMediaAlreadyTracked(mainNext.anilist_id, mainNext.mal_id)) {
        mainNext = null;
    }

    const filtered = {
        ...watchOrderHint,
        main_next: mainNext,
        before_current: await keepList(watchOrderHint.before_current || []),
        before_next: await keepList(watchOrderHint.before_next || []),
        optional: await keepList(watchOrderHint.optional || [])
    };

    if (!filtered.main_next && filtered.before_current.length === 0 && filtered.before_next.length === 0 && filtered.optional.length === 0) {
        return null;
    }

    return filtered;
}

function saveSequelHintForPill(sourcePill, hint) {
    if (!sourcePill?.series_id || !syncMemory?.[sourcePill.series_id] || !hint?.anilist_id) return;
    syncMemory[sourcePill.series_id] = {
        ...syncMemory[sourcePill.series_id],
        sequel_hint: hint
    };
    chrome.storage.local.set({ syncMemory });
}

function saveWatchOrderHintForPill(sourcePill, watchOrderHint) {
    if (!sourcePill?.series_id || !syncMemory?.[sourcePill.series_id] || !watchOrderHint) return;
    syncMemory[sourcePill.series_id] = {
        ...syncMemory[sourcePill.series_id],
        sequel_hint: watchOrderHint.main_next || syncMemory[sourcePill.series_id]?.sequel_hint,
        watch_order_hint: watchOrderHint
    };
    chrome.storage.local.set({ syncMemory });
}

function removeWatchOrderHintFromMemory(sourceSeriesId, hintAniListId) {
    if (!sourceSeriesId || !hintAniListId || !syncMemory?.[sourceSeriesId]) return false;
    const sourceEntry = syncMemory[sourceSeriesId];
    const watchOrderHint = sourceEntry.watch_order_hint;
    let changed = false;

    const stripList = (list = []) => {
        const filtered = list.filter((entry) => Number(entry?.anilist_id) !== Number(hintAniListId));
        if (filtered.length !== list.length) changed = true;
        return filtered;
    };

    let nextMain = watchOrderHint?.main_next || null;
    if (nextMain && Number(nextMain.anilist_id) === Number(hintAniListId)) {
        nextMain = null;
        changed = true;
    }

    const nextWatchOrderHint = watchOrderHint ? {
        ...watchOrderHint,
        main_next: nextMain,
        before_current: stripList(watchOrderHint.before_current || []),
        before_next: stripList(watchOrderHint.before_next || []),
        optional: stripList(watchOrderHint.optional || [])
    } : null;

    let nextSequelHint = sourceEntry.sequel_hint || null;
    if (nextSequelHint && Number(nextSequelHint.anilist_id) === Number(hintAniListId)) {
        nextSequelHint = null;
        changed = true;
    }

    if (!changed) return false;

    syncMemory[sourceSeriesId] = {
        ...sourceEntry,
        sequel_hint: nextSequelHint,
        watch_order_hint: nextWatchOrderHint
    };
    chrome.storage.local.set({ syncMemory });
    return true;
}

function removeWatchOrderHintFromSession(sourceSeriesId, hintAniListId) {
    if (!sourceSeriesId || !hintAniListId) return false;
    let changed = false;

    const stripList = (list = []) => {
        const filtered = list.filter((entry) => Number(entry?.anilist_id) !== Number(hintAniListId));
        if (filtered.length !== list.length) changed = true;
        return filtered;
    };

    syncSessionState.feed = (syncSessionState.feed || []).map((entry) => {
        if (!entry || entry.series_id !== sourceSeriesId) return entry;

        const watchOrderHint = entry.watch_order_hint || null;
        let nextMain = watchOrderHint?.main_next || null;
        if (nextMain && Number(nextMain.anilist_id) === Number(hintAniListId)) {
            nextMain = null;
            changed = true;
        }

        const nextWatchOrderHint = watchOrderHint ? {
            ...watchOrderHint,
            main_next: nextMain,
            before_current: stripList(watchOrderHint.before_current || []),
            before_next: stripList(watchOrderHint.before_next || []),
            optional: stripList(watchOrderHint.optional || [])
        } : null;

        let nextSequelHint = entry.sequel_hint || null;
        if (nextSequelHint && Number(nextSequelHint.anilist_id) === Number(hintAniListId)) {
            nextSequelHint = null;
            changed = true;
        }

        return {
            ...entry,
            sequel_hint: nextSequelHint,
            watch_order_hint: nextWatchOrderHint
        };
    });

    return changed;
}

async function queueSequelHintForPill(pill, options = {}) {
    if (syncSessionState.target !== "Watchlist" || !pill || (!options.allowHintSource && pill.is_sequel_hint) || !pill.anilist_id || !pill.group_id) return;

    const sourceHintKey = `watch-order-source:${pill.series_id}:${pill.anilist_id}`;
    const cachedWatchOrderHint = pill.watch_order_hint || syncMemory?.[pill.series_id]?.watch_order_hint;
    if (cachedWatchOrderHint && (cachedWatchOrderHint?.main_next?.anilist_id || cachedWatchOrderHint?.before_current?.length || cachedWatchOrderHint?.before_next?.length || cachedWatchOrderHint?.optional?.length)) {
        if (queuedSequelHintKeys.has(sourceHintKey)) return;
        queuedSequelHintKeys.add(sourceHintKey);
        const filteredCachedHint = await filterWatchOrderHintAgainstTrackedEntries(cachedWatchOrderHint);
        if (!filteredCachedHint) return;
        publishWatchOrderHintPills(pill, filteredCachedHint);
        return;
    }

    const cachedHint = pill.sequel_hint || syncMemory?.[pill.series_id]?.sequel_hint;
    if (cachedHint?.anilist_id) {
        if (queuedSequelHintKeys.has(sourceHintKey)) return;
        queuedSequelHintKeys.add(sourceHintKey);
        publishSequelHintPill(pill, cachedHint);
        return;
    }

    const shouldCheck = Boolean(options.force || isPillNearCompletion(pill));
    const eligibleStatus = pill?.status === "watching" || (options.force && pill?.status === "completed");
    if (!eligibleStatus || !shouldCheck) return;
    if (queuedSequelHintKeys.has(sourceHintKey)) return;
    queuedSequelHintKeys.add(sourceHintKey);

    const watchOrderHint = await fetchWatchOrderHint(pill.anilist_id, {
        includeUndatedSideStories: false,
        includeNextNeighborhood: true,
        maxSideEntries: 6
    });
    const filteredWatchOrderHint = await filterWatchOrderHintAgainstTrackedEntries(watchOrderHint);
    if (!filteredWatchOrderHint || (!filteredWatchOrderHint?.main_next?.anilist_id && !filteredWatchOrderHint?.before_current?.length && !filteredWatchOrderHint?.before_next?.length && !filteredWatchOrderHint?.optional?.length)) return;

    if (!options.skipPersist) saveWatchOrderHintForPill(pill, filteredWatchOrderHint);
    publishWatchOrderHintPills(pill, filteredWatchOrderHint);
}

function getVisibleManualPills(memory) {
    return Object.entries(memory)
        .filter(([, entry]) => entry && entry.manual_added && !isHiddenEntry(entry))
        .map(([seriesId, entry]) => buildManualPill(seriesId, entry));
}

function getActiveSeriesStoredPills(memory, activeKeys, activeSeriesIds, activeSeriesMeta = new Map(), forcedKeys = new Set()) {
    let repairedHiddenSpecialBleed = false;
    const pills = Object.entries(memory)
        .filter(([seriesId, entry]) => {
            if (forcedKeys.has(seriesId) || entry.show_in_watchlist) return true;
            if (!entry || entry.manual_added || isHiddenEntry(entry) || activeKeys.has(seriesId)) return false;
            return entry.cr_series_id && activeSeriesIds.has(entry.cr_series_id) && (entry.status === 'watching' || entry.status === 'completed');
        })
        .map(([seriesId, entry]) => {
            if (repairHiddenSpecialProgressBleed(seriesId, entry)) {
                repairedHiddenSpecialBleed = true;
                memory[seriesId] = entry;
            }
            const isActiveOnCrunchyroll = Boolean(entry.cr_series_id && activeSeriesIds.has(entry.cr_series_id));
            const action = forcedKeys.has(seriesId)
                ? "Current"
                : (entry.show_in_watchlist && !isActiveOnCrunchyroll
                    ? "Cached Entry"
                    : (entry.status === 'watching' ? "Watching" : (hasUserRating(entry) ? "Completed" : "Needs Rating")));
            const activeMeta = activeSeriesMeta.get(entry.cr_series_id) || {};
            return attachCrunchyrollGroup(
                buildStoredPill(seriesId, entry, action),
                entry.cr_series_id,
                activeMeta.title || entry.cr_series_title || entry.title,
                entry.cr_season_sequence
            );
        })
        .sort((a, b) => {
            const titleCompare = String(a.group_title || a.title || '').localeCompare(String(b.group_title || b.title || ''));
            if (titleCompare !== 0) return titleCompare;
            return (Number(a.group_order) || 999) - (Number(b.group_order) || 999);
        });
    if (repairedHiddenSpecialBleed) chrome.storage.local.set({ syncMemory: memory });
    return pills;
}

function isCrunchyrollSpecialMeta(meta, item) {
    const haystack = [
        meta?.season_title,
        meta?.episode,
        meta?.episode_number,
        item?.panel?.title
    ].filter(Boolean).join(' ').toLowerCase();
    const sequenceNumber = Number(meta?.sequence_number);

    return sequenceNumber === 0
        || /\b(ova|oad|special|recap|extra|extras|movie|film)\b/.test(haystack)
        || /\bsp\d*\b/.test(haystack)
        || /\d+\.\d+/.test(haystack);
}

function looksLikeStandaloneOverflowSpecial(item, meta, progress, totalEpisodes = 0) {
    const title = (item?.panel?.title || item?.title || "").trim().toLowerCase();
    if (!title || /\b(ep|episode)\b/.test(title)) return false;
    if (isCrunchyrollSpecialMeta(meta, item)) return true;

    const total = Number(totalEpisodes || 0);
    if (!(Number.isFinite(total) && total > 0)) return false;

    const watchedRel = Number(progress?.watchedRel);
    const relEpisode = Number(meta?.episode_number || meta?.episode);
    return (Number.isFinite(watchedRel) && watchedRel > total)
        || (Number.isFinite(relEpisode) && relEpisode > total);
}

function getHiddenSpecialEntryKey(baseUniqueKey) {
    if (!baseUniqueKey) return null;
    if (isHiddenEntry(syncMemory?.[`${baseUniqueKey}_OVA`])) return `${baseUniqueKey}_OVA`;
    if (isHiddenEntry(syncMemory?.[baseUniqueKey])) return baseUniqueKey;
    return null;
}

function isUnstartedCrunchyrollItem(item, progress) {
    return progress && progress.playhead === 0 && progress.watchedAbs === 0 && progress.status === 'plan_to_watch' && !item?.fully_watched;
}

function shouldUseHistoryForWatchlistItem(watchlistItem, historyItem) {
    if (!watchlistItem || !historyItem) return false;

    const watchMeta = getCrunchyrollItemMeta(watchlistItem);
    const historyMeta = getCrunchyrollItemMeta(historyItem);
    const watchProgress = extractWatchProgress(watchlistItem, watchMeta);
    const historyProgress = extractWatchProgress(historyItem, historyMeta);

    const watchTitle = (watchlistItem?.panel?.title || watchlistItem?.title || "").trim().toLowerCase();
    const historyTitle = (historyItem?.panel?.title || historyItem?.title || "").trim().toLowerCase();
    const titlesDiffer = Boolean(historyTitle && watchTitle && historyTitle !== watchTitle);

    if (looksLikeStandaloneOverflowSpecial(historyItem, historyMeta, historyProgress, Number(watchMeta?.episode_number || watchMeta?.episode || 0))) {
        return true;
    }

    if (historyProgress.playhead > 0 && historyProgress.currentAbs >= watchProgress.currentAbs) {
        return true;
    }

    if (titlesDiffer && historyProgress.currentAbs >= watchProgress.currentAbs) {
        return true;
    }

    return false;
}

function findStoredMainEntryForCrunchyroll(memory, rawSeriesId, rawSeries, excludedKey = null) {
    const cleanRawSeries = sanitizeTitle(rawSeries).toLowerCase();
    const allEntries = Object.entries(memory)
        .filter(([seriesId, entry]) => {
            if (!entry || isHiddenEntry(entry) || entry.manual_added || seriesId === excludedKey || seriesId.endsWith('_OVA')) return false;
            if (["OVA", "SPECIAL", "MOVIE", "ONA"].includes(entry.format)) return false;
            return true;
        });

    const exactSeriesEntries = rawSeriesId
        ? allEntries.filter(([, entry]) => entry.cr_series_id === rawSeriesId)
        : [];

    const titleFallbackEntries = exactSeriesEntries.length === 0
        ? allEntries.filter(([, entry]) => {
            if (!cleanRawSeries) return false;
            const titleCandidates = [
                entry.cr_series_title,
                entry.cr_season_title,
                entry.title
            ].filter(Boolean).map((title) => sanitizeTitle(title).toLowerCase());
            return titleCandidates.some((title) => title === cleanRawSeries || title.includes(cleanRawSeries) || cleanRawSeries.includes(title));
        })
        : [];

    const entries = (exactSeriesEntries.length > 0 ? exactSeriesEntries : titleFallbackEntries)
        .sort(([, a], [, b]) => {
            const getScore = (entry) => {
                let score = 0;
                if (entry.status === 'watching') score += 5000;
                else if (entry.status === 'completed') score += 3000;
                else if (entry.status === 'rewatching') score += 2500;
                else if (entry.status === 'plan_to_watch') score -= 1000;
                if (entry.airing || entry.status_source === 'RELEASING') score += 800;
                score += (Number(entry.cr_season_sequence) || 0) * 50;
                score += Number(entry.eps) || 0;
                return score;
            };
            return getScore(b) - getScore(a);
        });

    if (entries.length === 0) return null;
    return { seriesId: entries[0][0], entry: entries[0][1] };
}

function buildForcedCurrentStoredPill(seriesId, entry, rawSeries = "") {
    if (!seriesId || !entry) return null;
    return attachCrunchyrollGroup(
        {
            ...entry,
            series_id: seriesId,
            action: "Current",
            is_new: false,
            is_airing: isAiringEntry(entry),
            has_new_ep: Boolean(entry.has_new_ep),
            is_delayed: Boolean(entry.is_delayed)
        },
        entry.cr_series_id || null,
        rawSeries || entry.cr_series_title || entry.title || "",
        entry.cr_season_sequence || null
    );
}

function getCrunchyrollHistoryEvidenceKey(rawSeriesId, seasonNum) {
    const parsedSeason = Number(seasonNum);
    if (!rawSeriesId || !Number.isFinite(parsedSeason)) return null;
    return `${rawSeriesId}_S${parsedSeason}`;
}

async function buildCrunchyrollHistoryCompletionEvidence(rawHistory, relevantSeriesIds = new Set()) {
    const evidence = new Map();
    const relevantIds = relevantSeriesIds instanceof Set ? relevantSeriesIds : new Set(relevantSeriesIds || []);
    const items = Array.isArray(rawHistory)
        ? rawHistory.slice(0, 100).sort((a, b) => getCrunchyrollHistoryTime(b) - getCrunchyrollHistoryTime(a))
        : [];

    let fallbackHydrations = 0;
    const fallbackHydrationLimit = 24;

    for (let item of items) {
        let candidate = item;
        let meta = getCrunchyrollItemMeta(candidate);
        let rawSeriesId = meta?.series_id || candidate?.parent_id || null;
        const relevantByParent = rawSeriesId && (relevantIds.size === 0 || relevantIds.has(rawSeriesId));

        if (relevantByParent && (!meta || (!meta.series_id && !meta.series_title))) {
            candidate = await hydrateCrunchyrollHistoryItem(candidate);
            meta = getCrunchyrollItemMeta(candidate);
            rawSeriesId = meta?.series_id || candidate?.parent_id || rawSeriesId;
        } else if (!relevantByParent && fallbackHydrations < fallbackHydrationLimit && candidate?.id) {
            candidate = await hydrateCrunchyrollHistoryItem(candidate);
            fallbackHydrations++;
            meta = getCrunchyrollItemMeta(candidate);
            rawSeriesId = meta?.series_id || candidate?.parent_id || null;
        }

        if (!rawSeriesId || (relevantIds.size > 0 && !relevantIds.has(rawSeriesId))) continue;
        if (!meta || (!meta.series_id && !meta.series_title && !candidate.parent_id)) continue;

        const seasonNum = getCrunchyrollSeasonNumber(meta);
        const key = getCrunchyrollHistoryEvidenceKey(rawSeriesId, seasonNum);
        if (!key) continue;

        const progress = extractWatchProgress(candidate, meta);
        const completedRel = progress.status === 'completed' ? getFiniteEpisodeNumber(progress.watchedRel) : null;
        const touchedRel = getFiniteEpisodeNumber(progress.currentRel ?? progress.watchedRel);
        const previous = evidence.get(key) || {
            rawSeriesId,
            seasonNum,
            latestDate: 0,
            maxCompletedEpisode: 0,
            maxTouchedEpisode: 0,
            hasCompletedEpisode: false
        };

        previous.latestDate = Math.max(previous.latestDate, getCrunchyrollHistoryTime(candidate));
        if (completedRel !== null) {
            previous.maxCompletedEpisode = Math.max(previous.maxCompletedEpisode || 0, completedRel);
            previous.hasCompletedEpisode = true;
        }
        if (touchedRel !== null) {
            previous.maxTouchedEpisode = Math.max(previous.maxTouchedEpisode || 0, touchedRel);
        }

        evidence.set(key, previous);
    }

    return evidence;
}

function getRolloverCompletionCandidates(memory, queuedTasks) {
    const candidates = [];
    for (const task of queuedTasks) {
        if (!task.rawSeriesId) continue;
        const activeSeason = Number(task.seasonNum);
        if (!Number.isFinite(activeSeason) || activeSeason <= 1) continue;

        for (const [seriesId, entry] of Object.entries(memory)) {
            if (!entry || isHiddenEntry(entry) || entry.manual_added || entry.cr_series_id !== task.rawSeriesId) continue;
            if (seriesId.endsWith('_OVA') || ["OVA", "SPECIAL", "MOVIE", "ONA"].includes(entry.format)) continue;
            if (entry.status_locked && entry.status !== 'watching' && entry.status !== 'completed') continue;

            const entrySeason = Number(entry.cr_season_sequence);
            const totalEps = Number(entry.total_eps);
            const currentEps = Number(entry.eps);
            const isQueuedForNormalProcessing = queuedTasks.some((queuedTask) => taskMatchesEntry(queuedTask, seriesId, entry));
            if (isQueuedForNormalProcessing) continue;
            if (!Number.isFinite(entrySeason) || entrySeason >= activeSeason) continue;
            if (!Number.isFinite(totalEps) || totalEps <= 0 || !Number.isFinite(currentEps)) continue;
            if (entry.status === 'completed' && currentEps >= totalEps) continue;

            candidates.push({ task, seriesId, entry, entrySeason, totalEps, currentEps });
        }
    }
    return candidates;
}

function completeRolledOverSeasons(memory, queuedTasks, historyEvidence = null, rolloverCandidates = null) {
    const completed = [];
    const hasHistoryEvidence = historyEvidence instanceof Map;
    const candidates = rolloverCandidates || getRolloverCompletionCandidates(memory, queuedTasks);

    for (const candidate of candidates) {
        const { task, seriesId, entry, entrySeason, totalEps, currentEps } = candidate;
        const evidenceKey = getCrunchyrollHistoryEvidenceKey(task.rawSeriesId, entrySeason);
        const evidence = evidenceKey && hasHistoryEvidence ? historyEvidence.get(evidenceKey) : null;
        const nextStartedAbs = Number(task?.progress?.currentAbs ?? task?.progress?.watchedAbs ?? 0);
        const nextStartedRel = Number(task?.progress?.currentRel ?? task?.progress?.watchedRel ?? 0);
        const nextSeasonClearlyStarted = Number.isFinite(nextStartedAbs) && nextStartedAbs > 0
            || Number.isFinite(nextStartedRel) && nextStartedRel > 0;
        const previousSeasonAtFinishLine = Number.isFinite(Number(currentEps)) && Number(currentEps) >= Math.max(1, totalEps - 1);
        const fallbackRolloverCompletion = !hasHistoryEvidence
            ? (nextSeasonClearlyStarted && previousSeasonAtFinishLine)
            : (!evidence && nextSeasonClearlyStarted && previousSeasonAtFinishLine);

        if (hasHistoryEvidence) {
            const hasStrongHistoryCompletion = Boolean(
                evidence
                && evidence.hasCompletedEpisode
                && Number(evidence.maxCompletedEpisode || 0) >= totalEps
            );
            if (!hasStrongHistoryCompletion && !fallbackRolloverCompletion) continue;
        } else if (!fallbackRolloverCompletion) {
            continue;
        }

        entry.eps = totalEps;
        entry.status = 'completed';
        entry.has_new_ep = false;
        entry.new_ep_count = 0;
        entry.is_delayed = false;
        clearFutureBroadcastState(entry);
        if (Number.isFinite(Number(entry.offset))) {
            entry.cr_eps = totalEps + Number(entry.offset);
        } else if (!Number.isFinite(Number(entry.cr_eps)) || Number(entry.cr_eps) < totalEps) {
            entry.cr_eps = totalEps;
        }

        memory[seriesId] = entry;
        completed.push({ seriesId, entry });
    }

    return completed;
}

async function completeOverflowParentSeason(parentCompletion, task) {
    if (!parentCompletion?.seriesId) return null;

    const entry = syncMemory[parentCompletion.seriesId];
    if (!entry || isHiddenEntry(entry)) return null;

    const total = getFiniteEpisodeNumber(parentCompletion.total) ?? getFiniteEpisodeNumber(entry.total_eps);
    if (total === null || total <= 0) return null;

    const wasAlreadyCompleted = entry.status === 'completed' && getFiniteEpisodeNumber(entry.eps) !== null && Number(entry.eps) >= total;
    entry.eps = total;
    entry.status = 'completed';
    entry.status_locked = entry.status_locked || false;
    entry.has_new_ep = false;
    entry.new_ep_count = 0;
    entry.new_ep_count_source = null;
    entry.is_delayed = false;
    entry.airing = false;
    clearFutureBroadcastState(entry);

    const offset = Number(entry.offset);
    entry.cr_eps = Number.isFinite(offset) ? total + offset : Math.max(total, getFiniteEpisodeNumber(entry.cr_eps) || total);
    syncMemory[parentCompletion.seriesId] = entry;
    await chrome.storage.local.set({ syncMemory });

    if (!wasAlreadyCompleted) {
        try {
            await pushSyncUpdate(entry.anilist_id, entry.mal_id, total, 'completed', null);
        } catch (e) {
            console.error("[Sync Engine] Overflow parent completion push failed:", e);
        }
    }

    return attachCrunchyrollGroup(
        buildStoredPill(parentCompletion.seriesId, entry, wasAlreadyCompleted ? "Completed" : "Updated"),
        entry.cr_series_id || task?.rawSeriesId,
        entry.cr_series_title || task?.rawSeries || entry.title,
        entry.cr_season_sequence || task?.seasonNum
    );
}

async function startQueueWorker(options = {}) {
    if (isProcessing) return;
    console.log(`[Sync Engine] [Queue Worker] Initializing sync queue worker. Queue size: ${processQueue.length}`);
    isProcessing = true;
    syncCancelRequested = false;
    const workerRunId = ++syncWorkerRunId;
    const shouldStopSyncWorker = () => syncCancelRequested || workerRunId !== syncWorkerRunId;

    while (processQueue.length > 0 && !shouldStopSyncWorker()) {
        const task = processQueue.shift();
        if (shouldStopSyncWorker()) break;
        const baseSeriesId = task.series_id || task.rawSeries;
        let crWatched = task.progress.watchedAbs;
        const crCurrent = Number.isFinite(Number(task.progress.currentAbs)) ? Number(task.progress.currentAbs) : crWatched;
        const relCurrent = Number.isFinite(Number(task.progress.currentRel)) ? Number(task.progress.currentRel) : task.progress.watchedRel;
        let finalStatus = task.progress.status;

        console.log(`[Sync Engine] [Queue Worker] Processing task: "${task.rawSeries}". Source: ${task.source}, crWatched: ${crWatched}, crCurrent: ${crCurrent}, relCurrent: ${relCurrent}, status: ${finalStatus}`);
        broadcastToPopup("SYNC_LOG", { text: `Processing: ${task.rawSeries}...` });

        let mem = syncMemory[baseSeriesId];
        let hasChanges = false;
        if (mem) {
            const identityChanged = applyCrunchyrollTaskIdentity(mem, task);
            const progressChanged = hasForwardCachedTaskProgress(mem, task);
            hasChanges = progressChanged;
            if (identityChanged) {
                syncMemory[baseSeriesId] = mem;
                chrome.storage.local.set({ syncMemory: syncMemory });
            }
        }
        if (
            finalStatus === 'completed'
            && mem
            && !mem.status_locked
            && getFiniteEpisodeNumber(mem.total_eps) === null
            && isAiringCandidateForEpisodeAlerts(mem)
        ) {
            finalStatus = 'watching';
        }
        let expectedStatus = (mem && mem.status_locked) ? mem.status : finalStatus;

        if (task.source === 'History' && mem && Number.isFinite(Number(mem.cr_eps)) && Number(mem.cr_eps) > crWatched) {
            console.log(`[Sync Engine] [Queue Worker] Skipping task for "${task.rawSeries}". Cached progress (${mem.cr_eps}) is newer than history progress (${crWatched}).`);
            stats.skipped++;
            syncSessionState.stats = stats;
            broadcastToPopup("SYNC_LOG", { text: `History item is older than cached progress. Keeping cache.` });

            const historyPill = attachCrunchyrollGroup(
                { ...mem, series_id: baseSeriesId, action: "Up To Date", is_new: false, is_airing: mem.airing, has_new_ep: mem.has_new_ep, is_delayed: mem.is_delayed },
                mem.cr_series_id || task.rawSeriesId,
                task.rawSeries,
                mem.cr_season_sequence || task.seasonNum
            );
            syncSessionState.feed.push(historyPill);
            broadcastToPopup("PILL_UPDATE", { stats: stats, pill: historyPill });
            if (shouldStopSyncWorker()) break;
            await sleep(20);
            continue;
        }

        if (
            !hasChanges
            && mem
            && mem.cr_eps !== undefined
            && mem.cr_eps === crWatched
            && mem.status === expectedStatus
        ) {
            console.log(`[Sync Engine] [Queue Worker] Skipping task for "${task.rawSeries}". Cached state matches current progress (${crWatched}) and status (${expectedStatus}).`);
            if (!mem.anilist_id && mem.mal_id) {
                executeAniListQuery(`query ($id: Int) { Media(idMal: $id, type: ANIME) { id } }`, { id: parseInt(mem.mal_id) })
                    .then(data => {
                        if (data.data && data.data.Media && data.data.Media.id) {
                            mem.anilist_id = data.data.Media.id;
                            syncMemory[baseSeriesId] = mem;
                            chrome.storage.local.set({ syncMemory: syncMemory });
                        }
                    }).catch(() => {});
            }
            // --- NEW: Catch-All Jikan Fix for Cached '?' Shows ---
            let forcedUIUpdate = false;
            if ((!mem.total_eps || mem.total_eps === "?") && mem.mal_id) {
                if (Date.now() > (typeof malCooldownUntil !== 'undefined' ? malCooldownUntil : 0)) {
                    try {
                        let jikanRes = await fetch(`https://api.jikan.moe/v4/anime/${mem.mal_id}`);
                        if (jikanRes.status === 429) {
                            malCooldownUntil = Date.now() + 10000;
                        } else if (jikanRes.ok) {
                            let jikanData = await jikanRes.json();
                            if (jikanData.data && jikanData.data.episodes) {
                                mem.total_eps = jikanData.data.episodes;
                                forcedUIUpdate = true;
                            }
                        }
                        await new Promise(r => setTimeout(r, 350)); // Respect rate limit
                    } catch (e) {}
                }
            }
            if (forcedUIUpdate) chrome.storage.local.set({ syncMemory: syncMemory });
            // --- NEW: SILENT NEW EPISODE CHECK FOR FAST-CACHE ---
            let didSilentFetch = false;
            let currentAbs = task.progress.currentAbs;
            if (mem.offset !== undefined) {
                 currentAbs = currentAbs - mem.offset;
                 if (currentAbs < 0) currentAbs = 0;
            }
            const taskLocalWatchedForAlerts = getTaskLocalWatchedProgress(task, mem);
            const newEpisodeProgressCandidates = buildNewEpisodeProgressCandidates(
                mem,
                taskLocalWatchedForAlerts ?? currentAbs,
                task.progress.currentAbs,
                crWatched
            );

            const finaleLatest = getCrunchyrollLatestEpisode(baseSeriesId, mem)?.episodeNumber
                ?? task.crLatestEpisode;
            const shouldCheckCrunchyrollFinale = isCaughtUpForCrunchyrollFinale(mem, finaleLatest, currentAbs);
            if (mem.airing || mem.status === "RELEASING" || shouldCheckCrunchyrollFinale) {
                if (applyCrunchyrollNewEpisodeAlert(baseSeriesId, mem, currentAbs, mem, newEpisodeProgressCandidates, { episodeNumber: task.crLatestEpisode, lastPublic: task.crLatestPublicAt })) {
                    if (currentNewEpisodeAlertSource === 'crunchyroll') {
                        const animeScheduleState = await maybeFetchAnimeScheduleState(mem, mem);
                        if (animeScheduleState) applyAnimeScheduleState(mem, animeScheduleState, newEpisodeProgressCandidates);
                    }
                    syncMemory[baseSeriesId] = mem;
                    chrome.storage.local.set({ syncMemory: syncMemory });
                } else {
                let animeScheduleState = null;
                try {
                    animeScheduleState = await maybeFetchAnimeScheduleState(mem, mem);
                    if (animeScheduleState && currentNewEpisodeAlertSource !== 'japanese' && !animeScheduleState.isDelayed && hasStoredAnimeScheduleDelay(mem)) {
                        clearAnimeScheduleDelayState(mem);
                        mem.anime_schedule_status = animeScheduleState.status || null;
                        mem.broadcast = getCrunchyrollBroadcastLabel(mem);
                        mem.broadcast_source = 'crunchyroll';
                    } else if (animeScheduleState && (currentNewEpisodeAlertSource === 'japanese' || animeScheduleState.isDelayed)) {
                        applyAnimeScheduleState(mem, animeScheduleState, newEpisodeProgressCandidates);
                    } else if (currentNewEpisodeAlertSource !== 'japanese') {
                        animeScheduleState = null;
                    }
                } catch (e) {}
                if (animeScheduleState) {
                    didSilentFetch = true;
                    if (!animeScheduleState.isDelayed && currentNewEpisodeAlertSource === 'japanese') finalizeCompletedReleaseState(mem);
                } else {
                const isAlreadyBehind = (mem.available_eps !== undefined && mem.available_eps > currentAbs);
                const nowUnix = Math.floor(Date.now() / 1000);

                if (isAlreadyBehind) {
                    setNewEpisodeState(mem, mem.available_eps, newEpisodeProgressCandidates, 'japanese');
                    mem.is_delayed = false;
                    finalizeCompletedReleaseState(mem);
                } else {
                    let isTimeForNewEp = false;

                    if (mem.next_airing_time) {
                        isTimeForNewEp = isPastReleaseBuffer(mem.next_airing_time, nowUnix);
                    } else {
                        const expectedAt = getExpectedReleaseTime(mem, 'japanese');
                        const lastCheck = mem.last_silent_check || 0;
                        isTimeForNewEp = expectedAt !== null
                            ? isPastReleaseBuffer(expectedAt, nowUnix)
                            : (nowUnix - lastCheck) > RELEASE_DELAY_BUFFER_SECONDS;
                    }

                    if (isTimeForNewEp) {
                        try {
                            let freshData = null;
                            if (mem.anilist_id) {
                                const q = `query ($id: Int) { Media(id: $id, type: ANIME) { episodes status nextAiringEpisode { episode airingAt } } }`;
                                let data = await executeAniListQuery(q, { id: parseInt(mem.anilist_id) });
                                if (data.data && data.data.Media) {
                                    freshData = data.data.Media;
                                }
                            }
                            didSilentFetch = true;

                            if (freshData) {
                                // --- NEW: Patch missing total episodes ---
                                let memTarget = mem;
                                let forcedUIUpdate = false;
                                // 1. Try AniList first
                                if ((!memTarget.total_eps || memTarget.total_eps === "?") && freshData.episodes) {
                                    memTarget.total_eps = freshData.episodes;
                                    forcedUIUpdate = true;
                                }
                                // 2. If AniList failed, try Jikan (MyAnimeList) safely
                                else if ((!memTarget.total_eps || memTarget.total_eps === "?") && memTarget.mal_id) {
                                    if (Date.now() > (typeof malCooldownUntil !== 'undefined' ? malCooldownUntil : 0)) {
                                        try {
                                            let jikanRes = await fetch(`https://api.jikan.moe/v4/anime/${memTarget.mal_id}`);
                                            if (jikanRes.status === 429) {
                                                malCooldownUntil = Date.now() + 10000; // Back off for 10 seconds
                                            } else if (jikanRes.ok) {
                                                let jikanData = await jikanRes.json();
                                                if (jikanData.data && jikanData.data.episodes) {
                                                    memTarget.total_eps = jikanData.data.episodes;
                                                    forcedUIUpdate = true;
                                                    console.log(`[Sync Engine] Jikan fallback patched total episodes to ${jikanData.data.episodes}`);
                                                }
                                            }
                                        } catch (e) {
                                            console.error("Jikan background fetch failed", e);
                                        }
                                    }
                                }
                                if (forcedUIUpdate) chrome.storage.local.set({ syncMemory: syncMemory });
                                const previousAvailable = mem.available_eps;
                                let fAvail = getAniListAvailableEpisodeCount(freshData, previousAvailable);
                                let fNext = getAniListNextAiringTime(freshData, mem.next_airing_time);

                                let wasDelayed = false;
                                if (isFreshAiringDataDelayed(mem.next_airing_time, fAvail, previousAvailable, fNext, nowUnix)) wasDelayed = true;
                                const previousNextAiringTime = mem.next_airing_time;
                                mem.available_eps = fAvail;
                                mem.next_airing_time = fNext;
                                mem.last_silent_check = nowUnix;
                                mem.last_alert_count_check = nowUnix;
                                setNewEpisodeState(mem, fAvail, newEpisodeProgressCandidates, 'japanese');
                                updateReleaseTiming(mem, 'japanese', fAvail, previousNextAiringTime || nowUnix, fNext);
                                mem.is_delayed = wasDelayed;
                                finalizeCompletedReleaseState(mem);

                                syncMemory[baseSeriesId] = mem;
                                chrome.storage.local.set({ syncMemory: syncMemory });
                            }
                        } catch (e) { }
                    } else if (mem.available_eps !== undefined) {
                        setNewEpisodeState(mem, mem.available_eps, newEpisodeProgressCandidates, 'japanese');
                        mem.is_delayed = false;
                        finalizeCompletedReleaseState(mem);
                    }
                }
                }
                }
            } else {
                clearNewEpisodeState(mem);
                mem.is_delayed = false;
                clearFutureBroadcastState(mem);
            }
            // --- END NEW CHECK ---
            finalizeDueFinalEpisodeState(mem);
            normalizeStaleDelayState(mem);
            reconcileAvailableEpisodeState(mem, newEpisodeProgressCandidates, getEpisodeAlertReconcileSource(mem));
            syncMemory[baseSeriesId] = mem;
            chrome.storage.local.set({ syncMemory: syncMemory });

            stats.skipped++;
            syncSessionState.stats = stats;
            let updatePill = attachCrunchyrollGroup(
                { ...mem, series_id: baseSeriesId, action: "Up To Date", is_new: false, is_airing: isAiringEntry(mem), has_new_ep: mem.has_new_ep, is_delayed: mem.is_delayed },
                mem.cr_series_id || task.rawSeriesId,
                task.rawSeries,
                mem.cr_season_sequence || task.seasonNum
            );
            syncSessionState.feed.push(updatePill);
            broadcastToPopup("PILL_UPDATE", { stats: stats, pill: updatePill });
            queueSequelHintForPill(updatePill);

            if (shouldStopSyncWorker()) break;
            await sleep(20);
            continue;
        }

       let resolved = await resolveAnimeMatch(baseSeriesId, task.rawSeries, task.seasonTitle, task.seasonNum, task.year, crCurrent, relCurrent, task.episodeTitle, task.progress.isSpecial, task.rawSeriesId, task.seasonId, {
            allowHistoryLookup: task.source === 'Watchlist' || task.source === 'History'
        });
        if (shouldStopSyncWorker()) break;

        let animeData = resolved.animeData;
        let seriesId = resolved.seriesId;
        console.log(`[Sync Engine] [Queue Worker] Match resolution result for "${task.rawSeries}": matched: ${!!animeData}, seriesId: ${seriesId}`, animeData ? { title: animeData.title, mal_id: animeData.mal_id, anilist_id: animeData.anilist_id } : {});
        const relDelta = Number.isFinite(Number(relCurrent)) && Number.isFinite(Number(task.progress.watchedRel))
            ? Math.max(0, Number(relCurrent) - Number(task.progress.watchedRel))
            : null;
        const absDelta = Number.isFinite(Number(crCurrent)) && Number.isFinite(Number(crWatched))
            ? Math.max(0, Number(crCurrent) - Number(crWatched))
            : 0;
        const progressDelta = relDelta !== null ? relDelta : absDelta;
        let finalWatched = Math.max(0, Number(resolved.activeEps || 0) - progressDelta);
        if (animeData) applyCrunchyrollTaskIdentity(animeData, task);

        let currentAbs = task.progress.currentAbs;
        if (animeData && animeData.offset !== undefined) {
             currentAbs = task.progress.currentAbs - animeData.offset;
        }
        if (currentAbs < 0) currentAbs = 0;

        if (!animeData) {
            const knownCrunchyrollMatch = findCrunchyrollIdentityEntry(
                baseSeriesId,
                task.rawSeriesId,
                task.seasonNum,
                { ...task.progress, watchedAbs: crCurrent, currentAbs: crCurrent, watchedRel: relCurrent, currentRel: relCurrent, crLatestEpisode: task.crLatestEpisode },
                task.rawSeries,
                task.seasonId
            )
                || findOffsetBackedCrunchyrollEntry(baseSeriesId, task.rawSeriesId, task.seasonNum, crCurrent, task.rawSeries, task.seasonId);
            if (knownCrunchyrollMatch) {
                animeData = knownCrunchyrollMatch.animeData;
                seriesId = knownCrunchyrollMatch.seriesId;
                finalWatched = knownCrunchyrollMatch.activeEps;
                currentAbs = task.progress.currentAbs;
                if (animeData.offset !== undefined) {
                    currentAbs = task.progress.currentAbs - animeData.offset;
                }
                if (currentAbs < 0) currentAbs = 0;
                applyCrunchyrollTaskIdentity(animeData, task);
            }
        }

        if (!animeData) {
            const existingSeasonEntry = findExistingCrunchyrollSeasonEntry(baseSeriesId, task.rawSeriesId, task.seasonNum, task.seasonId, task.rawSeries);
            if (existingSeasonEntry) {
                stats.skipped++;
                syncSessionState.stats = stats;
                const storedPill = attachCrunchyrollGroup(
                    {
                        ...existingSeasonEntry.entry,
                        series_id: existingSeasonEntry.seriesId,
                        action: existingSeasonEntry.entry.status === 'completed' ? 'Completed' : 'Up To Date',
                        is_new: false,
                        is_airing: existingSeasonEntry.entry.airing,
                        has_new_ep: existingSeasonEntry.entry.has_new_ep,
                        is_delayed: existingSeasonEntry.entry.is_delayed
                    },
                    existingSeasonEntry.entry.cr_series_id || task.rawSeriesId,
                    task.rawSeries,
                    existingSeasonEntry.entry.cr_season_sequence || task.seasonNum
                );
                syncSessionState.feed.push(storedPill);
                broadcastToPopup("SYNC_LOG", { text: `Duplicate manual-link candidate suppressed; using cached ${task.rawSeries} entry.` });
                broadcastToPopup("PILL_UPDATE", { stats: stats, pill: storedPill });
                if (processQueue.length > 0 && !shouldStopSyncWorker()) await sleep(50);
                continue;
            }

            stats.failed++;
            syncSessionState.stats = stats;
            console.log(`[Sync Engine] [Queue Worker] Failed to find match for "${task.rawSeries}" in local database.`);
            broadcastToPopup("SYNC_LOG", { text: `Failed to find match in database.` });
            let fallbackTop10 = [];
            try {
                let cands = await fetchFromAnilist(task.searchQueries[0] || task.rawSeries, task.year, task.progress, true, sanitizeTitle(task.rawSeries), sanitizeTitle(task.seasonTitle), null);
                fallbackTop10 = cands || [];
            } catch (e) {}
            if (shouldStopSyncWorker()) break;

            const failedSeriesId = resolved.seriesId || baseSeriesId;
            let failPill = {
                series_id: failedSeriesId,
                title: task.rawSeries,
                cover: "https://via.placeholder.com/40x60/1a1a1a/ffffff?text=!",
                eps: finalWatched,
                cr_eps: crWatched,
                total_eps: "?",
                status: finalStatus,
                action: "Needs Manual Link",
                isError: true,
                top10: fallbackTop10,
                cr_series_id: task.rawSeriesId || null,
                cr_season_sequence: task.seasonNum || null,
                cr_season_id: task.seasonId || null,
                cr_base_unique_key: failedSeriesId !== baseSeriesId ? baseSeriesId : null,
                cr_combined_part: /_P(\d+)$/.test(failedSeriesId) ? parseInt(failedSeriesId.match(/_P(\d+)$/)[1], 10) : null,
                ...buildCrunchyrollGroupMeta(task.rawSeriesId, task.rawSeries, task.seasonNum)
            };
            syncSessionState.feed.push(failPill);
            addAuditLogEntry({
                type: "error",
                action: "Match failed",
                target: "Local",
                title: task.rawSeries,
                details: `Episode ${finalWatched}`,
                error: "Needs manual link"
            });
            broadcastToPopup("PILL_UPDATE", { stats: stats, pill: failPill });

            if (processQueue.length > 0 && !shouldStopSyncWorker()) await sleep(1500);
            continue;
        }

        if (animeData.total_eps && finalWatched > animeData.total_eps) finalWatched = animeData.total_eps;
        if (animeData.total_eps && currentAbs > animeData.total_eps) currentAbs = animeData.total_eps;
        const isSpecialLikeTask = Boolean(
            task.progress?.isSpecial
            || ["MOVIE", "OVA", "SPECIAL", "ONA"].includes(String(animeData?.format || '').toUpperCase())
        );

        const manualMigration = findManualMigrationEntry(syncMemory, seriesId, animeData);
        const previousEntry = findExistingSyncEntry([seriesId, baseSeriesId], animeData) || manualMigration?.entry || null;
        if (currentNewEpisodeAlertSource === 'crunchyroll' && previousEntry) {
            carryKnownBroadcastAlertState(animeData, previousEntry);
        }
        const taskLocalWatchedForAlerts = !isSpecialLikeTask ? getTaskLocalWatchedProgress(task, animeData) : null;
        const newEpisodeProgressCandidates = buildNewEpisodeProgressCandidates(
            animeData,
            taskLocalWatchedForAlerts ?? currentAbs,
            task.progress.currentAbs,
            crWatched
        );
        let normalizedTaskWatched = null;
        if (!isSpecialLikeTask) {
            normalizedTaskWatched = taskLocalWatchedForAlerts;
            if (normalizedTaskWatched !== null) {
                finalWatched = normalizedTaskWatched;
            }
        }
        const previousEps = getFiniteEpisodeNumber(previousEntry?.eps);
        const downgradeGuard = await shouldAllowProgressDowngrade(previousEntry, animeData, finalWatched, finalStatus);
        let historyAccountState = null;
        const completedAccountReplay = Boolean(
            previousEps !== null
            && Number(finalWatched) < previousEps
            && downgradeGuard.allow
            && downgradeGuard.accountState?.found
            && (downgradeGuard.accountState.status === 'completed' || downgradeGuard.accountState.status === 'rewatching')
        );
        if (previousEps !== null && !downgradeGuard.allow && Number(finalWatched) < previousEps) {
            finalWatched = previousEps;
            if (previousEntry?.status && previousEntry.status !== 'completed') {
                finalStatus = previousEntry.status;
            } else if (finalStatus !== 'completed') {
                finalStatus = 'watching';
            }
        }

        if (task.source === 'History' && finalStatus !== 'completed') {
            historyAccountState = downgradeGuard.accountState?.found
                ? downgradeGuard.accountState
                : await fetchManualAccountState(animeData?.mal_id, animeData?.anilist_id);
            const accountCompleted = historyAccountState?.found
                && (historyAccountState.status === 'completed' || historyAccountState.status === 'rewatching');
            if (accountCompleted) {
                const accountEps = getFiniteEpisodeNumber(historyAccountState.eps);
                const totalEps = getFiniteEpisodeNumber(animeData.total_eps);
                const preservedEps = accountEps ?? totalEps ?? getFiniteEpisodeNumber(finalWatched) ?? 0;
                if (preservedEps >= Number(finalWatched)) {
                    finalWatched = preservedEps;
                    finalStatus = historyAccountState.status === 'rewatching' ? 'rewatching' : 'completed';
                }
            }
        }

        let isAiringShow = animeData.status === "RELEASING" || animeData.status === "Currently Airing" || animeData.airing;

        const total = getFiniteEpisodeNumber(animeData.total_eps);
        const reachedKnownTotal = total !== null && total > 0 && Number(finalWatched) >= total;

        if (reachedKnownTotal) {
            finalWatched = total;
            finalStatus = "completed";
        } else if (animeData.status_locked) {
            finalStatus = animeData.status;
        } else if (finalStatus === "completed" && (isAiringShow || total === null || total <= 0 || finalWatched < total)) {
            finalStatus = "watching";
        }

        if (!reachedKnownTotal && completedAccountReplay && finalStatus !== 'completed') {
            finalStatus = 'rewatching';
        }

        if (animeData.needs_offset_calc) {
            animeData.cr_eps = crWatched;
            // If the normalized task watched progress is null or matches the raw absolute watched count,
            // it means absolute numbering is active, and we must calculate the offset using the user's progress.
            if (normalizedTaskWatched !== null && normalizedTaskWatched !== crWatched) {
                animeData.offset = crWatched - normalizedTaskWatched;
                animeData.eps = normalizedTaskWatched;
                finalWatched = normalizedTaskWatched;
            } else {
                animeData.offset = crWatched - animeData.eps;
                finalWatched = animeData.eps;
            }
            delete animeData.needs_offset_calc;
        }

        const storedAnimeEps = getFiniteEpisodeNumber(animeData.eps);
        const finalWatchedNumber = getFiniteEpisodeNumber(finalWatched);
        const isSameEps = storedAnimeEps !== null && finalWatchedNumber !== null
            ? storedAnimeEps === finalWatchedNumber
            : animeData.eps === finalWatched;
        const isSameStatus = String(animeData.status || '') === String(finalStatus || '');

        if (
            !hasChanges
            && isSameEps
            && isSameStatus
            && syncMemory[seriesId]
        ) {
            stats.skipped++;
            syncSessionState.stats = stats;
            let didSilentFetch = false;
            let wasDelayed = false;

            const finaleLatest = getCrunchyrollLatestEpisode(seriesId, animeData)?.episodeNumber
                ?? task.crLatestEpisode;
            const shouldCheckCrunchyrollFinale = isCaughtUpForCrunchyrollFinale(animeData, finaleLatest, currentAbs);
            if (animeData.airing || animeData.status === "RELEASING" || shouldCheckCrunchyrollFinale) {
                if (applyCrunchyrollNewEpisodeAlert(seriesId, animeData, currentAbs, previousEntry, newEpisodeProgressCandidates, { episodeNumber: task.crLatestEpisode, lastPublic: task.crLatestPublicAt })) {
                    if (currentNewEpisodeAlertSource === 'crunchyroll') {
                        const animeScheduleState = await maybeFetchAnimeScheduleState(animeData, previousEntry || animeData);
                        if (animeScheduleState) applyAnimeScheduleState(animeData, animeScheduleState, newEpisodeProgressCandidates);
                    }
                    syncMemory[seriesId] = animeData;
                    chrome.storage.local.set({ syncMemory: syncMemory });
                } else {
                let animeScheduleState = null;
                try {
                    animeScheduleState = await maybeFetchAnimeScheduleState(animeData, previousEntry || animeData);
                    if (animeScheduleState && currentNewEpisodeAlertSource !== 'japanese' && !animeScheduleState.isDelayed && hasStoredAnimeScheduleDelay(animeData)) {
                        clearAnimeScheduleDelayState(animeData);
                        animeData.anime_schedule_status = animeScheduleState.status || null;
                        animeData.broadcast = getCrunchyrollBroadcastLabel(animeData);
                        animeData.broadcast_source = 'crunchyroll';
                    } else if (animeScheduleState && (currentNewEpisodeAlertSource === 'japanese' || animeScheduleState.isDelayed)) {
                        applyAnimeScheduleState(animeData, animeScheduleState, newEpisodeProgressCandidates);
                    } else if (currentNewEpisodeAlertSource !== 'japanese') {
                        animeScheduleState = null;
                    }
                } catch (e) {}
                if (animeScheduleState) {
                    didSilentFetch = true;
                    if (!animeScheduleState.isDelayed && currentNewEpisodeAlertSource === 'japanese') finalizeCompletedReleaseState(animeData);
                } else {
                const isAlreadyBehind = (animeData.available_eps !== undefined && animeData.available_eps > currentAbs);
                const nowUnix = Math.floor(Date.now() / 1000);

                if (isAlreadyBehind) {
                    setNewEpisodeState(animeData, animeData.available_eps, newEpisodeProgressCandidates, 'japanese');
                    animeData.is_delayed = false;
                    finalizeCompletedReleaseState(animeData);
                } else {
                    let isTimeForNewEp = false;

                    if (animeData.next_airing_time) {
                        isTimeForNewEp = isPastReleaseBuffer(animeData.next_airing_time, nowUnix);
                    } else {
                        const expectedAt = getExpectedReleaseTime(animeData, 'japanese');
                        const lastCheck = animeData.last_silent_check || 0;
                        isTimeForNewEp = expectedAt !== null
                            ? isPastReleaseBuffer(expectedAt, nowUnix)
                            : (nowUnix - lastCheck) > RELEASE_DELAY_BUFFER_SECONDS;
                    }

                    if (isTimeForNewEp) {
                        try {
                            let freshData = null;
                            if (animeData.anilist_id) {
                                const q = `query ($id: Int) { Media(id: $id, type: ANIME) { episodes status nextAiringEpisode { episode airingAt } } }`;
                                let data = await executeAniListQuery(q, { id: parseInt(animeData.anilist_id) });
                                if (data.data && data.data.Media) {
                                    freshData = data.data.Media;
                                }
                            }
                            didSilentFetch = true;

                            if (freshData) {
                                const previousAvailable = animeData.available_eps;
                                let fAvail = getAniListAvailableEpisodeCount(freshData, previousAvailable);
                                let fNext = getAniListNextAiringTime(freshData, animeData.next_airing_time);

                                if (isFreshAiringDataDelayed(animeData.next_airing_time, fAvail, previousAvailable, fNext, nowUnix)) wasDelayed = true;
                                const previousNextAiringTime = animeData.next_airing_time;
                                animeData.available_eps = fAvail;
                                animeData.next_airing_time = fNext;
                                animeData.last_silent_check = nowUnix;
                                animeData.last_alert_count_check = nowUnix;
                                setNewEpisodeState(animeData, fAvail, newEpisodeProgressCandidates, 'japanese');
                                updateReleaseTiming(animeData, 'japanese', fAvail, previousNextAiringTime || nowUnix, fNext);
                                animeData.is_delayed = wasDelayed;
                                finalizeCompletedReleaseState(animeData);

                                delete animeData.description;
                                syncMemory[seriesId] = animeData;
                                chrome.storage.local.set({ syncMemory: syncMemory });
                            }
                        } catch (e) { }
                    } else if (animeData.available_eps !== undefined) {
                        setNewEpisodeState(animeData, animeData.available_eps, newEpisodeProgressCandidates, 'japanese');
                        animeData.is_delayed = false;
                        finalizeCompletedReleaseState(animeData);
                    }
                }
                }
                }
            } else {
                clearNewEpisodeState(animeData);
                animeData.is_delayed = false;
                clearFutureBroadcastState(animeData);
            }
            finalizeDueFinalEpisodeState(animeData);
            normalizeStaleDelayState(animeData);
            reconcileAvailableEpisodeState(animeData, newEpisodeProgressCandidates, getEpisodeAlertReconcileSource(animeData));
            delete animeData.description;
            if (manualMigration) {
                animeData = mergeManualEntryIntoCrunchyrollEntry(animeData, manualMigration.entry);
                removeMigratedManualEntry(manualMigration);
            }
            syncMemory[seriesId] = animeData;
            chrome.storage.local.set({ syncMemory: syncMemory });

            let skipPill = attachCrunchyrollGroup(
                { ...animeData, series_id: seriesId, action: "Up To Date", is_new: false, is_airing: isAiringEntry(animeData), has_new_ep: animeData.has_new_ep, is_delayed: animeData.is_delayed },
                animeData.cr_series_id || task.rawSeriesId,
                task.rawSeries,
                animeData.cr_season_sequence || task.seasonNum
            );
            removeSequelHintPillsForMedia(skipPill.anilist_id, skipPill.mal_id);
            syncSessionState.feed.push(skipPill);
            broadcastToPopup("SYNC_LOG", { text: `Found in cache. Already up to date.` });
            broadcastToPopup("PILL_UPDATE", { stats: stats, pill: skipPill });
            queueSequelHintForPill(skipPill);

            if (shouldStopSyncWorker()) break;
            await sleep(didSilentFetch ? 80 : 50);
            continue;
        }

        if (previousEps !== null && Number(finalWatched) < previousEps && syncMemory[seriesId]) {
            const correctionAccountState = historyAccountState || downgradeGuard.accountState || await fetchManualAccountState(animeData?.mal_id, animeData?.anilist_id);
            const accountEps = getFiniteEpisodeNumber(correctionAccountState?.eps);
            const accountStatus = correctionAccountState?.status || null;
            const accountMatchesProgress = correctionAccountState?.found && accountEps !== null && Number(accountEps) === Number(finalWatched);
            const accountMatchesStatus = !accountStatus
                || accountStatus === finalStatus
                || (finalStatus === 'watching' && accountStatus === 'watching')
                || (finalStatus === 'completed' && accountStatus === 'completed');

            if (accountMatchesProgress && accountMatchesStatus) {
                stats.skipped++;
                syncSessionState.stats = stats;

                let isAiring = animeData.status === "RELEASING" || animeData.status === "Currently Airing" || animeData.airing;
                const taskCrLatestEpisode = getFiniteEpisodeNumber(task.crLatestEpisode);
                const indexedCrLatestEpisode = getFiniteEpisodeNumber(getCrunchyrollLatestEpisode(seriesId, animeData)?.episodeNumber);
                const shouldCheckCrunchyrollFinale = isCaughtUpForCrunchyrollFinale(
                    animeData,
                    indexedCrLatestEpisode ?? taskCrLatestEpisode,
                    finalWatched
                );
                if ((isAiring || shouldCheckCrunchyrollFinale) && currentNewEpisodeAlertSource === 'crunchyroll') {
                    const crLatest = getCrunchyrollLatestEpisode(seriesId, animeData) || (taskCrLatestEpisode !== null ? { episodeNumber: taskCrLatestEpisode, lastPublic: task.crLatestPublicAt || null } : null);
                    if (Number.isFinite(crLatest?.episodeNumber)) {
                        setNewEpisodeState(animeData, crLatest.episodeNumber, newEpisodeProgressCandidates, 'crunchyroll');
                        animeData.cr_latest_episode = crLatest.episodeNumber;
                        animeData.cr_latest_public_at = crLatest.lastPublic || animeData.cr_latest_public_at || null;
                    }
                } else if (!isAiring) {
                    clearNewEpisodeState(animeData);
                }

                finalizeDueFinalEpisodeState(animeData);
                isAiring = isAiringEntry(animeData);
                normalizeStaleDelayState(animeData);
                reconcileAvailableEpisodeState(animeData, newEpisodeProgressCandidates, getEpisodeAlertReconcileSource(animeData));
                delete animeData.description;

                syncMemory[seriesId] = {
                    ...animeData,
                    eps: finalWatched,
                    cr_eps: crWatched,
                    offset: animeData.offset,
                    status: finalStatus,
                    status_locked: animeData.status_locked || false,
                    airing: isAiring,
                    cr_series_id: animeData.cr_series_id || task.rawSeriesId || null,
                    cr_season_sequence: animeData.cr_season_sequence || task.seasonNum || null,
                    cr_season_id: animeData.cr_season_id || task.seasonId || null,
                    cr_series_title: animeData.cr_series_title || task.rawSeries || null,
                    cr_season_title: animeData.cr_season_title || task.seasonTitle || null,
                    has_new_ep: animeData.has_new_ep,
                    new_ep_count: animeData.new_ep_count || 0,
                    new_ep_count_source: animeData.new_ep_count_source || null,
                    is_delayed: Boolean(animeData.is_delayed),
                    last_silent_check: previousEntry?.last_silent_check || animeData.last_silent_check,
                    last_alert_count_check: previousEntry?.last_alert_count_check || animeData.last_alert_count_check,
                    last_cr_alert_check: currentNewEpisodeAlertSource === 'crunchyroll' ? Math.floor(Date.now() / 1000) : animeData.last_cr_alert_check,
                    userRating: syncMemory[seriesId]?.userRating || null,
                    hidden: previousEntry?.hidden || syncMemory[seriesId]?.hidden || false,
                    manual_hidden: previousEntry?.manual_hidden || syncMemory[seriesId]?.manual_hidden || false,
                    sequel_hint: isSpecialLikeTask ? null : (previousEntry?.sequel_hint || syncMemory[seriesId]?.sequel_hint),
                    watch_order_hint: isSpecialLikeTask ? null : (previousEntry?.watch_order_hint || syncMemory[seriesId]?.watch_order_hint)
                };
                chrome.storage.local.set({ syncMemory: syncMemory });

                const correctionPill = attachCrunchyrollGroup(
                    { ...syncMemory[seriesId], series_id: seriesId, action: "Up To Date", is_new: false, is_airing: isAiring, has_new_ep: syncMemory[seriesId].has_new_ep, is_delayed: syncMemory[seriesId].is_delayed },
                    syncMemory[seriesId].cr_series_id || task.rawSeriesId,
                    task.rawSeries,
                    syncMemory[seriesId].cr_season_sequence || task.seasonNum
                );
                removeSequelHintPillsForMedia(correctionPill.anilist_id, correctionPill.mal_id);
                syncSessionState.feed.push(correctionPill);
                broadcastToPopup("SYNC_LOG", { text: `Corrected local cache from watchlist/account state.` });
                broadcastToPopup("PILL_UPDATE", { stats: stats, pill: correctionPill });
                queueSequelHintForPill(correctionPill);

                if (shouldStopSyncWorker()) break;
                await sleep(50);
                continue;
            }
        }

        // --- NEW: Catch-All Jikan Fix for New/Updated Shows ---
        if ((!animeData.total_eps || animeData.total_eps === "?") && animeData.mal_id) {
            if (Date.now() > (typeof malCooldownUntil !== 'undefined' ? malCooldownUntil : 0)) {
                try {
                    let jikanRes = await fetch(`https://api.jikan.moe/v4/anime/${animeData.mal_id}`);
                    if (jikanRes.status === 429) {
                        malCooldownUntil = Date.now() + 10000;
                    } else if (jikanRes.ok) {
                        let jikanData = await jikanRes.json();
                        if (jikanData.data && jikanData.data.episodes) {
                            animeData.total_eps = jikanData.data.episodes;
                        }
                    }
                    await new Promise(r => setTimeout(r, 350));
                } catch (e) {}
            }
        }
        if (shouldStopSyncWorker()) break;
        try {
            console.log(`[Sync Engine] [Queue Worker] Pushing update to tracking servers for "${animeData.title || task.rawSeries}". anilist_id: ${animeData.anilist_id}, mal_id: ${animeData.mal_id}, finalWatched: ${finalWatched}, finalStatus: ${finalStatus}`);
            broadcastToPopup("SYNC_LOG", { text: `Pushing update to databases...` });
            await pushSyncUpdate(animeData.anilist_id, animeData.mal_id, finalWatched, finalStatus, null);
            if (shouldStopSyncWorker()) break;
            const auditPrefs = await chrome.storage.local.get("sync_mode");
            if (shouldStopSyncWorker()) break;
            await addAuditLogEntry({
                type: "success",
                action: "Synced progress",
                target: getAuditTargetLabel(auditPrefs.sync_mode || "mal"),
                title: animeData.title || task.rawSeries,
                details: previousEps !== null ? `Episodes ${previousEps} -> ${finalWatched}` : `Episodes ${finalWatched}`
            });
            if (shouldStopSyncWorker()) break;

            stats.updated++;
            syncSessionState.stats = stats;
            const isNewAddition = !syncMemory[seriesId];
            let isAiring = animeData.status === "RELEASING" || animeData.status === "Currently Airing" || animeData.airing;
            const taskCrLatestEpisode = getFiniteEpisodeNumber(task.crLatestEpisode);
            const crLatest = currentNewEpisodeAlertSource === 'crunchyroll'
                ? (getCrunchyrollLatestEpisode(seriesId, animeData) || (taskCrLatestEpisode !== null ? { episodeNumber: taskCrLatestEpisode, lastPublic: task.crLatestPublicAt || null } : null))
                : null;
            const isPreservingKnownBroadcastAlert = currentNewEpisodeAlertSource === 'crunchyroll' && !Number.isFinite(crLatest?.episodeNumber) && previousEntry;
            const shouldCheckCrunchyrollFinale = isCaughtUpForCrunchyrollFinale(animeData, crLatest?.episodeNumber, finalWatched);
            if (isAiring || shouldCheckCrunchyrollFinale) {
                if (currentNewEpisodeAlertSource === 'crunchyroll') {
                    if (Number.isFinite(crLatest?.episodeNumber)) {
                        setNewEpisodeState(animeData, crLatest.episodeNumber, newEpisodeProgressCandidates, 'crunchyroll');
                    } else if (previousEntry && getFiniteEpisodeNumber(previousEntry.available_eps) !== null) {
                        setNewEpisodeState(animeData, previousEntry.available_eps, newEpisodeProgressCandidates, 'preserved');
                    } else {
                        animeData.has_new_ep = Boolean(previousEntry && shouldKeepKnownBroadcastAlert(animeData, currentAbs, previousEntry));
                        animeData.new_ep_count = animeData.has_new_ep ? (getFiniteEpisodeNumber(previousEntry?.new_ep_count) || 1) : 0;
                    }
                } else {
                    const animeScheduleState = await maybeFetchAnimeScheduleState(animeData, previousEntry || animeData);
                    if (animeScheduleState) applyAnimeScheduleState(animeData, animeScheduleState, newEpisodeProgressCandidates);
                    if (!animeScheduleState) {
                        setNewEpisodeState(animeData, animeData.available_eps, newEpisodeProgressCandidates, 'japanese');
                    }
                }
            } else {
                clearNewEpisodeState(animeData);
            }

            finalizeDueFinalEpisodeState(animeData);
            normalizeStaleDelayState(animeData);
            reconcileAvailableEpisodeState(animeData, newEpisodeProgressCandidates, getEpisodeAlertReconcileSource(animeData));
            isAiring = isAiringEntry(animeData);
            delete animeData.description;

            syncMemory[seriesId] = {
                ...animeData,
                eps: finalWatched,
                cr_eps: crWatched,
                offset: animeData.offset,
                status: finalStatus,
                status_locked: animeData.status_locked || false,
                airing: isAiring,
                cr_series_id: animeData.cr_series_id || task.rawSeriesId || null,
                cr_season_sequence: animeData.cr_season_sequence || task.seasonNum || null,
                cr_season_id: animeData.cr_season_id || task.seasonId || null,
                cr_series_title: animeData.cr_series_title || task.rawSeries || null,
                cr_season_title: animeData.cr_season_title || task.seasonTitle || null,
                has_new_ep: animeData.has_new_ep,
                new_ep_count: animeData.new_ep_count || 0,
                new_ep_count_source: animeData.new_ep_count_source || null,
                is_delayed: isPreservingKnownBroadcastAlert ? (previousEntry.is_delayed || false) : Boolean(animeData.is_delayed),
                last_silent_check: isPreservingKnownBroadcastAlert ? previousEntry.last_silent_check : Math.floor(Date.now() / 1000),
                last_alert_count_check: currentNewEpisodeAlertSource === 'japanese'
                    ? (animeData.last_alert_count_check || previousEntry?.last_alert_count_check || Math.floor(Date.now() / 1000))
                    : (previousEntry?.last_alert_count_check || animeData.last_alert_count_check),
                last_cr_alert_check: currentNewEpisodeAlertSource === 'crunchyroll' ? Math.floor(Date.now() / 1000) : animeData.last_cr_alert_check,
                cr_latest_episode: Number.isFinite(crLatest?.episodeNumber) ? crLatest.episodeNumber : animeData.cr_latest_episode,
                cr_latest_public_at: crLatest?.lastPublic || animeData.cr_latest_public_at || null,
                userRating: syncMemory[seriesId]?.userRating || null,
                hidden: previousEntry?.hidden || syncMemory[seriesId]?.hidden || false,
                manual_hidden: previousEntry?.manual_hidden || syncMemory[seriesId]?.manual_hidden || false,
                sequel_hint: isSpecialLikeTask ? null : (previousEntry?.sequel_hint || syncMemory[seriesId]?.sequel_hint),
                watch_order_hint: isSpecialLikeTask ? null : (previousEntry?.watch_order_hint || syncMemory[seriesId]?.watch_order_hint)
            };
            if (manualMigration) {
                syncMemory[seriesId] = mergeManualEntryIntoCrunchyrollEntry(syncMemory[seriesId], manualMigration.entry);
                removeMigratedManualEntry(manualMigration);
            }
            chrome.storage.local.set({ syncMemory: syncMemory });

            let updatedPill = attachCrunchyrollGroup(
                { ...syncMemory[seriesId], series_id: seriesId, action: "Updated", is_new: isNewAddition, is_airing: isAiring },
                syncMemory[seriesId].cr_series_id || task.rawSeriesId,
                task.rawSeries,
                syncMemory[seriesId].cr_season_sequence || task.seasonNum
            );
            if (resolved.isSplinter && baseSeriesId !== seriesId) {
                const completedParentPill = await completeOverflowParentSeason(resolved.parentCompletion, task);
                if (completedParentPill) {
                    const existingIdx = syncSessionState.feed.findIndex((item) => item.series_id === completedParentPill.series_id);
                    if (existingIdx >= 0) syncSessionState.feed[existingIdx] = completedParentPill;
                    else syncSessionState.feed.push(completedParentPill);
                    broadcastToPopup("PILL_UPDATE", { stats: stats, pill: completedParentPill });
                }
                const parentEntry = syncMemory[baseSeriesId];
                const parentAlreadyVisible = (syncSessionState.feed || []).some((item) => item?.series_id === baseSeriesId);
                if (parentEntry && !isHiddenEntry(parentEntry) && !parentAlreadyVisible) {
                    const parentAction = parentEntry.status === 'completed'
                        ? 'Completed'
                        : (parentEntry.status === 'watching' ? 'Watching' : 'Current');
                    const parentPill = attachCrunchyrollGroup(
                        buildStoredPill(baseSeriesId, parentEntry, parentAction),
                        parentEntry.cr_series_id || task.rawSeriesId,
                        parentEntry.cr_series_title || task.rawSeries,
                        parentEntry.cr_season_sequence || task.seasonNum
                    );
                    syncSessionState.feed.push(parentPill);
                    broadcastToPopup("PILL_UPDATE", { stats: stats, pill: parentPill });
                }
            }
            removeSequelHintPillsForMedia(updatedPill.anilist_id, updatedPill.mal_id);
            syncSessionState.feed.push(updatedPill);
            broadcastToPopup("PILL_UPDATE", { stats: stats, pill: updatedPill });
            queueSequelHintForPill(updatedPill, { force: !isNewAddition });

        } catch (err) {
            if (shouldStopSyncWorker()) break;
            stats.failed++;
            syncSessionState.stats = stats;
            addAuditLogEntry({
                type: "error",
                action: "Sync failed",
                target: "MAL / AniList",
                title: animeData.title || task.rawSeries,
                details: `Episode ${finalWatched}`,
                error: err?.message || "Account update failed"
            });
            broadcastToPopup("SYNC_LOG", { text: `Sync Error: ${err.message}` });

            let errPill = {
                series_id: seriesId,
                title: task.rawSeries,
                cover: animeData.cover || "https://via.placeholder.com/40x60/1a1a1a/ff4d4d?text=!",
                eps: finalWatched,
                total_eps: animeData.total_eps || "?",
                status: finalStatus,
                action: "Push Failed",
                isError: true,
                top10: [],
                ...buildCrunchyrollGroupMeta(task.rawSeriesId, task.rawSeries, task.seasonNum)
            };
            syncSessionState.feed.push(errPill);
            broadcastToPopup("PILL_UPDATE", { stats: stats, pill: errPill });
        }

        if (processQueue.length > 0 && !shouldStopSyncWorker()) await sleep(1500);
    }

    const wasCancelled = shouldStopSyncWorker();
    isProcessing = false;
    syncSessionState.isActive = false;
    if (wasCancelled) {
        processQueue = [];
    } else if (!options.quietComplete) {
        broadcastToPopup("SYNC_COMPLETE", { stats: stats });
    }

    crSeriesMetaCache = {};
}

// ==========================================
// 6. EXTENSION MESSAGE LISTENER
// ==========================================
const fetchWithTimeout = (url, options, timeout = 3500) => {
    return Promise.race([
        fetch(url, options),
        new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), timeout))
    ]);
};

function resetRuntimeState() {
    processQueue = [];
    isProcessing = false;
    syncCancelRequested = false;
    syncWorkerRunId++;
    stats = { total: 0, updated: 0, skipped: 0, failed: 0 };
    syncMemory = {};
    syncSessionState = { isActive: false, stats: { total: 0, updated: 0, skipped: 0, failed: 0 }, feed: [], target: '' };
    queuedSequelHintKeys = new Set();
    watchOrderTrackedPresenceCache = new Map();
    crSeriesMetaCache = {};
    autoSyncEnabledFlag = false;
    activeTrackingState = { episodeId: null, seriesId: null, malId: null, anilistId: null, eps: 0, crEps: 0, hasUpdatedMal: false, animeData: null, currentTime: 0, duration: 0, lastAttempt: 0, retryCount: 0,lockedUntil: 0 };
}

function taskMatchesEntry(task, seriesId, entry) {
    if (!task || !entry) return false;
    if (task.series_id === seriesId) return true;

    const taskSeasonId = task.seasonId ? String(task.seasonId) : null;
    const entrySeasonId = entry.cr_season_id ? String(entry.cr_season_id) : null;
    const taskSeasonTitle = task.seasonTitle || task.rawSeries || '';
    const entryTitle = entry.cr_season_title || entry.title || '';
    const specialEntry = isSpecialLikeFormat(entry.format) || isCrunchyrollSpecialSeasonMeta({
        season_title: entry.cr_season_title || entry.title || '',
        identifier: entry.cr_season_id || ''
    });

    if (taskSeasonId && entrySeasonId && taskSeasonId !== entrySeasonId) {
        if (specialEntry || entry.cr_series_id === task.rawSeriesId) return false;
    }

    if (specialEntry) {
        if (taskSeasonId && entrySeasonId) return taskSeasonId === entrySeasonId;
        return titleLooksLikeSameWork(taskSeasonTitle, entryTitle);
    }

    const entrySeason = Number(entry.cr_season_sequence);
    const taskSeason = Number(task.seasonNum);
    const seasonMatches = !Number.isFinite(entrySeason) || !Number.isFinite(taskSeason) || entrySeason === taskSeason;

    if (entry.cr_series_id && task.rawSeriesId === entry.cr_series_id && seasonMatches) return true;
    if (entry.cr_base_unique_key && task.series_id === entry.cr_base_unique_key) return true;
    if (seriesId && task.series_id && String(task.series_id).startsWith(String(seriesId))) return true;
    if (seriesId && task.rawSeriesId && String(seriesId).startsWith(`${task.rawSeriesId}_S`) && seasonMatches) return true;
    return false;
}

function queuedTaskMatchesPill(task, pill) {
    if (!task || !pill) return false;
    if (taskMatchesEntry(task, pill.series_id, pill)) return true;

    const pillSeasonId = pill.cr_season_id ? String(pill.cr_season_id) : null;
    const taskSeasonId = task.seasonId ? String(task.seasonId) : null;
    if (pillSeasonId && taskSeasonId) return pillSeasonId === taskSeasonId;

    const sameSeries = pill.cr_series_id && task.rawSeriesId && pill.cr_series_id === task.rawSeriesId;
    if (!sameSeries) return false;

    const pillSeason = Number(pill.cr_season_sequence);
    const taskSeason = Number(task.seasonNum);
    return !Number.isFinite(pillSeason) || !Number.isFinite(taskSeason) || pillSeason === taskSeason;
}

function queuedTasksContainPill(queuedTasks, pill) {
    return Array.isArray(queuedTasks) && queuedTasks.some((task) => queuedTaskMatchesPill(task, pill));
}

function historyItemLooksRelevantToEntry(item, seriesId, entry) {
    if (!item || !entry) return false;
    const meta = getCrunchyrollItemMeta(item);
    const rawSeriesId = meta?.series_id || item?.parent_id || null;
    const seasonNum = getCrunchyrollSeasonNumber(meta);
    const itemSeasonId = meta?.season_id ? String(meta.season_id) : null;
    const entrySeasonId = entry.cr_season_id ? String(entry.cr_season_id) : null;
    const specialEntry = isSpecialLikeFormat(entry.format) || isCrunchyrollSpecialSeasonMeta({
        season_title: entry.cr_season_title || entry.title || '',
        identifier: entry.cr_season_id || ''
    });

    if (specialEntry) {
        if (itemSeasonId && entrySeasonId) return itemSeasonId === entrySeasonId;
        return titleLooksLikeSameWork(meta?.season_title || item?.panel?.title || '', entry.cr_season_title || entry.title || '');
    }

    if (rawSeriesId) {
        if (entry.cr_series_id && entry.cr_series_id === rawSeriesId) {
            const entrySeason = Number(entry.cr_season_sequence);
            const itemSeason = Number(seasonNum);
            return !Number.isFinite(entrySeason) || !Number.isFinite(itemSeason) || entrySeason === itemSeason;
        }
        if (seriesId && String(seriesId).startsWith(`${rawSeriesId}_S`)) return true;
    }

    const uniqueKey = meta && (meta.series_id || meta.series_title || item.parent_id) ? getCrunchyrollUniqueKey(item) : null;
    if (uniqueKey && uniqueKey === seriesId) return true;

    const entryTitle = sanitizeTitle(entry.title || '').toLowerCase();
    const seriesTitle = sanitizeTitle(meta?.series_title || item?.panel?.title || '').toLowerCase();
    if (entryTitle && seriesTitle) {
        return entryTitle.includes(seriesTitle) || seriesTitle.includes(entryTitle);
    }

    return false;
}

async function findTargetedWatchHistoryTask(rawHistory, seriesId, entry) {
    const sortedHistory = Array.isArray(rawHistory)
        ? rawHistory.slice(0, 100).sort((a, b) => getCrunchyrollHistoryTime(b) - getCrunchyrollHistoryTime(a))
        : [];

    const matchedTasks = [];
    let fallbackHydrations = 0;
    const fallbackHydrationLimit = 16;

    for (const item of sortedHistory) {
        let candidate = item;
        let meta = getCrunchyrollItemMeta(candidate);
        let looksRelevant = historyItemLooksRelevantToEntry(candidate, seriesId, entry);

        if (looksRelevant && (!meta || (!meta.series_id && !meta.series_title && !candidate.parent_id))) {
            candidate = await hydrateCrunchyrollHistoryItem(candidate);
            meta = getCrunchyrollItemMeta(candidate);
            looksRelevant = historyItemLooksRelevantToEntry(candidate, seriesId, entry);
        } else if (!looksRelevant && fallbackHydrations < fallbackHydrationLimit && item?.id) {
            candidate = await hydrateCrunchyrollHistoryItem(candidate);
            fallbackHydrations++;
            meta = getCrunchyrollItemMeta(candidate);
            looksRelevant = historyItemLooksRelevantToEntry(candidate, seriesId, entry);
        }

        if (!looksRelevant || !meta || (!meta.series_id && !meta.series_title && !candidate.parent_id)) continue;

        const task = buildCrunchyrollQueueTask(candidate, 'History');
        if (task && taskMatchesEntry(task, seriesId, entry)) matchedTasks.push(task);
    }

    if (matchedTasks.length === 0) return null;
    matchedTasks.sort((a, b) => {
        const dateDiff = Date.parse(b.historyDate || 0) - Date.parse(a.historyDate || 0);
        if (Number.isFinite(dateDiff) && dateDiff !== 0) return dateDiff;
        return (Number(b.progress?.currentAbs) || 0) - (Number(a.progress?.currentAbs) || 0);
    });
    return matchedTasks[0];
}

async function forceRefreshEntry(seriesId) {
    if (isProcessing) {
        return { success: false, error: 'A sync is already running.' };
    }

    const data = await chrome.storage.local.get(["syncMemory", "new_episode_alert_source"]);
    syncMemory = (data.syncMemory && typeof data.syncMemory === 'object') ? data.syncMemory : syncMemory;
    const entry = syncMemory[seriesId];
    const previousSessionTarget = syncSessionState.target;
    const previousSessionStats = syncSessionState.stats;
    const previousSessionActive = syncSessionState.isActive;
    const previousStats = stats;

    if (!entry) return { success: false, error: 'Entry was not found in local memory.' };
    if (entry.manual_only && !entry.cr_series_id) return { success: false, error: 'Manual-only entries do not have Crunchyroll data to refresh.' };

    currentNewEpisodeAlertSource = data.new_episode_alert_source === 'crunchyroll' ? 'crunchyroll' : 'japanese';
    const latestIndexPromise = currentNewEpisodeAlertSource === 'crunchyroll'
        ? fetchCrunchyrollLatestEpisodeIndex()
        : Promise.resolve(new Map());
    const accountIdPromise = getActiveCrunchyrollProfileId();

    const [latestIndex, accountId] = await Promise.all([latestIndexPromise, accountIdPromise]);
    crLatestEpisodeIndex = latestIndex;
    if (!accountId) return { success: false, error: 'Could not access Crunchyroll.' };

    const entryIsSpecialLike = isSpecialLikeFormat(entry.format) || isCrunchyrollSpecialSeasonMeta({
        season_title: entry.cr_season_title || entry.title || '',
        identifier: entry.cr_season_id || ''
    });
    const preferredTargets = entryIsSpecialLike || previousSessionTarget === 'History'
        ? ['History', 'Watchlist']
        : ['Watchlist', 'History'];

    const matchingTasks = [];
    for (const target of preferredTargets) {
        const rawList = target === 'History'
            ? await fetchCrunchyrollWatchHistory(accountId)
            : await fetchCrunchyrollWatchlist(accountId);

        if (target === 'History') {
            const historyTask = await findTargetedWatchHistoryTask(rawList, seriesId, entry);
            if (historyTask) matchingTasks.push(historyTask);
            if (matchingTasks.length > 0) break;
            continue;
        }

        const list = await prepareCrunchyrollSyncItems(rawList, target);

        for (const item of list) {
            const task = buildCrunchyrollQueueTask(item, target);
            if (taskMatchesEntry(task, seriesId, entry)) matchingTasks.push(task);
        }
        if (matchingTasks.length > 0) break;
    }

    if (matchingTasks.length === 0 && entry.cr_series_id && entry.cr_season_id) {
        matchingTasks.push({
            series_id: seriesId,
            rawSeriesId: entry.cr_series_id,
            seasonId: entry.cr_season_id,
            rawSeries: entry.cr_series_title || entry.title || seriesId,
            seasonTitle: entry.cr_season_title || entry.title || "",
            seasonNum: entry.cr_season_sequence || 1,
            progress: {
                watchedAbs: getFiniteEpisodeNumber(entry.cr_eps) ?? getFiniteEpisodeNumber(entry.eps) ?? 0,
                currentAbs: getFiniteEpisodeNumber(entry.cr_eps) ?? getFiniteEpisodeNumber(entry.eps) ?? 0,
                status: entry.status || 'watching'
            },
            source: 'Cached'
        });
    }

    if (matchingTasks.length === 0) {
        return { success: false, error: 'No matching Crunchyroll update was found for this entry.' };
    }

    matchingTasks.sort((a, b) => {
        const progressDiff = (Number(b.progress?.watchedAbs) || 0) - (Number(a.progress?.watchedAbs) || 0);
        if (progressDiff !== 0) return progressDiff;
        if (a.source !== b.source) return a.source === 'History' ? -1 : 1;
        return 0;
    });

    const hasLiveTask = matchingTasks[0].source !== 'Cached';
    stats = { total: 1, updated: 0, skipped: 0, failed: 0, entryRefresh: true };
    processQueue = hasLiveTask ? [matchingTasks[0]] : [];
    syncSessionState = { isActive: true, stats: stats, feed: syncSessionState.feed || [], target: previousSessionTarget || 'Watchlist' };
    crSeriesMetaCache = {};

    let refreshStats;
    let refreshedPill;
    let recountResult = { updated: false };
    const previousForceAnimeScheduleRefresh = forceAnimeScheduleRefreshActive;
    forceAnimeScheduleRefreshActive = true;
    try {
        if (hasLiveTask) await startQueueWorker({ quietComplete: true });
        refreshStats = { ...stats };
        refreshedPill = hasLiveTask
            ? [...(syncSessionState.feed || [])].reverse().find((pill) => taskMatchesEntry(matchingTasks[0], pill.series_id, pill))
            : buildStoredPill(seriesId, entry, 'Up To Date');
        recountResult = await forceRefreshCrunchyrollEpisodeCount(seriesId, matchingTasks[0], refreshedPill);
    } finally {
        forceAnimeScheduleRefreshActive = previousForceAnimeScheduleRefresh;
    }
    const title = refreshedPill?.title || entry.title || matchingTasks[0].rawSeries || 'Entry';
    const result = refreshStats.failed > 0
        ? 'failed'
        : (refreshStats.updated > 0 || recountResult.updated ? 'updated' : 'up_to_date');

    stats = previousStats;
    syncSessionState.stats = previousSessionStats;
    syncSessionState.isActive = previousSessionActive;
    syncSessionState.target = previousSessionTarget;

    return { success: true, result, title };
}

async function debugRecheckCrunchyrollNewEpisodeTags(seriesIds = []) {
    const ids = Array.isArray(seriesIds) ? seriesIds.filter(Boolean) : [];
    const targetIds = ids.length > 0
        ? ids
        : (syncSessionState.feed || [])
            .filter((pill) => pill && (pill.is_airing || pill.airing || pill.has_new_ep))
            .map((pill) => pill.series_id)
            .filter(Boolean);

    const uniqueIds = [...new Set(targetIds)];
    const previousAlertSource = currentNewEpisodeAlertSource;
    currentNewEpisodeAlertSource = 'crunchyroll';
    crLatestEpisodeIndex = await fetchCrunchyrollLatestEpisodeIndex().catch(() => new Map());
    crSimulcastEpisodeIndex = await fetchCrunchyrollSimulcastEpisodeIndex().catch(() => new Map());

    const results = [];

    for (const seriesId of uniqueIds) {
        const entry = syncMemory[seriesId];
        if (!entry) {
            results.push({ series_id: seriesId, updated: false, reason: 'missing-memory-entry' });
            continue;
        }

        const before = {
            has_new_ep: Boolean(entry.has_new_ep),
            new_ep_count: getFiniteEpisodeNumber(entry.new_ep_count) || 0,
            cr_latest_episode: getFiniteEpisodeNumber(entry.cr_latest_episode),
            available_eps: getFiniteEpisodeNumber(entry.available_eps),
            total_eps: entry.total_eps
        };

        const watchedLocal = getFiniteEpisodeNumber(entry.eps) ?? 0;
        const watchedAbs = getFiniteEpisodeNumber(entry.cr_eps)
            ?? (getFiniteEpisodeNumber(entry.offset) !== null ? watchedLocal + getFiniteEpisodeNumber(entry.offset) : watchedLocal);
        const progressCandidates = buildNewEpisodeProgressCandidates(entry, watchedLocal, watchedAbs, watchedAbs);

        applyCrunchyrollNewEpisodeAlert(seriesId, entry, watchedLocal, entry, progressCandidates);

        const after = {
            has_new_ep: Boolean(entry.has_new_ep),
            new_ep_count: getFiniteEpisodeNumber(entry.new_ep_count) || 0,
            cr_latest_episode: getFiniteEpisodeNumber(entry.cr_latest_episode),
            available_eps: getFiniteEpisodeNumber(entry.available_eps),
            total_eps: entry.total_eps
        };

        syncMemory[seriesId] = entry;
        const pill = buildStoredPill(seriesId, entry, 'Up To Date');
        const sessionIndex = (syncSessionState.feed || []).findIndex((item) => item?.series_id === seriesId);
        if (sessionIndex >= 0) syncSessionState.feed[sessionIndex] = pill;
        else syncSessionState.feed.push(pill);
        broadcastToPopup("PILL_UPDATE", { stats: syncSessionState.stats, pill });

        results.push({
            series_id: seriesId,
            title: entry.title,
            updated: JSON.stringify(before) !== JSON.stringify(after),
            before,
            after
        });
    }

    await chrome.storage.local.set({ syncMemory });
    currentNewEpisodeAlertSource = previousAlertSource;
    return { success: true, mode: 'crunchyroll', checked: results.length, results };
}

async function debugCrunchyrollLatestForTitle(query = '') {
    const needle = String(query || '').toLowerCase();
    currentNewEpisodeAlertSource = 'crunchyroll';
    crLatestEpisodeIndex = await fetchCrunchyrollLatestEpisodeIndex().catch(() => new Map());
    crSimulcastEpisodeIndex = await fetchCrunchyrollSimulcastEpisodeIndex().catch(() => new Map());

    const memoryMatches = Object.entries(syncMemory || {})
        .filter(([, entry]) => {
            const haystack = [
                entry?.title,
                entry?.cr_series_title,
                entry?.cr_season_title,
                entry?.series_id,
                entry?.cr_series_id
            ].filter(Boolean).join(' ').toLowerCase();
            return !needle || haystack.includes(needle);
        })
        .map(([seriesId, entry]) => {
            const keys = [
                seriesId,
                entry?.cr_series_id && entry?.cr_season_sequence ? `${entry.cr_series_id}_S${entry.cr_season_sequence}` : null,
                entry?.cr_series_id
            ].filter(Boolean);
            return {
                seriesId,
                title: entry?.title,
                crSeriesId: entry?.cr_series_id,
                crSeasonSequence: entry?.cr_season_sequence,
                crSeasonId: entry?.cr_season_id,
                eps: entry?.eps,
                total_eps: entry?.total_eps,
                offset: entry?.offset,
                storedCrLatest: entry?.cr_latest_episode,
                storedCrNext: entry?.cr_next_expected_at,
                lookupKeys: keys,
                latestMatches: keys.map((key) => ({
                    key,
                    latest: crLatestEpisodeIndex.get(key) || null,
                    simulcast: crSimulcastEpisodeIndex.get(key) || null
                }))
            };
        });

    const result = {
        success: true,
        query,
        latestIndexSize: crLatestEpisodeIndex.size,
        memoryMatches
    };
    verboseTraceLog('[CR Latest Trace]', result);
    return result;
}

async function debugCrunchyrollNewlyAddedList(limit = 100) {
    const requested = Math.max(1, Math.min(500, Number(limit) || 100));
    let token = await getValidCrToken();
    const url = `https://www.crunchyroll.com/content/v2/discover/browse?type=episode&sort_by=newly_added&n=${requested}&preferred_audio_language=en-US&locale=en-US`;
    let response = await fetch(url, { method: "GET", headers: { "authorization": `Bearer ${token}` } });

    if (response.status === 401 || response.status === 403) {
        await chrome.storage.local.remove("cr_token");
        token = await fetchTokenFromActiveOrGhost();
        response = await fetch(url, { method: "GET", headers: { "authorization": `Bearer ${token}` } });
    }

    if (!response.ok) {
        throw new Error(`Crunchyroll newly-added debug rejected with status ${response.status}`);
    }

    const responseData = await response.json();
    const items = Array.isArray(responseData.data) ? responseData.data : [];
    const mapped = items.map((item) => {
        const meta = item.episode_metadata || {};
        return {
            title: meta.series_title || item.title || 'Unknown',
            seasonTitle: meta.season_title || null,
            episodeTitle: item.title || null,
            seriesId: meta.series_id || null,
            seasonId: meta.season_id || null,
            seasonNumber: getCrunchyrollSeasonNumber(meta),
            episodeNumber: parseCrunchyrollEpisodeNumber(meta),
            audioLocale: meta.audio_locale || null,
            roles: Array.isArray(meta.roles) ? meta.roles : [],
            isSpecial: isCrunchyrollSpecialEpisode(meta, item)
        };
    });

    const result = {
        success: true,
        requested,
        returned: items.length,
        items: mapped
    };
    verboseTraceLog('[CR Newly Added Debug]', result);
    return result;
}

async function debugRebuildCrunchyrollNewEpisodeTagsFromSimulcast(seriesIds = []) {
    const ids = Array.isArray(seriesIds) ? seriesIds.filter(Boolean) : [];
    const targetIds = ids.length > 0
        ? ids
        : Object.entries(syncMemory || {})
            .filter(([, entry]) => entry && isAiringEntry(entry))
            .map(([seriesId]) => seriesId);

    const uniqueIds = [...new Set(targetIds)];
    const previousAlertSource = currentNewEpisodeAlertSource;
    currentNewEpisodeAlertSource = 'crunchyroll';
    crSimulcastEpisodeIndex = await fetchCrunchyrollSimulcastEpisodeIndex().catch(() => new Map());

    const results = [];

    for (const seriesId of uniqueIds) {
        const entry = syncMemory[seriesId];
        if (!entry) {
            results.push({ series_id: seriesId, updated: false, reason: 'missing-memory-entry' });
            continue;
        }

        const before = {
            has_new_ep: Boolean(entry.has_new_ep),
            new_ep_count: getFiniteEpisodeNumber(entry.new_ep_count) || 0,
            available_eps: getFiniteEpisodeNumber(entry.available_eps),
            cr_latest_episode: getFiniteEpisodeNumber(entry.cr_latest_episode),
            cr_available_eps: getFiniteEpisodeNumber(entry.cr_available_eps),
            new_ep_count_source: entry.new_ep_count_source || null
        };

        clearNewEpisodeState(entry, 'crunchyroll');
        entry.available_eps = null;
        entry.cr_available_eps = null;
        entry.cr_latest_episode = null;
        entry.cr_latest_public_at = null;
        entry.is_delayed = false;

        const watchedLocal = getFiniteEpisodeNumber(entry.eps) ?? 0;
        const watchedAbs = getFiniteEpisodeNumber(entry.cr_eps)
            ?? (getFiniteEpisodeNumber(entry.offset) !== null ? watchedLocal + getFiniteEpisodeNumber(entry.offset) : watchedLocal);
        const progressCandidates = buildNewEpisodeProgressCandidates(entry, watchedLocal, watchedAbs, watchedAbs);
        const latest = getCrunchyrollLatestEpisode(seriesId, entry, { simulcastOnly: true, allowSimulcastFallback: true });

        if (latest && Number.isFinite(latest.episodeNumber)) {
            setNewEpisodeState(entry, latest.episodeNumber, progressCandidates, 'crunchyroll');
            const localLatestEpisode = getLocalCrunchyrollEpisode(entry, latest.episodeNumber);
            if (localLatestEpisode !== null) entry.available_eps = localLatestEpisode;
            entry.cr_latest_episode = latest.episodeNumber;
            entry.cr_latest_public_at = latest.lastPublic || null;
        }

        syncMemory[seriesId] = entry;
        const pill = buildStoredPill(seriesId, entry, 'Up To Date');
        const sessionIndex = (syncSessionState.feed || []).findIndex((item) => item?.series_id === seriesId);
        if (sessionIndex >= 0) syncSessionState.feed[sessionIndex] = pill;
        else syncSessionState.feed.push(pill);
        broadcastToPopup("PILL_UPDATE", { stats: syncSessionState.stats, pill });

        results.push({
            series_id: seriesId,
            title: entry.title,
            updated: true,
            latestSource: latest?.source || null,
            latestEpisode: getFiniteEpisodeNumber(latest?.episodeNumber),
            before,
            after: {
                has_new_ep: Boolean(entry.has_new_ep),
                new_ep_count: getFiniteEpisodeNumber(entry.new_ep_count) || 0,
                available_eps: getFiniteEpisodeNumber(entry.available_eps),
                cr_latest_episode: getFiniteEpisodeNumber(entry.cr_latest_episode),
                cr_available_eps: getFiniteEpisodeNumber(entry.cr_available_eps),
                new_ep_count_source: entry.new_ep_count_source || null
            }
        });
    }

    await chrome.storage.local.set({ syncMemory });
    currentNewEpisodeAlertSource = previousAlertSource;
    return { success: true, mode: 'crunchyroll-simulcast-fallback', checked: results.length, results };
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {

    if (request.action === "GET_BACKGROUND_STATE") {
        chrome.storage.local.set({ lastActiveTime: Date.now() });
        expireStaleTrackingState();
        sendResponse({
            isProcessing: isProcessing,
            syncSession: syncSessionState,
            activeTrackingState: activeTrackingState
        });
        return true;
    }


    if (request.action === "debug_cr_newly_added_list") {
        debugCrunchyrollNewlyAddedList(request.limit)
            .then((result) => sendResponse(result))
            .catch((error) => sendResponse({ success: false, error: error?.message || String(error) }));
        return true;
    }

    if (request.action === "debug_rebuild_cr_new_episode_tags_from_simulcast") {
        debugRebuildCrunchyrollNewEpisodeTagsFromSimulcast(request.series_ids || [])
            .then((result) => sendResponse(result))
            .catch((error) => sendResponse({ success: false, error: error?.message || String(error) }));
        return true;
    }

    if (request.action === "cancel_sync") {
        syncCancelRequested = true;
        syncWorkerRunId++;
        syncPrepareRunId++;
        processQueue = [];
        isProcessing = false;
        crSeriesMetaCache = {};
        syncSessionState.isActive = false;
        syncSessionState.feed = [];
        syncSessionState.stats = { total: 0, updated: 0, skipped: 0, failed: 0 };
        sendResponse({ success: true });
        return true;
    }

    if (request.action === "clear_all_data") {
        disconnectCloud().catch(() => {}).finally(() => {
            chrome.storage.local.clear(() => {
                resetRuntimeState();
                sendResponse({ success: true });
            });
        });
        return true;
    }

    if (request.action === "force_refresh_entry") {
        forceRefreshEntry(request.series_id)
            .then((result) => sendResponse(result))
            .catch((error) => sendResponse({ success: false, error: error?.message || 'Entry refresh failed.' }));
        return true;
    }

    if (request.action === "seasonal_plan_to_watch") {
        const anilistId = Number(request.anilist_id);
        const malId = Number(request.mal_id);
        pushSyncUpdate(
            Number.isFinite(anilistId) ? anilistId : null,
            Number.isFinite(malId) ? malId : null,
            0,
            'plan_to_watch',
            null
        )
            .then(async () => {
                await addAuditLogEntry({
                    type: "success",
                    action: "Planned seasonal anime",
                    target: "MAL / AniList",
                    title: request.title || 'Seasonal lineup',
                    details: "Plan to Watch"
                });
                sendResponse({ success: true });
            })
            .catch(async (error) => {
                await addAuditLogEntry({
                    type: "error",
                    action: "Seasonal plan failed",
                    target: "MAL / AniList",
                    title: request.title || 'Seasonal lineup',
                    details: "Plan to Watch",
                    error: error?.message || 'Account update failed'
                });
                sendResponse({ success: false, error: error?.message || 'Account update failed.' });
        });
        return true;
    }

    if (request.action === "fetch_anime_schedule_timetable_rows") {
        const today = new Date();
        const nextWeek = new Date(today.getTime() + 7 * 24 * 60 * 60 * 1000);
        Promise.all([
            fetchAnimeScheduleTimetableRows(today),
            fetchAnimeScheduleTimetableRows(nextWeek)
        ]).then(([rows1, rows2]) => {
            const allRows = [...rows1, ...rows2];
            const seen = new Set();
            const uniqueRows = [];
            for (const r of allRows) {
                const key = `${r.route}:${r.airType}:${r.episodeNumber}:${r.episodeDate}`;
                if (!seen.has(key)) {
                    seen.add(key);
                    uniqueRows.push(r);
                }
            }
            sendResponse({ success: true, rows: uniqueRows });
        }).catch((error) => {
            sendResponse({ success: false, error: error?.message || String(error) });
        });
        return true;
    }

    if (request.action === "fetch_anime_schedule_release_times") {
        const route = String(request.route || "").trim().toLowerCase();
        if (!/^[a-z0-9-]{1,120}$/.test(route)) {
            sendResponse({ success: false, error: "Invalid AnimeSchedule route." });
            return true;
        }

        const cacheKey = `${route}:${ANIME_SCHEDULE_TIMEZONE}`;
        const cached = animeScheduleReleaseTimeCache.get(cacheKey);
        if (cached && Date.now() - cached.fetchedAt < ANIME_SCHEDULE_TIMETABLE_CACHE_MS) {
            sendResponse({ success: true, route, releaseTimes: cached.releaseTimes || [] });
            return true;
        }

        callCloudFunction("anime-schedule", {
            action: "release_time",
            route,
            tz: ANIME_SCHEDULE_TIMEZONE
        })
            .then((result) => {
                const releaseTimes = Array.isArray(result.releaseTimes) ? result.releaseTimes : [];
                animeScheduleReleaseTimeCache.set(cacheKey, { fetchedAt: Date.now(), releaseTimes });
                sendResponse({ success: true, route, releaseTimes });
            })
            .catch((error) => sendResponse({ success: false, error: error?.message || "Release times unavailable." }));
        return true;
    }

    if (request.action === "seasonal_remove_plan_to_watch") {
        const anilistId = Number(request.anilist_id);
        const malId = Number(request.mal_id);
        deleteFromServices(
            Number.isFinite(malId) ? malId : null,
            Number.isFinite(anilistId) ? anilistId : null
        )
            .then(async () => {
                await addAuditLogEntry({
                    type: "success",
                    action: "Removed seasonal anime",
                    target: "MAL / AniList",
                    title: request.title || 'Seasonal lineup',
                    details: "Deleted from Watchlist"
                });
                sendResponse({ success: true });
            })
            .catch(async (error) => {
                await addAuditLogEntry({
                    type: "error",
                    action: "Seasonal remove failed",
                    target: "MAL / AniList",
                    title: request.title || 'Seasonal lineup',
                    details: "Delete from Watchlist",
                    error: error?.message || 'Account delete failed'
                });
                sendResponse({ success: false, error: error?.message || 'Account delete failed.' });
            });
        return true;
    }

    if (request.action === "check_live_watchlist_status") {
        const anilistId = Number(request.anilist_id);
        const malId = Number(request.mal_id);

        (async () => {
            const prefs = await chrome.storage.local.get(['sync_mode', 'mal_access_token', 'anilist_access_token', 'anilist_username']);
            const mode = prefs.sync_mode || 'mal';

            if ((mode === 'anilist' || mode === 'both') && Number.isFinite(anilistId) && prefs.anilist_access_token && prefs.anilist_username) {
                try {
                    const q = `query ($mediaId: Int, $userName: String) { MediaList(mediaId: $mediaId, userName: $userName) { status } }`;
                    const data = await executeAniListQuery(q, { mediaId: anilistId, userName: prefs.anilist_username });
                    const status = data?.data?.MediaList?.status;
                    if (status) {
                        const mapped = {
                            'PLANNING': 'plan_to_watch',
                            'CURRENT': 'watching',
                            'COMPLETED': 'completed',
                            'PAUSED': 'on_hold',
                            'DROPPED': 'dropped',
                            'REPEATING': 'watching'
                        }[status] || 'plan_to_watch';
                        return { success: true, status: mapped };
                    }
                } catch (e) {
                    console.error("[Sync Engine] AniList live status query failed:", e);
                }
            }

            if ((mode === 'mal' || mode === 'both') && Number.isFinite(malId) && prefs.mal_access_token) {
                try {
                    const res = await fetch(`https://api.myanimelist.net/v2/anime/${malId}?fields=my_list_status`, {
                        headers: { 'Authorization': `Bearer ${prefs.mal_access_token}` }
                    });
                    if (res.ok) {
                        const malData = await res.json();
                        const status = malData?.my_list_status?.status;
                        if (status) {
                            return { success: true, status: status };
                        }
                    }
                } catch (e) {
                    console.error("[Sync Engine] MAL live status query failed:", e);
                }
            }

            return { success: true, status: null };
        })()
            .then((result) => sendResponse(result))
            .catch((error) => sendResponse({ success: false, error: error?.message || 'Live check failed' }));
        return true;
    }

    if (request.action === "debug_recheck_cr_new_episode_tags") {
        debugRecheckCrunchyrollNewEpisodeTags(request.series_ids || [])
            .then((result) => sendResponse(result))
            .catch((error) => sendResponse({ success: false, error: error?.message || 'CR new episode debug recheck failed.' }));
        return true;
    }
    if (request.action === "debug_cr_latest_for_title") {
        debugCrunchyrollLatestForTitle(request.query || '')
            .then((result) => sendResponse(result))
            .catch((error) => sendResponse({ success: false, error: error?.message || 'CR latest debug failed.' }));
        return true;
    }

    if (request.action === "check_auth") {
        chrome.storage.local.get(['mal_access_token', 'mal_username', 'anilist_access_token', 'anilist_username'], (data) => {
            sendResponse({
                mal_connected: !!data.mal_access_token,
                mal_username: data.mal_username || "Linked",
                anilist_connected: !!data.anilist_access_token,
                anilist_username: data.anilist_username || "Linked"
            });

            // Proactively fetch MAL username if missing/generic
            if (data.mal_access_token && (!data.mal_username || data.mal_username === 'Linked')) {
                fetch('https://api.myanimelist.net/v2/users/@me', {
                    headers: { 'Authorization': `Bearer ${data.mal_access_token}` }
                })
                .then(async (r) => {
                    if (r.status === 401 || r.status === 403) {
                        await clearServiceAuth('mal');
                    } else if (r.ok) {
                        const userData = await r.json();
                        if (userData && userData.name) {
                            await chrome.storage.local.set({ mal_username: userData.name });
                        }
                    }
                })
                .catch(e => console.error("Proactive MAL username fetch failed:", e));
            }

            // Proactively fetch AniList username if missing/generic
            if (data.anilist_access_token && (!data.anilist_username || data.anilist_username === 'Linked')) {
                const query = `query { Viewer { name } }`;
                fetch('https://graphql.anilist.co', {
                    method: 'POST',
                    headers: {
                        'Authorization': `Bearer ${data.anilist_access_token}`,
                        'Content-Type': 'application/json',
                        'Accept': 'application/json'
                    },
                    body: JSON.stringify({ query })
                })
                .then(async (r) => {
                    if (r.status === 401 || r.status === 403) {
                        await clearServiceAuth('anilist');
                        return null;
                    }
                    return r.json();
                })
                .then(async (userData) => {
                    if (userData) {
                        if (userData.data?.Viewer?.name) {
                            await chrome.storage.local.set({ anilist_username: userData.data.Viewer.name });
                        } else if (Array.isArray(userData.errors)) {
                            const isAuthError = userData.errors.some(error => {
                                const message = String(error.message || '').toLowerCase();
                                const status = Number(error.status || error.extensions?.status);
                                return status === 401 || status === 403 || message.includes('unauthorized') || message.includes('invalid token') || message.includes('access token');
                            });
                            if (isAuthError) {
                                await clearServiceAuth('anilist');
                            }
                        }
                    }
                })
                .catch(e => console.error("Proactive AniList username fetch failed:", e));
            }
        });
        return true;
    }

    if (request.action === "authenticate_mal") { authenticateMAL().then(res => sendResponse(res)); return true; }
    if (request.action === "authenticate_anilist") { authenticateAniList().then(res => sendResponse(res)); return true; }

    if (request.action === "logout_mal") { chrome.storage.local.remove(['mal_access_token', 'mal_refresh_token', 'mal_username'], () => { sendResponse({ success: true }); }); return true; }
    if (request.action === "logout_anilist") { chrome.storage.local.remove(['anilist_access_token', 'anilist_username'], () => { sendResponse({ success: true }); }); return true; }
    if (request.action === "cloud_status") { getCloudStatus().then(sendResponse); return true; }
    if (request.action === "cloud_connect") {
        connectCloud(request.provider)
            .then(async (state) => {
                sendResponse(state);
            })
            .catch(async (error) => {
                sendResponse({
                    ...(await getCloudStatus()),
                    success: false,
                    error: error.message || "Cloud connection failed."
                });
            });
        return true;
    }
    if (request.action === "cloud_sync") {
        syncCloudState({ forceUpload: !!request.forceUpload })
            .then(async (state) => {
                sendResponse(state);
            })
            .catch(async (error) => {
                sendResponse({
                    ...(await getCloudStatus()),
                    success: false,
                    error: error.message || "Cloud sync failed."
                });
            });
        return true;
    }
    if (request.action === "cloud_disconnect") {
        disconnectCloud()
            .then(async (state) => {
                sendResponse(state);
            })
            .catch(async (error) => {
                sendResponse({
                    ...(await getCloudStatus()),
                    success: false,
                    error: error.message || "Cloud disconnect failed."
                });
            });
        return true;
    }
    if (request.action === "debug_force_sequel_hint") {
        (async () => {
            const sourcePill = findDebugSequelSourcePill(request);
            if (!sourcePill) {
                sendResponse({ success: false, error: "No matching dashboard pill found in the current feed." });
                return;
            }

            if (syncSessionState.target !== "Watchlist") {
                sendResponse({ success: false, error: "Force sequel hint only works while the Watchlist dashboard feed is active." });
                return;
            }

            clearQueuedWatchOrderKeysForSource(sourcePill);
            clearWatchOrderHintPillsForSource(sourcePill);
            const visitedSourceAniListIds = new Set();
            let currentSourcePill = sourcePill;

            while (currentSourcePill?.anilist_id && !visitedSourceAniListIds.has(Number(currentSourcePill.anilist_id))) {
                visitedSourceAniListIds.add(Number(currentSourcePill.anilist_id));

                const watchOrderHint = await fetchWatchOrderHint(currentSourcePill.anilist_id, {
                    includeUndatedSideStories: true,
                    includeNextNeighborhood: true,
                    maxSideEntries: 12
                });
                if (!watchOrderHint) break;

                publishWatchOrderHintPills(currentSourcePill, watchOrderHint);

                const nextAniListId = watchOrderHint.main_next?.anilist_id;
                if (!nextAniListId || visitedSourceAniListIds.has(Number(nextAniListId))) break;

                currentSourcePill = findSessionHintPillByGroupAndAniList(sourcePill.group_id, nextAniListId);
                if (!currentSourcePill) break;
            }

            const createdHints = (syncSessionState.feed || [])
                .filter((entry) => entry?.is_sequel_hint && entry.group_id === sourcePill.group_id)
                .map((entry) => ({
                    series_id: entry.series_id,
                    title: entry.title,
                    watch_order_type: entry.watch_order_type,
                    anilist_id: entry.anilist_id
                }))
                .sort((a, b) => {
                    const aPill = (syncSessionState.feed || []).find((entry) => entry?.series_id === a.series_id);
                    const bPill = (syncSessionState.feed || []).find((entry) => entry?.series_id === b.series_id);
                    return Number(aPill?.group_order || 999) - Number(bPill?.group_order || 999);
                });

            sendResponse({
                success: true,
                source: { series_id: sourcePill.series_id, title: sourcePill.title },
                created: createdHints,
                next_source_series_id: null,
                next_source_title: null
            });
        })().catch((error) => {
            sendResponse({ success: false, error: error?.message || "Could not force sequel hint." });
        });
        return true;
    }
    if (request.action === "dismiss_watch_order_hint") {
        const hintSeriesId = request.series_id;
        const sourceSeriesId = request.source_series_id;
        const hintAniListId = request.anilist_id;

        if (hintSeriesId) {
            syncSessionState.feed = (syncSessionState.feed || []).filter((entry) => entry?.series_id !== hintSeriesId);
        }
        if (sourceSeriesId && hintAniListId) {
            removeWatchOrderHintFromMemory(sourceSeriesId, hintAniListId);
            removeWatchOrderHintFromSession(sourceSeriesId, hintAniListId);
        }

        sendResponse({ success: true });
        return true;
    }

if (request.action === "start_sync") {
        chrome.storage.local.get(["syncMemory", "new_episode_alert_source"], async (data) => {
            const prepareRunId = ++syncPrepareRunId;
            const isStalePrepareRun = () => syncCancelRequested || prepareRunId !== syncPrepareRunId;
            let startResponseSent = false;
            const safeSendStartResponse = (payload) => {
                if (startResponseSent) return;
                startResponseSent = true;
                sendResponse(payload);
            };
            syncCancelRequested = false;
            syncWorkerRunId++;
            processQueue = [];
            isProcessing = false;
            crSeriesMetaCache = {};
            animeScheduleTimetableCache.clear();
            syncSessionState = { isActive: true, stats: { total: 0, updated: 0, skipped: 0, failed: 0 }, feed: [], target: request.target };
            queuedSequelHintKeys = new Set();
            if (data.syncMemory) {
                syncMemory = data.syncMemory;
                let cleaned = false;
                for (let key in syncMemory) {
                    if (syncMemory[key].description) { delete syncMemory[key].description; cleaned = true; }
                }
                if (cleaned) chrome.storage.local.set({ syncMemory: syncMemory });
            }

            currentNewEpisodeAlertSource = data.new_episode_alert_source === 'crunchyroll' ? 'crunchyroll' : 'japanese';
            broadcastSyncPhase(
                currentNewEpisodeAlertSource === 'crunchyroll'
                    ? 'Fetching Crunchyroll release calendars...'
                    : 'Preparing Japanese airing schedule checks...'
            );
            const crLatestEpisodeIndexPromise = currentNewEpisodeAlertSource === 'crunchyroll'
                ? fetchCrunchyrollLatestEpisodeIndex().catch(() => new Map())
                : Promise.resolve(new Map());
            const crSimulcastEpisodeIndexPromise = currentNewEpisodeAlertSource === 'crunchyroll'
                ? fetchCrunchyrollSimulcastEpisodeIndex().catch(() => new Map())
                : Promise.resolve(new Map());
            crLatestEpisodeIndex = new Map();
            crSimulcastEpisodeIndex = new Map();

            const authState = await chrome.storage.local.get(['sync_mode', 'mal_access_token', 'anilist_access_token']);
            if (isStalePrepareRun()) return;
            const mode = authState.sync_mode || 'mal';
            const missingMal = (mode === 'mal' || mode === 'both') && !authState.mal_access_token;
            const missingAniList = (mode === 'anilist' || mode === 'both') && !authState.anilist_access_token;

            if (missingMal) showAuthWarning('mal', 'missing');
            if (missingAniList) showAuthWarning('anilist', 'missing');

            if ((mode === 'mal' && missingMal) ||
                (mode === 'anilist' && missingAniList) ||
                (mode === 'both' && missingMal && missingAniList)) {
                safeSendStartResponse({ success: false, error: "Selected sync account is not connected." });
                return;
            }

            if (request.target === 'Watchlist' || request.target === 'History') {
                broadcastSyncPhase('Validating Crunchyroll session...');
                try {
                    const needsIpRefresh = await shouldRefreshCrTokenForIpChange();
                    if (needsIpRefresh) {
                        await getValidCrToken({ forceFresh: true });
                    }
                    if (isStalePrepareRun()) return;
                } catch (error) {
                    console.warn("Crunchyroll IP change check failed; falling back to cached session if available.", error?.message || error);
                }
            }

            // Fetch the active account ID dynamically
            broadcastSyncPhase('Loading Crunchyroll profile...');
            const myAccountId = await getActiveCrunchyrollProfileId();
            if (isStalePrepareRun()) return;

            // If no ID is returned (e.g., not logged in), abort the sync safely
            if (!myAccountId) {
                safeSendStartResponse({ success: false });
                return;
            }

            const fetchCrunchyrollSource = request.target === 'History' ? fetchCrunchyrollWatchHistory : fetchCrunchyrollWatchlist;
            broadcastSyncPhase(request.target === 'History' ? 'Fetching Crunchyroll watch history...' : 'Fetching Crunchyroll watchlist...');
            fetchCrunchyrollSource(myAccountId).then(async rawList => {
                if (isStalePrepareRun()) return;
                safeSendStartResponse({ success: true, count: Array.isArray(rawList) ? rawList.length : 0 });
                broadcastSyncPhase('Matching Crunchyroll seasons and progress...');
                const list = await prepareCrunchyrollSyncItems(rawList, request.target);
                if (isStalePrepareRun()) return;
                const watchlistHistoryOverlayMap = new Map();
                const activeKeys = new Set();
                const activeSeriesIds = new Set();
                const activeSeriesMeta = new Map();
                const carriedStoredKeys = new Set();
                const queuedTasks = [];
                const forcedVisibleStoredPills = [];
                const forcedVisibleStoredPillKeys = new Set();

                for (let item of list) {
                    let meta = getCrunchyrollItemMeta(item);
                    if (!meta || (!meta.series_id && !meta.series_title && !item.parent_id)) continue;
                    let rawSeries = meta.series_title || item.panel?.title || "Unknown";
                    let sNum = getCrunchyrollSeasonNumber(meta);
                    let baseId = getCrunchyrollBaseId(item, meta);
                    let uniqueKey = `${baseId}_S${sNum}`;
                    const historyOverlayItem = request.target === 'Watchlist' ? watchlistHistoryOverlayMap.get(uniqueKey) : null;
                    if (historyOverlayItem && shouldUseHistoryForWatchlistItem(item, historyOverlayItem)) {
                        item = historyOverlayItem;
                        meta = getCrunchyrollItemMeta(item);
                        rawSeries = meta.series_title || item.panel?.title || "Unknown";
                        sNum = getCrunchyrollSeasonNumber(meta);
                        baseId = getCrunchyrollBaseId(item, meta);
                        uniqueKey = `${baseId}_S${sNum}`;
                    }
                    const progress = extractWatchProgress(item, meta);
                    const rawCrSeriesId = meta.series_id || item.parent_id || null;
                    if (rawCrSeriesId) {
                        activeSeriesIds.add(rawCrSeriesId);
                        if (!activeSeriesMeta.has(rawCrSeriesId)) {
                            activeSeriesMeta.set(rawCrSeriesId, { title: rawSeries });
                        }
                    }

                    const legacyEntry = syncMemory[baseId];
                    const legacySeason = Number(legacyEntry?.cr_season_sequence);
                    const canMigrateLegacyEntry = Number.isFinite(legacySeason) ? legacySeason === Number(sNum) : Number(sNum) === 1;
                    if (!syncMemory[uniqueKey] && legacyEntry && canMigrateLegacyEntry) {
                        syncMemory[uniqueKey] = { ...legacyEntry };
                        syncMemory[uniqueKey].last_silent_check = 0;
                        delete syncMemory[baseId];
                        chrome.storage.local.set({ syncMemory: syncMemory });
                    }

                    const isHiddenCurrentEntry = isHiddenEntry(syncMemory[uniqueKey]);
                    if (isHiddenCurrentEntry) {
                        activeKeys.add(uniqueKey);
                        continue;
                    }
                    if (isCrunchyrollSpecialMeta(meta, item) && getHiddenSpecialEntryKey(uniqueKey)) {
                        activeKeys.add(uniqueKey);
                        activeKeys.add(`${uniqueKey}_OVA`);
                        const storedMain = findStoredMainEntryForCrunchyroll(syncMemory, rawCrSeriesId, rawSeries, null);
                        if (storedMain) {
                            carriedStoredKeys.add(storedMain.seriesId);
                            if (!forcedVisibleStoredPillKeys.has(storedMain.seriesId)) {
                                const forcedPill = buildForcedCurrentStoredPill(storedMain.seriesId, storedMain.entry, rawSeries);
                                if (forcedPill) {
                                    forcedVisibleStoredPills.push(forcedPill);
                                    forcedVisibleStoredPillKeys.add(storedMain.seriesId);
                                }
                            }
                        }
                        continue;
                    }

                    if (
                        request.target === 'Watchlist' &&
                        isCrunchyrollSpecialMeta(meta, item) &&
                        isUnstartedCrunchyrollItem(item, progress)
                    ) {
                        const storedMain = findStoredMainEntryForCrunchyroll(syncMemory, rawCrSeriesId, rawSeries, null);
                        if (storedMain) {
                            carriedStoredKeys.add(storedMain.seriesId);
                            if (!forcedVisibleStoredPillKeys.has(storedMain.seriesId)) {
                                const forcedPill = buildForcedCurrentStoredPill(storedMain.seriesId, storedMain.entry, rawSeries);
                                if (forcedPill) {
                                    forcedVisibleStoredPills.push(forcedPill);
                                    forcedVisibleStoredPillKeys.add(storedMain.seriesId);
                                }
                            }
                            continue;
                        }
                    }

                    const storedCrunchyrollEntry = findCrunchyrollIdentityEntry(
                        uniqueKey,
                        rawCrSeriesId,
                        sNum,
                        { ...progress, crLatestEpisode: parseCrunchyrollEpisodeNumber(meta) },
                        rawSeries,
                        meta.season_id
                    )
                        || findOffsetBackedCrunchyrollEntry(uniqueKey, rawCrSeriesId, sNum, progress.watchedAbs, rawSeries, meta.season_id);
                    const shouldPreferSpecialResolution = Boolean(
                        storedCrunchyrollEntry
                        && request.target === 'Watchlist'
                        && looksLikeStandaloneOverflowSpecial(item, meta, progress, storedCrunchyrollEntry.entry?.total_eps)
                    );
                    if (storedCrunchyrollEntry) {
                        if (shouldPreferSpecialResolution) {
                            carriedStoredKeys.add(storedCrunchyrollEntry.seriesId);
                            const task = buildCrunchyrollQueueTask(item, request.target);
                            if (task) {
                                task.progress = { ...task.progress, isSpecial: true };
                                queuedTasks.push(task);
                            }
                            continue;
                        }
                        activeKeys.add(uniqueKey);
                        activeKeys.add(storedCrunchyrollEntry.seriesId);
                        const task = buildCrunchyrollQueueTask(item, request.target);
                        if (task) {
                            task.series_id = storedCrunchyrollEntry.seriesId;
                            queuedTasks.push(task);
                        }
                        continue;
                    }

                    activeKeys.add(uniqueKey);
                    const task = buildCrunchyrollQueueTask(item, request.target);
                    if (task) queuedTasks.push(task);
                }

                if (request.target === 'Watchlist' || request.target === 'History') {
                    broadcastSyncPhase('Checking airing delays and finales...');
                    try {
                        await precheckAnimeScheduleDelaysForSync(syncMemory, queuedTasks, activeSeriesIds);
                    } catch (error) {
                        console.warn("AnimeSchedule delay precheck failed:", error?.message || error);
                    }
                }

                broadcastSyncPhase('Preparing synced anime cards...');
                const manualPills = request.target === 'Watchlist' ? getVisibleManualPills(syncMemory) : [];
                const storedPills = request.target === 'Watchlist'
                    ? [...forcedVisibleStoredPills, ...getActiveSeriesStoredPills(syncMemory, activeKeys, activeSeriesIds, activeSeriesMeta, carriedStoredKeys)
                        .filter((pill) => !forcedVisibleStoredPillKeys.has(pill.series_id))]
                        .filter((pill) => !queuedTasksContainPill(queuedTasks, pill))
                    : [];

                if (queuedTasks.length > 0 || manualPills.length > 0 || storedPills.length > 0) {
                    if (isStalePrepareRun()) return;
                    const queuedRunId = syncWorkerRunId;
                    if (currentNewEpisodeAlertSource === 'crunchyroll') {
                        broadcastSyncPhase('Finalizing Crunchyroll episode availability...');
                    }
                    crLatestEpisodeIndex = await crLatestEpisodeIndexPromise;
                    crSimulcastEpisodeIndex = await crSimulcastEpisodeIndexPromise;
                    if (isStalePrepareRun()) return;
                    stats = {
                        total: queuedTasks.length,
                        feedTotal: queuedTasks.length + storedPills.length + manualPills.length,
                        updated: 0,
                        skipped: 0,
                        failed: 0
                    };
                    processQueue = queuedTasks;
                    syncSessionState = { isActive: true, stats: stats, feed: [], target: request.target };
                    crSeriesMetaCache = {};

                    for (const storedPill of [...storedPills, ...manualPills]) {
                        if (isStalePrepareRun()) return;
                        syncSessionState.feed.push(storedPill);
                        broadcastToPopup("PILL_UPDATE", { stats: stats, pill: storedPill });
                        queueSequelHintForPill(storedPill);
                    }
                    (async () => {
                        try {
                            const shouldCompleteRolledOverSeasons = request.target === 'Watchlist' || request.target === 'History';
                            let rolloverHistoryEvidence = null;
                            const rolloverCandidates = shouldCompleteRolledOverSeasons ? getRolloverCompletionCandidates(syncMemory, queuedTasks) : [];
                            const needsRolloverHistory = rolloverCandidates.length > 0;
                            let historyRawList = null;
                            if (needsRolloverHistory) {
                                const relevantSeriesIds = new Set([
                                    ...rolloverCandidates.map((candidate) => candidate.task.rawSeriesId).filter(Boolean)
                                ]);
                                historyRawList = request.target === 'History'
                                    ? rawList
                                    : await fetchCrunchyrollWatchHistory(myAccountId);
                                if (syncCancelRequested || queuedRunId !== syncWorkerRunId) return;
                                if (rolloverCandidates.length > 0) {
                                    rolloverHistoryEvidence = await buildCrunchyrollHistoryCompletionEvidence(historyRawList, relevantSeriesIds);
                                    if (syncCancelRequested || queuedRunId !== syncWorkerRunId) return;
                                }
                            }
                            const rolloverCompletions = rolloverCandidates.length > 0 ? completeRolledOverSeasons(syncMemory, queuedTasks, rolloverHistoryEvidence, rolloverCandidates) : [];
                            if (syncCancelRequested || queuedRunId !== syncWorkerRunId) return;
                            if (rolloverCompletions.length > 0) {
                                chrome.storage.local.set({ syncMemory: syncMemory });
                                for (const completion of rolloverCompletions) {
                                    if (syncCancelRequested || queuedRunId !== syncWorkerRunId) return;
                                    stats.updated++;
                                    syncSessionState.stats = stats;
                                    const completedPill = attachCrunchyrollGroup(
                                        buildStoredPill(completion.seriesId, completion.entry, "Updated"),
                                        completion.entry.cr_series_id,
                                        completion.entry.cr_series_title || completion.entry.title,
                                        completion.entry.cr_season_sequence
                                    );
                                    const existingIdx = syncSessionState.feed.findIndex((item) => item.series_id === completion.seriesId);
                                    if (existingIdx >= 0) syncSessionState.feed[existingIdx] = completedPill;
                                    else syncSessionState.feed.push(completedPill);
                                    broadcastToPopup("PILL_UPDATE", { stats: stats, pill: completedPill });
                                    try {
                                        await pushSyncUpdate(completion.entry.anilist_id, completion.entry.mal_id, completion.entry.eps, completion.entry.status, null);
                                    } catch (e) {
                                        console.error("[Sync Engine] Rollover completion push failed:", e);
                                    }
                                }
                            }
                        } catch (error) {
                            console.error("[Sync Engine] Watch-history rollover proof failed:", error);
                        }

                        if (syncCancelRequested || queuedRunId !== syncWorkerRunId) return;
                        if (processQueue.length > 0) startQueueWorker();
                        else {
                            syncSessionState.isActive = false;
                            broadcastToPopup("SYNC_COMPLETE", { stats: stats });
                        }
                    })();
                } else {
                    crLatestEpisodeIndex = await crLatestEpisodeIndexPromise;
                    crSimulcastEpisodeIndex = await crSimulcastEpisodeIndexPromise;
                    if (isStalePrepareRun()) return;
                    syncSessionState = { isActive: false, stats: { total: 0, updated: 0, skipped: 0, failed: 0 }, feed: [], target: request.target };
                    broadcastToPopup("SYNC_COMPLETE", { stats: { total: 0, updated: 0, skipped: 0, failed: 0 } });
                }
            }).catch(() => {
                if (!isStalePrepareRun()) safeSendStartResponse({ success: false });
            });
        });
        return true;
    }

    if (request.action === "manual_search") {
        const query = `query ($search: String) { Page(page: 1, perPage: 10) { media(search: $search, type: ANIME) { id idMal format episodes title { romaji english } startDate { year } coverImage { extraLarge large medium } } } }`;
        executeAniListQuery(query, { search: request.query })
        .then(async data => {
            let results = data.data.Page.media.map(anime => ({
                id: anime.id,
                idMal: anime.idMal,
                format: anime.format,
                episodes: anime.episodes,
                title: { english: anime.title.english, romaji: anime.title.romaji },
                startDate: { year: anime.startDate.year || '?' },
                cover: anime.coverImage.extraLarge || anime.coverImage.large || anime.coverImage.medium
            })).filter(a => a.idMal || a.id);

            // --- NEW: Jikan Fallback for Search Results ---
            for (let res of results) {
                // Only ask Jikan if AniList failed to provide the episodes
                if (!res.episodes && res.idMal) {
                    if (Date.now() > (typeof malCooldownUntil !== 'undefined' ? malCooldownUntil : 0)) {
                        try {
                            let jikanRes = await fetch(`https://api.jikan.moe/v4/anime/${res.idMal}`);
                            if (jikanRes.status === 429) {
                                malCooldownUntil = Date.now() + 10000;
                            } else if (jikanRes.ok) {
                                let jikanData = await jikanRes.json();
                                if (jikanData.data && jikanData.data.episodes) res.episodes = jikanData.data.episodes;
                            }
                            // Sleep for 350ms to respect Jikan's rate limits
                            await new Promise(r => setTimeout(r, 350));
                        } catch (e) { }
                    }
                }
                if (!res.episodes) res.episodes = '?'; // Safe default for UI
            }
            broadcastToPopup("MANUAL_SEARCH_RESULTS", { results: results, uid: request.uid });
        })
        .catch(err => broadcastToPopup("MANUAL_SEARCH_RESULTS", { results: [], uid: request.uid }));
    }

    if (request.action === "manual_search_id") {
        const parsedId = parseInt(request.mal_id, 10);
        if (!Number.isFinite(parsedId)) {
            broadcastToPopup("MANUAL_SEARCH_RESULTS", { results: [], uid: request.uid });
            return;
        }

        const malQuery = `query ($id: Int) { Media(idMal: $id, type: ANIME) { id idMal episodes title { romaji english } startDate { year } coverImage { extraLarge large medium } } }`;
        const anilistQuery = `query ($id: Int) { Media(id: $id, type: ANIME) { id idMal episodes title { romaji english } startDate { year } coverImage { extraLarge large medium } } }`;

        executeAniListQuery(malQuery, { id: parsedId })
        .then(async data => {
            let anime = data?.data?.Media || null;

            // If not found by MAL ID, fallback to AniList ID lookup.
            if (!anime) {
                try {
                    const altData = await executeAniListQuery(anilistQuery, { id: parsedId });
                    anime = altData?.data?.Media || null;
                } catch (e) { }
            }

            if (anime && (anime.id || anime.idMal)) {
                let results = [{
                    id: anime.id,
                    idMal: anime.idMal,
                    episodes: anime.episodes,
                    title: { english: anime.title.english, romaji: anime.title.romaji },
                    startDate: { year: anime.startDate.year || '?' },
                    cover: anime.coverImage.extraLarge || anime.coverImage.large || anime.coverImage.medium
                }];

                let res = results[0];
                if (!res.episodes && res.idMal) {
                    try {
                        let jikanRes = await fetch(`https://api.jikan.moe/v4/anime/${res.idMal}`);
                        if (jikanRes.ok) {
                            let jikanData = await jikanRes.json();
                            if (jikanData.data && jikanData.data.episodes) res.episodes = jikanData.data.episodes;
                        }
                    } catch (e) { }
                }
                if (!res.episodes) res.episodes = '?';
                broadcastToPopup("MANUAL_SEARCH_RESULTS", { results: results, uid: request.uid });
            } else {
                broadcastToPopup("MANUAL_SEARCH_RESULTS", { results: [], uid: request.uid });
            }
        })
        .catch(err => broadcastToPopup("MANUAL_SEARCH_RESULTS", { results: [], uid: request.uid }));
    }

    if (request.action === "manual_add_entry") {
        chrome.storage.local.get("syncMemory", async (data) => {
            const latestMemory = (data && data.syncMemory && typeof data.syncMemory === 'object') ? data.syncMemory : {};
            syncMemory = latestMemory;

            const malId = request.mal_id ? parseInt(request.mal_id, 10) : null;
            const anilistId = request.anilist_id ? parseInt(request.anilist_id, 10) : null;
            const parsedTotal = parseInt(request.total_eps, 10);
            const totalEps = Number.isFinite(parsedTotal) && parsedTotal > 0 ? parsedTotal : '?';
            const cachedDuplicateId = findCachedSeriesIdByMedia(syncMemory, malId, anilistId);
            const seriesId = cachedDuplicateId || createManualSeriesId(syncMemory, malId, anilistId);
            const existingEntry = syncMemory[seriesId] || {};
            const wasHiddenEntry = isHiddenEntry(existingEntry);
            if (cachedDuplicateId && !request.show_existing) {
                sendResponse({
                    success: false,
                    duplicate_cached: true,
                    duplicate_hidden: wasHiddenEntry,
                    series_id: seriesId,
                    title: existingEntry.title || request.title || 'this entry'
                });
                return;
            }

            if (cachedDuplicateId && request.show_existing) {
                const mediaDetails = await fetchManualMediaDetails(malId, anilistId);
                if (mediaDetails && Object.keys(mediaDetails).length > 0) {
                    existingEntry.mal_id = Number.isFinite(Number(mediaDetails.mal_id)) ? Number(mediaDetails.mal_id) : existingEntry.mal_id;
                    existingEntry.anilist_id = Number.isFinite(Number(mediaDetails.anilist_id)) ? Number(mediaDetails.anilist_id) : existingEntry.anilist_id;
                    existingEntry.title = mediaDetails.title || existingEntry.title;
                    existingEntry.cover = mediaDetails.cover || existingEntry.cover;
                    existingEntry.coverLg = mediaDetails.coverLg || existingEntry.coverLg;
                    existingEntry.total_eps = mediaDetails.total_eps || existingEntry.total_eps;
                    existingEntry.available_eps = mediaDetails.available_eps ?? existingEntry.available_eps;
                    existingEntry.next_airing_time = mediaDetails.next_airing_time;
                    existingEntry.airing = Boolean(mediaDetails.airing);
                    existingEntry.status_source = mediaDetails.status_source || existingEntry.status_source;
                    existingEntry.score = mediaDetails.score || existingEntry.score || null;
                    existingEntry.popularity = mediaDetails.popularity || existingEntry.popularity || null;
                }
                finalizeCompletedReleaseState(existingEntry);
                existingEntry.hidden = false;
                existingEntry.manual_hidden = false;
                existingEntry.show_in_watchlist = true;
                syncMemory[seriesId] = existingEntry;

                const pill = existingEntry.manual_added
                    ? buildManualPill(seriesId, existingEntry)
                    : buildStoredPill(seriesId, existingEntry, wasHiddenEntry ? "Restored" : "Cached Entry");
                const existingIdx = syncSessionState.feed.findIndex((f) => f.series_id === seriesId);
                if (existingIdx >= 0) syncSessionState.feed[existingIdx] = pill;
                else syncSessionState.feed.unshift(pill);

                chrome.storage.local.set({ syncMemory: syncMemory }, async () => {
                    await addAuditLogEntry({
                        type: "info",
                        action: wasHiddenEntry ? "Restored entry" : "Shown cached entry",
                        target: "Local",
                        title: existingEntry.title || request.title || 'Cached entry',
                        details: "Added existing cached entry to the current list"
                    });
                    broadcastToPopup("PILL_UPDATE", { stats: syncSessionState.stats, pill });
                    sendResponse({ success: true, series_id: seriesId, existing: true, restored: wasHiddenEntry });
                });
                return;
            }

            const accountState = await fetchManualAccountState(malId, anilistId);
            const mediaDetails = await fetchManualMediaDetails(malId, anilistId);
            const accountEps = Number.isFinite(Number(accountState.eps)) ? Number(accountState.eps) : null;
            const existingEps = Number.isFinite(Number(existingEntry.eps)) ? Number(existingEntry.eps) : 0;
            const resolvedEps = accountEps !== null ? accountEps : existingEps;
            const resolvedStatus = accountState.status || existingEntry.status || 'plan_to_watch';
            const resolvedTotal = mediaDetails.total_eps || existingEntry.total_eps || totalEps;

            const entry = {
                ...existingEntry,
                mal_id: Number.isFinite(Number(mediaDetails.mal_id)) ? Number(mediaDetails.mal_id) : (Number.isFinite(malId) ? malId : null),
                anilist_id: Number.isFinite(Number(mediaDetails.anilist_id)) ? Number(mediaDetails.anilist_id) : (Number.isFinite(anilistId) ? anilistId : null),
                title: mediaDetails.title || request.title || existingEntry.title || 'Manual Entry',
                cover: mediaDetails.cover || request.cover || existingEntry.cover || 'https://via.placeholder.com/40x60/1a1a1a/ffffff?text=?',
                coverLg: mediaDetails.coverLg || request.cover || existingEntry.coverLg || 'https://via.placeholder.com/120x175/1a1a1a/ffffff?text=?',
                eps: resolvedEps,
                cr_eps: resolvedEps,
                offset: 0,
                status: resolvedStatus,
                status_locked: true,
                total_eps: resolvedTotal,
                available_eps: mediaDetails.available_eps ?? existingEntry.available_eps,
                next_airing_time: mediaDetails.next_airing_time,
                airing: Boolean(mediaDetails.airing),
                has_new_ep: false,
                new_ep_count: 0,
                is_delayed: false,
                score: mediaDetails.score || existingEntry.score || null,
                popularity: mediaDetails.popularity || existingEntry.popularity || null,
                userRating: accountState.userRating || existingEntry.userRating || null,
                manual_added: true,
                manual_only: true,
                hidden: false,
                manual_hidden: false
            };
            finalizeCompletedReleaseState(entry);

            syncMemory[seriesId] = entry;
            const pill = buildManualPill(seriesId, entry);
            const existingIdx = syncSessionState.feed.findIndex((f) => f.series_id === seriesId);
            if (existingIdx >= 0) syncSessionState.feed[existingIdx] = pill;
            else syncSessionState.feed.unshift(pill);

            chrome.storage.local.set({ syncMemory: syncMemory }, async () => {
                let accountSynced = true;
                let accountError = null;
                if (!accountState.found) {
                    try {
                        await pushSyncUpdate(entry.anilist_id, entry.mal_id, entry.eps, entry.status, null);
                    } catch (e) {
                        accountSynced = false;
                        accountError = e && e.message ? e.message : 'Account sync failed';
                        broadcastToPopup("GLOBAL_TOAST", {
                            type: 'warning',
                            message: 'Entry added locally, but account update failed.'
                        });
                    }
                }

                await addAuditLogEntry({
                    type: accountSynced ? "success" : "warning",
                    action: "Manual entry added",
                    target: accountSynced ? "MAL / AniList" : "Local",
                    title: entry.title,
                    details: `Episodes ${entry.eps}`,
                    error: accountError || ""
                });
                broadcastToPopup("PILL_UPDATE", { stats: syncSessionState.stats, pill });
                sendResponse({ success: true, series_id: seriesId, accountSynced, accountError, restored: wasHiddenEntry });
            });
        });
        return true;
    }

    if (request.action === "start_sequel_entry") {
        chrome.storage.local.get("syncMemory", async (data) => {
            const latestMemory = (data && data.syncMemory && typeof data.syncMemory === 'object') ? data.syncMemory : {};
            syncMemory = latestMemory;

            const malId = request.mal_id ? parseInt(request.mal_id, 10) : null;
            const anilistId = request.anilist_id ? parseInt(request.anilist_id, 10) : null;
            const parsedTotal = parseInt(request.total_eps, 10);
            const totalEps = Number.isFinite(parsedTotal) && parsedTotal > 0 ? parsedTotal : '?';
            const seriesId = createManualSeriesId(syncMemory, malId, anilistId);
            const existingEntry = syncMemory[seriesId] || {};
            const mediaDetails = await fetchManualMediaDetails(malId, anilistId);

            const entry = {
                ...existingEntry,
                mal_id: Number.isFinite(Number(mediaDetails.mal_id)) ? Number(mediaDetails.mal_id) : (Number.isFinite(malId) ? malId : null),
                anilist_id: Number.isFinite(Number(mediaDetails.anilist_id)) ? Number(mediaDetails.anilist_id) : (Number.isFinite(anilistId) ? anilistId : null),
                title: mediaDetails.title || request.title || existingEntry.title || 'Watch Order Entry',
                cover: mediaDetails.cover || request.cover || existingEntry.cover || 'https://via.placeholder.com/40x60/1a1a1a/ffffff?text=?',
                coverLg: mediaDetails.coverLg || request.coverLg || request.cover || existingEntry.coverLg || 'https://via.placeholder.com/120x175/1a1a1a/ffffff?text=?',
                eps: 0,
                cr_eps: 0,
                offset: 0,
                status: 'watching',
                status_locked: true,
                total_eps: mediaDetails.total_eps || existingEntry.total_eps || totalEps,
                available_eps: mediaDetails.available_eps ?? existingEntry.available_eps,
                next_airing_time: mediaDetails.next_airing_time,
                airing: Boolean(mediaDetails.airing),
                has_new_ep: false,
                new_ep_count: 0,
                is_delayed: false,
                score: mediaDetails.score || existingEntry.score || request.score || null,
                popularity: mediaDetails.popularity || existingEntry.popularity || request.popularity || null,
                userRating: existingEntry.userRating || null,
                manual_added: true,
                manual_only: true,
                hidden: false,
                manual_hidden: false,
                group_id: request.group_id || existingEntry.group_id,
                group_title: request.group_title || existingEntry.group_title,
                group_label: request.group_label || existingEntry.group_label,
                group_order: request.group_order ?? existingEntry.group_order
            };
            finalizeCompletedReleaseState(entry);

            syncMemory[seriesId] = entry;
            let pill = buildManualPill(seriesId, entry);
            if (entry.group_id) {
                pill = {
                    ...pill,
                    group_id: entry.group_id,
                    group_title: entry.group_title,
                    group_label: entry.group_label,
                    group_order: entry.group_order
                };
            }

            if (request.hint_series_id) {
                syncSessionState.feed = syncSessionState.feed.filter((item) => item.series_id !== request.hint_series_id);
            }

            const existingIdx = syncSessionState.feed.findIndex((f) => f.series_id === seriesId);
            if (existingIdx >= 0) syncSessionState.feed[existingIdx] = pill;
            else syncSessionState.feed.push(pill);

            chrome.storage.local.set({ syncMemory: syncMemory }, async () => {
                let accountSynced = true;
                let accountError = null;
                try {
                    await pushSyncUpdate(entry.anilist_id, entry.mal_id, entry.eps, entry.status, null);
                } catch (e) {
                    accountSynced = false;
                    accountError = e && e.message ? e.message : 'Account sync failed';
                    broadcastToPopup("GLOBAL_TOAST", {
                        type: 'warning',
                        message: 'Started locally, but account update failed.'
                    });
                }

                await addAuditLogEntry({
                    type: accountSynced ? "success" : "warning",
                    action: request.watch_order_type === "main_next" ? "Sequel started" : "Watch-order entry started",
                    target: accountSynced ? "MAL / AniList" : "Local",
                    title: entry.title,
                    details: `Episodes ${entry.eps}`,
                    error: accountError || ""
                });
                if (request.hint_series_id) broadcastToPopup("ENTRY_DELETED", { series_id: request.hint_series_id });
                broadcastToPopup("PILL_UPDATE", { stats: syncSessionState.stats, pill });
                sendResponse({ success: true, series_id: seriesId, accountSynced, accountError, pill });
            });
        });
        return true;
    }

    if (request.action === "delete_local_entry") {
        chrome.storage.local.get("syncMemory", async (data) => {
            const latestMemory = (data && data.syncMemory && typeof data.syncMemory === 'object') ? data.syncMemory : {};
            syncMemory = latestMemory;
            const mem = syncMemory[request.series_id] || null;
            const malId = mem && mem.mal_id ? mem.mal_id : null;
            const anilistId = mem && mem.anilist_id ? mem.anilist_id : null;

            let accountDeleted = true;
            let accountError = null;
            try {
                await deleteFromServices(malId, anilistId);
            } catch (e) {
                accountDeleted = false;
                accountError = e && e.message ? e.message : 'Account delete failed';
                broadcastToPopup("GLOBAL_TOAST", {
                    type: 'warning',
                    message: 'Removed locally, but account deletion failed.'
                });
            }

            delete syncMemory[request.series_id];

            syncSessionState.feed = syncSessionState.feed.filter((item) => item.series_id !== request.series_id);

            if (activeTrackingState.seriesId === request.series_id || activeTrackingState.seriesId === `${request.series_id}_OVA`) {
                activeTrackingState = { episodeId: null, seriesId: null, malId: null, anilistId: null, eps: 0, crEps: 0, hasUpdatedMal: false, animeData: null, currentTime: 0, duration: 0, lastAttempt: 0, retryCount: 0,lockedUntil: 0 };
            }

            chrome.storage.local.set({ syncMemory: syncMemory }, () => {
                addAuditLogEntry({
                    type: accountDeleted ? "success" : "warning",
                    action: "Deleted entry",
                    target: accountDeleted ? "MAL / AniList" : "Local",
                    title: mem?.title || request.series_id,
                    details: "Removed from local memory",
                    error: accountError || ""
                });
                broadcastToPopup("ENTRY_DELETED", { series_id: request.series_id });
                sendResponse({ success: true, accountDeleted, accountError });
            });
        });
        return true;
    }

    if (request.action === "hide_entry" || request.action === "hide_manual_entry") {
        chrome.storage.local.get("syncMemory", (data) => {
            const latestMemory = (data && data.syncMemory && typeof data.syncMemory === 'object') ? data.syncMemory : {};
            syncMemory = latestMemory;
            const mem = syncMemory[request.series_id];
            if (!mem) {
                sendResponse({ success: false });
                return;
            }

            mem.hidden = true;
            if (mem.manual_added) mem.manual_hidden = true;
            syncMemory[request.series_id] = mem;
            syncSessionState.feed = syncSessionState.feed.filter((item) => item.series_id !== request.series_id);

            chrome.storage.local.set({ syncMemory: syncMemory }, () => {
                addAuditLogEntry({
                    type: "info",
                    action: "Hidden entry",
                    target: "Local",
                    title: mem.title || request.series_id,
                    details: "Hidden from sync list"
                });
                broadcastToPopup("ENTRY_DELETED", { series_id: request.series_id });
                sendResponse({ success: true });
            });
        });
        return true;
    }

    if (request.action === "fetch_mal_details") {
        if (!request.mal_id && !request.anilist_id) return;

        async function fetchDetailsWithTimeout() {
            const detailPrefs = await chrome.storage.local.get(['new_episode_alert_source', 'stats_source_pref']);
            const cachedEntry = syncMemory[request.series_id] || null;
            const broadcastSource = detailPrefs.new_episode_alert_source === 'crunchyroll' ? 'crunchyroll' : 'japanese';
            let animeScheduleModalState = null;
            const cachedDelayUntil = getUnixTimestamp(cachedEntry?.anime_schedule_delayed_until);
            if (cachedEntry && cachedDelayUntil !== null && cachedDelayUntil <= Math.floor(Date.now() / 1000)) {
                clearAnimeScheduleDelayState(cachedEntry);
                syncMemory[request.series_id] = cachedEntry;
                await chrome.storage.local.set({ syncMemory });
            }
            const scheduleTarget = {
                ...(cachedEntry || {}),
                anilist_id: request.anilist_id || cachedEntry?.anilist_id,
                mal_id: request.mal_id || cachedEntry?.mal_id
            };
            try {
                const hasCachedSchedule = Boolean(cachedEntry && (
                    cachedEntry.broadcast
                    || cachedEntry.next_airing_time
                    || cachedEntry.anime_schedule_delay_text
                    || cachedEntry.anime_schedule_delay_kind
                    || cachedEntry.anime_schedule_delayed_until
                ));
                const hasStoredDelay = hasStoredAnimeScheduleDelay(cachedEntry);
                if (!hasCachedSchedule || hasStoredDelay) {
                    const previousAlertSource = currentNewEpisodeAlertSource;
                    currentNewEpisodeAlertSource = broadcastSource;
                    try {
                        animeScheduleModalState = await maybeFetchAnimeScheduleState(scheduleTarget, cachedEntry || scheduleTarget, { force: true });
                    } finally {
                        currentNewEpisodeAlertSource = previousAlertSource;
                    }
                    if (!animeScheduleModalState) {
                        const anime = await fetchAnimeScheduleAnime(scheduleTarget);
                        animeScheduleModalState = getAnimeScheduleAiringState(anime, cachedEntry || scheduleTarget);
                        animeScheduleModalState = await crossCheckAnimeScheduleStateWithAniList(scheduleTarget, animeScheduleModalState);
                    }
                }
                if (cachedEntry && animeScheduleModalState && broadcastSource !== 'japanese' && !animeScheduleModalState.isDelayed && hasStoredAnimeScheduleDelay(cachedEntry)) {
                    cachedEntry.is_delayed = false;
                    cachedEntry.anime_schedule_status = animeScheduleModalState.status || null;
                    cachedEntry.anime_schedule_delayed_until = null;
                    cachedEntry.anime_schedule_delay_text = null;
                    cachedEntry.anime_schedule_delay_kind = null;
                    cachedEntry.broadcast = getCrunchyrollBroadcastLabel(cachedEntry);
                    cachedEntry.broadcast_source = 'crunchyroll';
                    syncMemory[request.series_id] = cachedEntry;
                    chrome.storage.local.set({ syncMemory });
                } else if (cachedEntry && animeScheduleModalState && (broadcastSource === 'japanese' || animeScheduleModalState.isDelayed)) {
                    applyAnimeScheduleState(cachedEntry, animeScheduleModalState, [cachedEntry.eps]);
                    syncMemory[request.series_id] = cachedEntry;
                    chrome.storage.local.set({ syncMemory });
                    const modalSchedulePill = buildStoredPill(request.series_id, cachedEntry, cachedEntry.status === 'completed' ? 'Completed' : 'Up To Date');
                    broadcastToPopup("PILL_UPDATE", { stats: syncSessionState.stats || stats, pill: modalSchedulePill });
                }
            } catch (e) {}
            let cachedBroadcastLabel = broadcastSource === 'crunchyroll'
                ? getCrunchyrollBroadcastLabel(cachedEntry)
                : (animeScheduleModalState?.label || getJapaneseBroadcastLabel(cachedEntry));
            if (cachedBroadcastLabel === 'Completed' && animeScheduleModalState?.airing) {
                cachedBroadcastLabel = animeScheduleModalState.label || getJapaneseBroadcastLabel(cachedEntry) || 'Airing';
            }
            const preferredStatsSource = detailPrefs.stats_source_pref === 'mal' ? 'mal' : 'anilist';
            const cachedTotal = getFiniteEpisodeNumber(cachedEntry?.total_eps);
            const cachedAvailable = getLocalAvailableEpisode(cachedEntry);
            const cachedLatestCr = getLocalCrunchyrollEpisode(cachedEntry);
            const isReleasing = cachedEntry?.media_status === 'RELEASING' || String(cachedEntry?.status_source).toUpperCase() === 'RELEASING';
            const cachedLooksFinished = !isReleasing && !animeScheduleModalState?.airing && (cachedBroadcastLabel === 'Completed' || Boolean(
                cachedTotal !== null
                && cachedTotal > 0
                && (
                    (cachedAvailable !== null && cachedAvailable >= cachedTotal)
                    || (cachedLatestCr !== null && cachedLatestCr >= cachedTotal)
                )
            ));

            // --- NEW: Dynamically fetch the User's Rating using saved Auth Tokens ---
            let userRating = null;
            try {
                const tokens = await chrome.storage.local.get(['mal_access_token', 'anilist_access_token']);

                // 1. Try MAL first
                if (request.mal_id && tokens.mal_access_token) {
                    let userRes = await fetch(`https://api.myanimelist.net/v2/anime/${request.mal_id}?fields=my_list_status`, {
                        headers: { 'Authorization': `Bearer ${tokens.mal_access_token}` }
                    });
                    if (userRes.ok) {
                        let userData = await userRes.json();
                        if (userData.my_list_status && userData.my_list_status.score) {
                            userRating = userData.my_list_status.score;
                        }
                    }
                }

                // 2. Fallback to AniList
                if (!userRating && request.anilist_id && tokens.anilist_access_token) {
                    const alQuery = `query($id: Int) { Media(id: $id) { mediaListEntry { score(format: POINT_10) } } }`;
                    let alRes = await fetch('https://graphql.anilist.co', {
                        method: 'POST',
                        headers: { 'Authorization': `Bearer ${tokens.anilist_access_token}`, 'Content-Type': 'application/json' },
                        body: JSON.stringify({ query: alQuery, variables: { id: parseInt(request.anilist_id) } })
                    });
                    if (alRes.ok) {
                        let alData = await alRes.json();
                        if (alData.data?.Media?.mediaListEntry?.score) {
                            userRating = alData.data.Media.mediaListEntry.score;
                        }
                    }
                }
            } catch (e) { console.error("Failed to fetch user rating", e); }
            async function fetchMalFormat() {
                if (!request.mal_id) return null;
                if (Date.now() < malCooldownUntil) return null;
                try {
                    const jikanRes = await fetchWithTimeout(`https://api.jikan.moe/v4/anime/${request.mal_id}`, {}, 3500);
                    if (jikanRes.status === 429) {
                        malCooldownUntil = Date.now() + 10000;
                        return null;
                    }
                    if (!jikanRes.ok) return null;
                    const jikanData = await jikanRes.json();
                    const anime = jikanData?.data;
                    return anime?.type || null;
                } catch (e) {
                    return null;
                }
            }
            function getAniListRankingValue(rankings = [], type, allTime = true) {
                const rows = Array.isArray(rankings) ? rankings : [];
                const exact = rows.find((row) => row?.type === type && Boolean(row?.allTime) === allTime);
                if (exact?.rank) return exact.rank;
                const fallback = rows.find((row) => row?.type === type);
                return fallback?.rank || null;
            }
            function formatAniListRankingLabel(row = {}) {
                const season = row?.season ? `${row.season.charAt(0)}${row.season.slice(1).toLowerCase()}` : '';
                const year = row?.year ? String(row.year) : '';
                const typeLabel = row?.type === 'RATED' ? 'Highest Rated' : row?.type === 'POPULAR' ? 'Most Popular' : 'Ranked';
                if (row?.allTime) {
                    return `${typeLabel} All Time`;
                }
                if (season && year) {
                    return `${typeLabel} ${season} ${year}`;
                }
                if (year) {
                    return `${typeLabel} ${year}`;
                }
                if (row?.context) {
                    const cleanContext = String(row.context)
                        .replace(/\b(anime|manga)\b/gi, '')
                        .replace(/\s+/g, ' ')
                        .trim()
                        .replace(/\b\w/g, (char) => char.toUpperCase());
                    if (cleanContext) {
                        return `${typeLabel} ${cleanContext}`;
                    }
                }
                return `${typeLabel} Rank`;
            }
            function getAniListRankingHighlight(rankings = []) {
                const rows = (Array.isArray(rankings) ? rankings : []).filter((row) => Number.isFinite(Number(row?.rank)));
                if (!rows.length) return null;

                const scoreRow = (row) => {
                    let score = 0;
                    if (row?.type === 'POPULAR') score += 80;
                    if (row?.type === 'RATED') score += 70;
                    if (!row?.allTime && row?.season && row?.year) score += 40;
                    else if (row?.allTime) score += 20;
                    if (row?.context) score += 5;
                    return score - (Number(row.rank) / 100000);
                };

                const best = [...rows].sort((a, b) => scoreRow(b) - scoreRow(a))[0];
                if (!best) return null;

                return {
                    label: formatAniListRankingLabel(best),
                    value: `#${best.rank}`
                };
            }
            function getAniListRankingCards(rankings = [], limit = 4) {
                const rows = (Array.isArray(rankings) ? rankings : []).filter((row) => Number.isFinite(Number(row?.rank)));
                if (!rows.length) return [];

                const scoreRow = (row) => {
                    let score = 0;
                    if (row?.type === 'POPULAR') score += 80;
                    if (row?.type === 'RATED') score += 70;
                    if (!row?.allTime && row?.season && row?.year) score += 40;
                    else if (row?.allTime) score += 20;
                    if (row?.context) score += 5;
                    return score - (Number(row.rank) / 100000);
                };

                const seen = new Set();
                const cards = [];
                for (const row of [...rows].sort((a, b) => scoreRow(b) - scoreRow(a))) {
                    const label = formatAniListRankingLabel(row);
                    if (!label || seen.has(label)) continue;
                    seen.add(label);
                    cards.push({
                        label,
                        value: `#${row.rank}`
                    });
                    if (cards.length >= limit) break;
                }
                return cards;
            }
            async function fetchAniListDetails() {
                const query = `query ($idMal: Int, $idAnilist: Int) { Media(idMal: $idMal, id: $idAnilist, type: ANIME) { averageScore popularity favourites trending description(asHtml: false) format season seasonYear studios(isMain: true) { nodes { name } } nextAiringEpisode { airingAt } status rankings { rank type allTime season year context } stats { statusDistribution { status amount } } } }`;
                const variables = request.mal_id ? { idMal: parseInt(request.mal_id) } : { idAnilist: parseInt(request.anilist_id) };

                let anilistData = await executeAniListQuery(query, variables);
                let media = anilistData.data?.Media;
                if (!media) throw new Error("AniList returned blank media");
                if (request.mal_id && (!media.studios?.nodes?.length || !media.seasonYear)) {
                    throw new Error("AniList is missing key metadata; triggering Jikan fallback.");
                }
                let broadcastStr = 'Unknown';
                if (media.status === "FINISHED") broadcastStr = "Finished";
                else if (media.nextAiringEpisode?.airingAt) {
                    const localDate = new Date(media.nextAiringEpisode.airingAt * 1000);
                    const time = localDate.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
                    const today = new Date(); const tomorrow = new Date(); tomorrow.setDate(today.getDate() + 1);
                    let dayStr;
                    if (localDate.toDateString() === today.toDateString()) { dayStr = "Today"; }
                    else if (localDate.toDateString() === tomorrow.toDateString()) { dayStr = "Tomorrow"; }
                    else { dayStr = localDate.toLocaleDateString('en-US', { weekday: 'short' }); }
                    broadcastStr = `${dayStr} ${time}`;
                }
                else if (media.status === "RELEASING") broadcastStr = "Airing";
                else if (media.status === "NOT_YET_RELEASED") broadcastStr = "Upcoming";

                let seasonStr = 'Unknown';
                if (media.season && media.seasonYear) seasonStr = `${media.season.charAt(0) + media.season.slice(1).toLowerCase()} ${media.seasonYear}`;
                else if (media.seasonYear) seasonStr = `${media.seasonYear}`;
                const malFormat = await fetchMalFormat();
                const statusDistribution = Array.isArray(media.stats?.statusDistribution) ? media.stats.statusDistribution : [];
                const members = statusDistribution.reduce((sum, row) => sum + (Number(row?.amount) || 0), 0);
                const ratedRank = getAniListRankingValue(media.rankings, 'RATED', true);
                const popularRank = getAniListRankingValue(media.rankings, 'POPULAR', true);
                const rankingHighlight = getAniListRankingHighlight(media.rankings);
                const rankingCards = getAniListRankingCards(media.rankings);

                return {
                    score: media.averageScore || 'N/A',
                    popularity: media.popularity || 'N/A',
                    favorites: media.favourites || 'N/A',
                    trending: media.trending || 'N/A',
                    rated_rank: ratedRank || 'N/A',
                    popular_rank: popularRank || 'N/A',
                    rank: ratedRank || popularRank || 'N/A',
                    ranking_highlight_label: rankingHighlight?.label || 'N/A',
                    ranking_highlight_value: rankingHighlight?.value || 'N/A',
                    ranking_cards: rankingCards,
                    members: members || 'N/A',
                    description: media.description || "No description provided.",
                    season: seasonStr,
                    format: malFormat || (media.format ? media.format.replace('_', ' ') : 'TV'),
                    studio: media.studios?.nodes?.[0]?.name || 'Unknown Studio',
                    broadcast: media.status === "FINISHED" ? broadcastStr : (cachedBroadcastLabel || broadcastStr),
                    broadcast_source: broadcastSource,
                    isFinished: media.status === "FINISHED",
                    year: media.seasonYear || 'N/A',
                    userRating: userRating
                };
            }

            async function fetchJikanDetails() {
                if (!request.mal_id) throw new Error("Jikan requires a MAL id.");
                if (Date.now() < malCooldownUntil) throw new Error("Jikan is currently on Cooldown");

                let jikanRes = await fetchWithTimeout(`https://api.jikan.moe/v4/anime/${request.mal_id}`, {}, 3500);
                if (jikanRes.status === 429) { malCooldownUntil = Date.now() + 10000; throw new Error("Jikan Threw 429"); }
                if (!jikanRes.ok) throw new Error(`Jikan Request Failed ${jikanRes.status}`);

                let jikanData = await jikanRes.json();
                let anime = jikanData.data;

                let seasonStr = 'Unknown';
                if (anime.season && anime.year) seasonStr = `${anime.season.charAt(0).toUpperCase() + anime.season.slice(1)} ${anime.year}`;
                else if (anime.year) seasonStr = `${anime.year}`;

                let broadcastStr = 'Unknown';
                if (anime.status === "Finished Airing") broadcastStr = "Finished";
                else if (anime.status === "Currently Airing") broadcastStr = anime.broadcast?.string && anime.broadcast.string !== "Unknown" ? anime.broadcast.string : "Airing";
                else if (anime.status === "Not yet aired") broadcastStr = "Upcoming";
                else broadcastStr = anime.status;

                return {
                    score: anime.score || 'N/A',
                    popularity: anime.popularity || 'N/A',
                    rank: anime.rank || 'N/A',
                    members: anime.members || 'N/A',
                    scored_by: anime.scored_by || 'N/A',
                    favorites: anime.favorites || 'N/A',
                    description: anime.synopsis || "No description provided.",
                    season: seasonStr,
                    format: anime.type || 'TV',
                    studio: anime.studios?.length > 0 ? anime.studios[0].name : 'Unknown Studio',
                    broadcast: anime.status === "Finished Airing" ? broadcastStr : (cachedBroadcastLabel || broadcastStr),
                    broadcast_source: broadcastSource,
                    isFinished: anime.status === "Finished Airing",
                    year: anime.year || 'N/A',
                    userRating: userRating
                };
            }

            const finalizeDetailsBroadcast = (details, companion = null) => {
                if (!details) return details;
                const shouldUseAnimeScheduleBroadcast = Boolean(animeScheduleModalState && (broadcastSource === 'japanese' || animeScheduleModalState.isDelayed));
                if (shouldUseAnimeScheduleBroadcast) {
                    details = {
                        ...details,
                        broadcast: animeScheduleModalState.label || details.broadcast,
                        broadcast_source: 'anime_schedule',
                        is_delayed: Boolean(animeScheduleModalState.isDelayed),
                        delay_text: animeScheduleModalState.delayText || null,
                        delay_kind: animeScheduleModalState.delayKind || null,
                        delayed_until: animeScheduleModalState.delayedUntil || null
                    };
                } else if (cachedEntry && isStoredAnimeScheduleDelayActive(cachedEntry)) {
                    details = {
                        ...details,
                        broadcast: cachedEntry.broadcast || details.broadcast,
                        broadcast_source: cachedEntry.broadcast_source || details.broadcast_source,
                        is_delayed: Boolean(cachedEntry.is_delayed),
                        delay_text: cachedEntry.anime_schedule_delay_text || null,
                        delay_kind: cachedEntry.anime_schedule_delay_kind || null,
                        delayed_until: cachedEntry.anime_schedule_delayed_until || null
                    };
                }
                if (details.isFinished || companion?.isFinished) {
                    return details;
                }
                if (animeScheduleModalState?.isDelayed) {
                    return details;
                }
                if (animeScheduleModalState?.airing) {
                    return details;
                }
                if (cachedLooksFinished) {
                    return { ...details, broadcast: 'Completed' };
                }
                return details;
            };

            if (preferredStatsSource === 'mal') {
                try {
                    const malDetails = await fetchJikanDetails();
                    let aniDetails = null;
                    if (!malDetails.isFinished && request.anilist_id) {
                        try { aniDetails = await fetchAniListDetails(); } catch (e) {}
                    }
                    return finalizeDetailsBroadcast(malDetails, aniDetails);
                } catch (malErr) {
                    if (request.anilist_id) {
                        console.warn("[Sync Engine] MAL statistics failed, falling back to AniList:", malErr);
                        return finalizeDetailsBroadcast(await fetchAniListDetails());
                    }
                    throw malErr;
                }
            }

            try {
                const aniDetails = await fetchAniListDetails();
                let malDetails = null;
                if (!aniDetails.isFinished && request.mal_id) {
                    try { malDetails = await fetchJikanDetails(); } catch (e) {}
                }
                return finalizeDetailsBroadcast(aniDetails, malDetails);
            } catch (alErr) {
                if (request.mal_id) {
                    console.warn("[Sync Engine] AniList statistics failed, falling back to Jikan:", alErr);
                    return finalizeDetailsBroadcast(await fetchJikanDetails());
                }
                throw alErr;
            }
        }

        fetchDetailsWithTimeout().then(details => {
            if (syncMemory[request.series_id]) {
                const entry = syncMemory[request.series_id];
                const lightweightDetails = { ...details };
                delete lightweightDetails.description;
                Object.assign(entry, lightweightDetails);

                const isReleasing = entry.media_status === 'RELEASING' || String(entry.status_source).toUpperCase() === 'RELEASING';
                const detailsFinished = !isReleasing && (
                    Boolean(details?.isFinished)
                    || String(details?.broadcast || '').toLowerCase() === 'finished'
                    || String(details?.broadcast || '').toLowerCase() === 'completed'
                );
                if (detailsFinished) {
                    entry.status_source = 'FINISHED';
                    entry.media_status = 'FINISHED';
                    entry.airing = false;
                    entry.is_delayed = false;
                    entry.has_new_ep = false;
                    entry.new_ep_count = 0;
                    entry.new_ep_count_source = null;
                    clearFutureBroadcastState(entry);

                    const total = getFiniteEpisodeNumber(entry.total_eps);
                    const watched = getFiniteEpisodeNumber(entry.eps);
                    if (total !== null && watched !== null && watched >= total) {
                        entry.status = 'completed';
                    }
                }

                finalizeCompletedReleaseState(entry);
                syncMemory[request.series_id] = entry;
                chrome.storage.local.set({ syncMemory });
                if (detailsFinished) {
                    const pill = buildStoredPill(request.series_id, entry, entry.status === 'completed' ? 'Completed' : 'Up To Date');
                    broadcastToPopup("PILL_UPDATE", { stats: syncSessionState.stats || stats, pill });
                }
            }
            broadcastToPopup("MAL_DETAILS_FETCHED", { mal_id: request.mal_id, anilist_id: request.anilist_id, request_id: request.request_id, details: details });
        }).catch(err => {
            const mem = syncMemory[request.series_id] || {};
            const details = { score: mem.score || 'N/A', popularity: mem.popularity || 'N/A', description: mem.description || "Details temporarily unavailable.", season: mem.season || 'N/A', format: mem.format || 'N/A', studio: mem.studio || 'N/A', broadcast: mem.broadcast || 'Unknown', broadcast_source: mem.broadcast_source || null };
            broadcastToPopup("MAL_DETAILS_FETCHED", { mal_id: request.mal_id, anilist_id: request.anilist_id, request_id: request.request_id, details: details });
        });
    }

  if (request.action === "submit_override") {
    if (request.delete_old) {
            deleteFromServices(request.old_mal_id, request.old_anilist_id).then(() => {
                broadcastToPopup("GLOBAL_TOAST", { type: 'info', message: 'Old entry successfully deleted from accounts.' });
            }).catch(e => {
                broadcastToPopup("GLOBAL_TOAST", { type: 'error', message: 'Failed to delete old entry from accounts.' });
                console.error("[Engine] Deletion Failed:", e);
            });
        }
        stats.updated++;
        if (request.was_failed || syncMemory[request.series_id]?.isError) {
            stats.failed = Math.max(0, (stats.failed || 0) - 1);
        }
        let oldMem = syncMemory[request.series_id] || {};

        let rawCrEps = oldMem.cr_eps;
        if (rawCrEps === undefined && request.cr_eps !== undefined) rawCrEps = request.cr_eps;
        if ((activeTrackingState.seriesId === request.series_id || activeTrackingState.seriesId === `${request.series_id}_OVA`) && activeTrackingState.crEps !== undefined) {
            let isCompleted = (activeTrackingState.duration > 0 && activeTrackingState.currentTime > (activeTrackingState.duration * 0.8));
            rawCrEps = isCompleted ? activeTrackingState.crEps : Math.max(0, activeTrackingState.crEps - 1);
        }

        let newOffset = oldMem.offset;
        let needsCalc = (rawCrEps === undefined);

        if (rawCrEps !== undefined) {
            newOffset = rawCrEps - request.eps;
            needsCalc = false;
        }

        if(syncMemory[request.series_id]) delete syncMemory[request.series_id];

        pushSyncUpdate(request.anilist_id, request.mal_id, request.eps, request.status, null).then(async () => {
            await addAuditLogEntry({
                type: "success",
                action: "Match fixed",
                target: "MAL / AniList",
                title: request.title || oldMem.title || request.series_id,
                details: `Episodes ${oldMem.eps || 0} -> ${request.eps}`
            });
            let totalEps = "?", isAiring = false;
            try {
                const q = `query ($id: Int) { Media(idMal: $id, type: ANIME) { episodes status } }`;
                let data = await executeAniListQuery(q, { id: parseInt(request.mal_id) });
                if (data.data && data.data.Media) { totalEps = data.data.Media.episodes || "?"; isAiring = (data.data.Media.status === "RELEASING"); }
            } catch (e) { }
            if ((!totalEps || totalEps === "?") && request.mal_id) {
                try {
                    let jikanRes = await fetch(`https://api.jikan.moe/v4/anime/${request.mal_id}`);
                    if (jikanRes.ok) {
                        let jikanData = await jikanRes.json();
                        if (jikanData.data && jikanData.data.episodes) totalEps = jikanData.data.episodes;
                    }
                } catch (e) { }
            }
            syncMemory[request.series_id] = {
                mal_id: request.mal_id, anilist_id: request.anilist_id, title: request.title, cover: request.cover, coverLg: request.cover,
                eps: request.eps, cr_eps: rawCrEps, offset: newOffset, needs_offset_calc: needsCalc,
                status: request.status, status_locked: true, total_eps: totalEps, airing: isAiring, has_new_ep: false, new_ep_count: 0, is_delayed: false, userRating: null,
                cr_series_id: request.cr_series_id || oldMem.cr_series_id || null,
                cr_season_sequence: request.cr_season_sequence || oldMem.cr_season_sequence || null,
                cr_season_id: request.cr_season_id || oldMem.cr_season_id || null,
                cr_base_unique_key: request.cr_base_unique_key || oldMem.cr_base_unique_key || null,
                cr_combined_part: request.cr_combined_part || oldMem.cr_combined_part || null
            };
            chrome.storage.local.set({ syncMemory: syncMemory });

            if (activeTrackingState.seriesId === request.series_id || activeTrackingState.seriesId === `${request.series_id}_OVA`) {
                activeTrackingState.episodeId = null;
            }

            broadcastToPopup("PILL_UPDATE", {
                stats: stats,
                pill: { ...syncMemory[request.series_id], series_id: request.series_id, action: "Linked", is_new: false, is_airing: isAiring }
            });
        }).catch(async (err) => {
            await addAuditLogEntry({
                type: "error",
                action: "Match fix failed",
                target: "MAL / AniList",
                title: request.title || oldMem.title || request.series_id,
                details: `Episodes ${request.eps}`,
                error: err?.message || "Account update failed"
            });
            console.error("[Engine] Override Push Failed:", err);
        });
    }

    if (request.action === "update_episodes") {
        let mem = syncMemory[request.series_id];
        if (!mem && (activeTrackingState.seriesId === request.series_id || activeTrackingState.seriesId === `${request.series_id}_OVA`)) {
            mem = { ...activeTrackingState.animeData };
        }

        let newStatus = null; // Track if we need a status update

        if (mem) {
            let rawCrEps = mem.cr_eps;
            if ((activeTrackingState.seriesId === request.series_id || activeTrackingState.seriesId === `${request.series_id}_OVA`) && activeTrackingState.crEps !== undefined) {
                let isCompleted = (activeTrackingState.duration > 0 && activeTrackingState.currentTime > (activeTrackingState.duration * 0.8));
                rawCrEps = isCompleted ? activeTrackingState.crEps : Math.max(0, activeTrackingState.crEps - 1);
            }

            if (rawCrEps !== undefined) {
                mem.cr_eps = rawCrEps;
                mem.offset = rawCrEps - request.eps;
                delete mem.needs_offset_calc;
            } else {
                mem.needs_offset_calc = true;
            }

            mem.eps = request.eps;

            // NEW AUTO-COMPLETION LOGIC
            if (mem.status !== "select" && mem.total_eps && mem.total_eps !== "?" && request.eps >= mem.total_eps) {
                newStatus = "completed";
                mem.status = "completed";
            }

            syncMemory[request.series_id] = mem;
            chrome.storage.local.set({ syncMemory: syncMemory });
        }

        if (activeTrackingState.seriesId === request.series_id || activeTrackingState.seriesId === `${request.series_id}_OVA`) {
            activeTrackingState.eps = request.eps;
            if (activeTrackingState.animeData) {
                activeTrackingState.animeData.eps = request.eps;
                if (newStatus) activeTrackingState.animeData.status = newStatus;
                activeTrackingState.animeData.offset = (mem && mem.offset !== undefined) ? mem.offset : activeTrackingState.animeData.offset;
            }
        }

        const statusForEpisodePush = mem && mem.status === "select" ? "select" : newStatus;
        pushSyncUpdate(request.anilist_id, request.mal_id, request.eps, statusForEpisodePush, null)
            .then(async () => {
                await addAuditLogEntry({
                    type: "success",
                    action: "Progress edited",
                    target: statusForEpisodePush === "select" ? "Local" : "MAL / AniList",
                    title: mem?.title || request.series_id,
                    details: `Episodes ${request.eps}`
                });
                if (mem) {
                    const updatedBasePill = mem.manual_added
                        ? buildManualPill(request.series_id, { ...mem, action: "Updated" })
                        : { ...mem, series_id: request.series_id, action: "Updated", is_new: false, is_airing: mem.airing };
                    updatedBasePill.action = "Updated";
                    updatedBasePill.is_new = false;
                    updatedBasePill.is_airing = mem.airing || updatedBasePill.is_airing;

                    const sequelSourcePill = mem.manual_added
                        ? updatedBasePill
                        : attachCrunchyrollGroup(
                            updatedBasePill,
                            mem.cr_series_id,
                            mem.title,
                            mem.cr_season_sequence
                        );
                    const existingIdx = syncSessionState.feed.findIndex((item) => item.series_id === request.series_id);
                    if (existingIdx >= 0) syncSessionState.feed[existingIdx] = sequelSourcePill;
                    else syncSessionState.feed.push(sequelSourcePill);
                    broadcastToPopup("PILL_UPDATE", { stats: syncSessionState.stats, pill: sequelSourcePill });
                    queueSequelHintForPill(sequelSourcePill, { force: true });
                    sendResponse({ success: true, newStatus: newStatus, pill: sequelSourcePill });
                    return;
                }
                sendResponse({ success: true, newStatus: newStatus });
            })
            .catch(async (e) => {
                await addAuditLogEntry({
                    type: "error",
                    action: "Progress edit failed",
                    target: "MAL / AniList",
                    title: mem?.title || request.series_id,
                    details: `Episodes ${request.eps}`,
                    error: e.message
                });
                sendResponse({ success: false, error: e.message });
            });

        return true;
    }

    if (request.action === "update_rating") {
        const mem = syncMemory[request.series_id];
        const clearRating = request.clearRating || request.rating === null || request.rating === undefined || request.rating === '' || request.rating === '➕' || request.rating === 'âž•';
        const localRating = clearRating ? null : request.rating;
        const accountRating = clearRating ? 0 : request.rating;
        if (mem) { mem.userRating = localRating; chrome.storage.local.set({ syncMemory: syncMemory }); }
        if (mem && mem.status === 'select') {
            sendResponse({ success: true });
            return true;
        }
        pushSyncUpdate(request.anilist_id, request.mal_id, null, null, accountRating)
            .then(() => addAuditLogEntry({
                type: "success",
                action: clearRating ? "Rating cleared" : "Rating edited",
                target: "MAL / AniList",
                title: mem?.title || request.series_id,
                details: clearRating ? "No rating" : `Rating ${request.rating}`
            }))
            .then(() => sendResponse({ success: true }))
            .catch(async (e) => {
                await addAuditLogEntry({
                    type: "error",
                    action: clearRating ? "Rating clear failed" : "Rating edit failed",
                    target: "MAL / AniList",
                    title: mem?.title || request.series_id,
                    details: clearRating ? "No rating" : `Rating ${request.rating}`,
                    error: e.message
                });
                console.error("[Engine] Rating Push Failed:", e);
                sendResponse({ success: false, error: e.message });
            });
        return true;
    }

    if (request.action === "update_status") {
        let mem = syncMemory[request.series_id];
        if (!mem && (activeTrackingState.seriesId === request.series_id || activeTrackingState.seriesId === `${request.series_id}_OVA`)) { mem = { ...activeTrackingState.animeData }; }

        if (mem) {
            mem.status = request.status;
            mem.status_locked = true;

            if (request.eps !== undefined) {
                let rawCrEps = mem.cr_eps;
                if ((activeTrackingState.seriesId === request.series_id || activeTrackingState.seriesId === `${request.series_id}_OVA`) && activeTrackingState.crEps !== undefined) {
                    let isCompleted = (activeTrackingState.duration > 0 && activeTrackingState.currentTime > (activeTrackingState.duration * 0.8));
                    rawCrEps = isCompleted ? activeTrackingState.crEps : Math.max(0, activeTrackingState.crEps - 1);
                }

                if (rawCrEps !== undefined) { mem.cr_eps = rawCrEps; mem.offset = rawCrEps - request.eps; delete mem.needs_offset_calc; }
                else { mem.needs_offset_calc = true; }
                mem.eps = request.eps;
            }
            normalizeCompletedUserStatus(mem);
            syncMemory[request.series_id] = mem;
            chrome.storage.local.set({ syncMemory: syncMemory });
        }

        const effectiveStatus = mem?.status || request.status;
        if (activeTrackingState.seriesId === request.series_id || activeTrackingState.seriesId === `${request.series_id}_OVA`) {
            if (request.eps !== undefined) activeTrackingState.eps = request.eps;
            if (activeTrackingState.animeData) {
                if (request.eps !== undefined) activeTrackingState.animeData.eps = request.eps;
                activeTrackingState.animeData.status = effectiveStatus;
            }
        }

        pushSyncUpdate(request.anilist_id, request.mal_id, request.eps, effectiveStatus, null)
            .then(async () => {
                await addAuditLogEntry({
                    type: "success",
                    action: "Status edited",
                    target: "MAL / AniList",
                    title: mem?.title || request.series_id,
                    details: `${effectiveStatus}${request.eps !== undefined ? ` - episodes ${request.eps}` : ""}`
                });
                if (mem) {
                    const updatedBasePill = mem.manual_added
                        ? buildManualPill(request.series_id, { ...mem, action: "Updated" })
                        : {
                            ...mem,
                            series_id: request.series_id,
                            action: "Updated",
                            is_new: false,
                            is_airing: isAiringEntry(mem),
                            has_new_ep: mem.has_new_ep,
                            new_ep_count: mem.new_ep_count || 0,
                            new_ep_count_source: mem.new_ep_count_source || null,
                            is_delayed: mem.is_delayed
                        };
                    const updatedPill = mem.manual_added
                        ? updatedBasePill
                        : attachCrunchyrollGroup(
                            updatedBasePill,
                            mem.cr_series_id,
                            mem.title,
                            mem.cr_season_sequence
                        );
                    const existingIdx = syncSessionState.feed.findIndex((item) => item.series_id === request.series_id);
                    if (existingIdx >= 0) syncSessionState.feed[existingIdx] = updatedPill;
                    else syncSessionState.feed.push(updatedPill);
                    broadcastToPopup("PILL_UPDATE", { stats: syncSessionState.stats, pill: updatedPill });
                    sendResponse({ success: true, pill: updatedPill });
                    return;
                }
                sendResponse({ success: true });
            })
            .catch(async (e) => {
                await addAuditLogEntry({
                    type: "error",
                    action: "Status edit failed",
                    target: "MAL / AniList",
                    title: mem?.title || request.series_id,
                    details: request.status,
                    error: e.message
                });
                sendResponse({ success: false, error: e.message });
            });
        return true;
    }
});

// ==========================================
// 7. LIVE AUTO-TRACKING SYSTEM
// ==========================================
const LIVE_TRACKING_TIMEOUT_MS = 15000;
let liveTrackingTimeoutId = null;

function createEmptyTrackingState() {
    return { episodeId: null, seriesId: null, malId: null, anilistId: null, eps: 0, currentEpisode: 0, crEps: 0, hasUpdatedMal: false, animeData: null, currentTime: 0, duration: 0, lastAttempt: 0, retryCount: 0, lockedUntil: 0, lastSeenVideoAt: 0 };
}

let activeTrackingState = createEmptyTrackingState();

function clearLiveTrackingState() {
    const hadVisibleState = Boolean(activeTrackingState.episodeId || activeTrackingState.animeData);
    activeTrackingState = createEmptyTrackingState();
    if (liveTrackingTimeoutId) {
        clearTimeout(liveTrackingTimeoutId);
        liveTrackingTimeoutId = null;
    }
    if (hadVisibleState) broadcastToPopup("LIVE_TRACKING_STOPPED", {});
}

function expireStaleTrackingState() {
    if (!activeTrackingState.lastSeenVideoAt) return;
    if (Date.now() - activeTrackingState.lastSeenVideoAt >= LIVE_TRACKING_TIMEOUT_MS) {
        clearLiveTrackingState();
    }
}

function refreshLiveTrackingTimeout() {
    if (liveTrackingTimeoutId) clearTimeout(liveTrackingTimeoutId);
    liveTrackingTimeoutId = setTimeout(clearLiveTrackingState, LIVE_TRACKING_TIMEOUT_MS);
}

function ensureCrunchyrollContentScripts() {
    if (!chrome.scripting || !chrome.scripting.executeScript) return;
    chrome.tabs.query({ url: ["https://*.crunchyroll.com/*", "http://*.crunchyroll.com/*"] }, (tabs) => {
        if (chrome.runtime.lastError || !tabs) return;
        tabs.forEach((tab) => {
            if (!tab.id) return;
            chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["content.js"] }).catch(() => {});
        });
    });
}

async function fetchEpisodeMetadata(episodeId) {
    console.log(`[Sync Engine] [API Request] [Crunchyroll CMS Object] Fetching episode metadata for episodeId: ${episodeId}`);
    let token = await getValidCrToken();
    const url = `https://www.crunchyroll.com/content/v2/cms/objects/${episodeId}?locale=en-US`;
    const startTime = Date.now();
    try {
        let res = await fetch(url, { headers: { "authorization": `Bearer ${token}` } });
        if (res.status === 401 || res.status === 403) {
            console.warn(`[Sync Engine] [API Response] [Crunchyroll CMS Object] Auth expired (HTTP ${res.status}). Refreshing token...`);
            await chrome.storage.local.remove("cr_token");
            token = await fetchTokenFromActiveOrGhost();
            res = await fetch(url, { headers: { "authorization": `Bearer ${token}` } });
        }
        const elapsed = Date.now() - startTime;
        if (!res.ok) {
            console.error(`[Sync Engine] [API Response] [Crunchyroll CMS Object] Fetch failed (HTTP ${res.status}) in ${elapsed}ms for episodeId: ${episodeId}`);
            throw new Error(`Crunchyroll API Error: ${res.status}`);
        }
        const json = await res.json();
        console.log(`[Sync Engine] [API Response] [Crunchyroll CMS Object] Fetch succeeded (HTTP ${res.status}) in ${elapsed}ms:`, json.data?.[0]);
        return json.data[0];
    } catch (e) {
        console.error(`[Sync Engine] [API Failure] [Crunchyroll CMS Object] Fetch error for episodeId: ${episodeId} in ${Date.now() - startTime}ms:`, e);
        throw e;
    }
}

let autoSyncEnabledFlag = false;
chrome.storage.local.get('autoSyncEnabled', (data) => autoSyncEnabledFlag = data.autoSyncEnabled || false);
let autoCompletionThreshold = 80;
chrome.storage.local.get('auto_completion_threshold', (data) => {
    if (Number.isFinite(Number(data.auto_completion_threshold))) {
        autoCompletionThreshold = Number(data.auto_completion_threshold);
    }
});
chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local' || !changes.auto_completion_threshold) return;
    const next = Number(changes.auto_completion_threshold.newValue);
    autoCompletionThreshold = Number.isFinite(next) ? next : 80;
});
chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === 'local' && changes.syncMemory && changes.syncMemory.newValue) {
        scheduleReleaseAlarmsFromSyncMemory(changes.syncMemory.newValue);
    }
});
chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== "local" || applyingCloudState) return;
    if (!CLOUD_SYNCED_KEYS.some((key) => changes[key])) return;
    cloudMetaUpdateQueue = cloudMetaUpdateQueue.then(async () => {
        const data = await chrome.storage.local.get(["cloud_device_token", "cloud_entry_meta"]);
        if (!data.cloud_device_token) return;
        const meta = data.cloud_entry_meta && typeof data.cloud_entry_meta === "object" ? { ...data.cloud_entry_meta } : {};
        const now = new Date().toISOString();

        if (changes.syncMemory) {
            const oldMemory = changes.syncMemory.oldValue && typeof changes.syncMemory.oldValue === "object"
                ? changes.syncMemory.oldValue : {};
            const newMemory = changes.syncMemory.newValue && typeof changes.syncMemory.newValue === "object"
                ? changes.syncMemory.newValue : {};
            const keys = new Set([...Object.keys(oldMemory), ...Object.keys(newMemory)]);
            keys.forEach((key) => {
                if (JSON.stringify(oldMemory[key]) === JSON.stringify(newMemory[key])) return;
                const deleted = newMemory[key] === undefined;
                const entryKey = cloudMemoryEntryKey(key);
                const previous = meta[entryKey] || {};
                const fields = { ...(previous.fields || {}) };
                getChangedCloudFields(oldMemory[key], newMemory[key]).forEach((field) => {
                    fields[field] = now;
                });
                meta[entryKey] = {
                    updated_at: now,
                    deleted_at: deleted ? now : null,
                    pushed_at: null,
                    fields
                };
            });
        }

        CLOUD_SYNCED_KEYS.filter((key) => key !== "syncMemory").forEach((key) => {
            if (!changes[key]) return;
            const deleted = changes[key].newValue === undefined;
            meta[cloudSettingEntryKey(key)] = { updated_at: now, deleted_at: deleted ? now : null, pushed_at: null };
        });

        await chrome.storage.local.set({ cloud_entry_meta: meta });
        scheduleCloudSync();
    }).catch((error) => console.error("Cloud metadata update failed:", error));
});

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action === "GET_LIVE_STATE") {
        expireStaleTrackingState();
        sendResponse({ enabled: autoSyncEnabledFlag, state: activeTrackingState });
        return true;
    }
    if (request.action === "SET_AUTO_SYNC") {
        autoSyncEnabledFlag = request.enabled;
        chrome.storage.local.set({ autoSyncEnabled: request.enabled });
        if (request.enabled) ensureCrunchyrollContentScripts();
        if (!request.enabled) {
            clearLiveTrackingState();
        }
        sendResponse({ success: true }); return true;
    }

    if (request.action === "LIVE_VIDEO_MISSING") {
        expireStaleTrackingState();
        return true;
    }

    if (request.action === "LIVE_VIDEO_PROGRESS") {
        if (!autoSyncEnabledFlag) return true;
        const { episodeId, currentTime, duration, percentage } = request;
        activeTrackingState.lastSeenVideoAt = Date.now();
        activeTrackingState.currentTime = currentTime;
        activeTrackingState.duration = duration;
        refreshLiveTrackingTimeout();

        const now = Date.now();
        const isNewEpisode = activeTrackingState.episodeId !== episodeId;
        const isFailedState = !activeTrackingState.animeData && activeTrackingState.episodeId === episodeId;
        const timeSinceLastAttempt = now - activeTrackingState.lastAttempt;

        if (isNewEpisode || (isFailedState && timeSinceLastAttempt > 5000 && activeTrackingState.retryCount < 5)) {

            if (isNewEpisode) {
                activeTrackingState.episodeId = episodeId;
                activeTrackingState.currentEpisode = 0;
                activeTrackingState.retryCount = 0;
                activeTrackingState.lockedUntil = Date.now() + 5000;
            } else {
                activeTrackingState.retryCount++;
                console.log(`[Engine] Search returned empty. Forcing retry ${activeTrackingState.retryCount}/5...`);
            }

            activeTrackingState.lastAttempt = now;
            activeTrackingState.hasUpdatedMal = false;
            activeTrackingState.animeData = null;

            fetchEpisodeMetadata(episodeId).then(async (epData) => {
                const meta = epData.episode_metadata;
                const episodeTitle = epData.title || "";
                let absEps = parseInt(meta.sequence_number || meta.episode_number || meta.episode || 1);
                if (isNaN(absEps)) absEps = 1;
                let relEps = parseInt(meta.episode_number || meta.episode || absEps);
                if (isNaN(relEps)) relEps = absEps;

                activeTrackingState.crEps = absEps;

                const rawSeries = meta.series_title;
                const sNum = getCrunchyrollSeasonNumber(meta);
                const crYear = meta.episode_air_date ? parseInt(meta.episode_air_date.substring(0,4)) : 0;

                const baseId = meta.series_id || rawSeries;
                let uniqueKey = `${baseId}_S${sNum}`;

                const epStr = (meta.episode || meta.episode_number || "").toString().toLowerCase();
                const isSpecial = epStr.includes('sp') || epStr.includes('ova') || epStr.includes('oad') || epStr.includes('.') || episodeTitle.toLowerCase().includes('recap');
                const hasSpecialMeta = isSpecial || isCrunchyrollSpecialMeta(meta, epData);
                if (hasSpecialMeta && getHiddenSpecialEntryKey(uniqueKey)) {
                    const storedMain = findStoredMainEntryForCrunchyroll(syncMemory, meta.series_id, rawSeries, null);
                    if (storedMain?.entry) {
                        activeTrackingState.eps = Number.isFinite(Number(storedMain.entry.eps)) ? Number(storedMain.entry.eps) : 0;
                        activeTrackingState.seriesId = storedMain.seriesId;
                        activeTrackingState.malId = storedMain.entry.mal_id || null;
                        activeTrackingState.anilistId = storedMain.entry.anilist_id || null;
                        activeTrackingState.animeData = {
                            ...storedMain.entry,
                            series_id: storedMain.seriesId,
                            cr_series_id: storedMain.entry.cr_series_id || meta.series_id || null,
                            cr_season_id: storedMain.entry.cr_season_id || null,
                            cr_season_sequence: storedMain.entry.cr_season_sequence || null,
                            cr_series_title: storedMain.entry.cr_series_title || rawSeries || null,
                            cr_season_title: storedMain.entry.cr_season_title || null,
                            status: storedMain.entry.status || 'watching'
                        };
                        activeTrackingState.lockedUntil = Date.now() + 15000;
                    } else {
                        activeTrackingState.animeData = null;
                        activeTrackingState.seriesId = null;
                        activeTrackingState.malId = null;
                        activeTrackingState.anilistId = null;
                        activeTrackingState.lockedUntil = Date.now() + 60000;
                        broadcastToPopup("LIVE_TRACKING_STOPPED", {});
                    }
                    return;
                }

                const resolved = await resolveAnimeMatch(uniqueKey, rawSeries, meta.season_title || "", sNum, crYear, absEps, relEps, episodeTitle, hasSpecialMeta, meta.series_id, meta.season_id);

                if (resolved.hiddenSpecial) {
                    const storedMain = findStoredMainEntryForCrunchyroll(syncMemory, meta.series_id, rawSeries, null);
                    if (storedMain?.entry) {
                        activeTrackingState.eps = Number.isFinite(Number(storedMain.entry.eps)) ? Number(storedMain.entry.eps) : 0;
                        activeTrackingState.seriesId = storedMain.seriesId;
                        activeTrackingState.malId = storedMain.entry.mal_id || null;
                        activeTrackingState.anilistId = storedMain.entry.anilist_id || null;
                        activeTrackingState.animeData = {
                            ...storedMain.entry,
                            series_id: storedMain.seriesId,
                            cr_series_id: storedMain.entry.cr_series_id || meta.series_id || null,
                            cr_season_id: storedMain.entry.cr_season_id || null,
                            cr_season_sequence: storedMain.entry.cr_season_sequence || null,
                            cr_series_title: storedMain.entry.cr_series_title || rawSeries || null,
                            cr_season_title: storedMain.entry.cr_season_title || null,
                            status: storedMain.entry.status || 'watching'
                        };
                        activeTrackingState.lockedUntil = Date.now() + 15000;
                    } else {
                        activeTrackingState.animeData = null;
                        activeTrackingState.seriesId = null;
                        activeTrackingState.malId = null;
                        activeTrackingState.anilistId = null;
                        activeTrackingState.lockedUntil = Date.now() + 60000;
                        broadcastToPopup("LIVE_TRACKING_STOPPED", {});
                    }
                    return;
                }

                if (resolved.animeData) {
                    activeTrackingState.eps = resolved.activeEps;
                    const localEpisodeCandidate = getSeasonLocalEpisodeCandidate(
                        absEps,
                        relEps,
                        resolved.animeData.total_eps
                    );
                    const storedOffset = Number(resolved.animeData.offset);
                    activeTrackingState.currentEpisode = localEpisodeCandidate?.episode
                        ?? (Number.isFinite(storedOffset) ? Math.max(0, absEps - storedOffset) : absEps);
                    activeTrackingState.seriesId = resolved.seriesId;
                    activeTrackingState.malId = resolved.animeData.mal_id;
                    activeTrackingState.anilistId = resolved.animeData.anilist_id;

                    let finalStatus = activeTrackingState.hasUpdatedMal ? 'watching' : (resolved.animeData.status || 'watching');
                    if (resolved.animeData.status_locked) finalStatus = resolved.animeData.status;
                    const knownTotal = getFiniteEpisodeNumber(resolved.animeData.total_eps);
                    if (!resolved.animeData.status_locked && knownTotal === null && finalStatus === 'completed') {
                        finalStatus = 'watching';
                    }

                    activeTrackingState.animeData = {
                        ...resolved.animeData,
                        series_id: resolved.seriesId,
                        cr_series_id: resolved.animeData.cr_series_id || meta.series_id || null,
                        cr_season_id: resolved.animeData.cr_season_id || meta.season_id || null,
                        cr_season_sequence: resolved.animeData.cr_season_sequence || sNum || null,
                        cr_series_title: resolved.animeData.cr_series_title || rawSeries || null,
                        cr_season_title: resolved.animeData.cr_season_title || meta.season_title || null,
                        eps: activeTrackingState.eps,
                        episode_title: episodeTitle,
                        status: finalStatus
                    };
                }
            }).catch(e => console.error("Auto-Sync Meta Fetch Error:", e));
        }

        if (activeTrackingState.animeData) {
            broadcastToPopup("LIVE_TRACKING_TICK", { anime: activeTrackingState.animeData, currentEp: activeTrackingState.eps, currentTime: activeTrackingState.currentTime, duration: activeTrackingState.duration, percentage: percentage, hasUpdatedMal: activeTrackingState.hasUpdatedMal });
        }

        const thresholdToUse = autoCompletionThreshold === 100 ? 99 : autoCompletionThreshold;
        if (percentage >= thresholdToUse && !activeTrackingState.hasUpdatedMal && activeTrackingState.animeData && activeTrackingState.animeData.status !== 'select' && (activeTrackingState.malId || activeTrackingState.anilistId) && Date.now() > activeTrackingState.lockedUntil) {
            activeTrackingState.hasUpdatedMal = true;

            const currentEpisode = getFiniteEpisodeNumber(activeTrackingState.currentEpisode);
            const previousProgress = getFiniteEpisodeNumber(activeTrackingState.eps) ?? 0;
            const isRewatching = activeTrackingState.animeData.status === 'rewatching';
            const completedProgress = currentEpisode !== null
                ? (isRewatching ? currentEpisode : Math.max(previousProgress, currentEpisode))
                : previousProgress;
            const completedCrEpisode = getFiniteEpisodeNumber(activeTrackingState.crEps) ?? completedProgress;
            activeTrackingState.eps = completedProgress;
            activeTrackingState.animeData.eps = completedProgress;

            let newStatus = isRewatching ? 'rewatching' : 'watching';
            const knownTotal = getFiniteEpisodeNumber(activeTrackingState.animeData.total_eps);
            if (knownTotal !== null && knownTotal > 0 && completedProgress >= knownTotal) {
                newStatus = 'completed';
            }

            if (activeTrackingState.animeData) activeTrackingState.animeData.status = newStatus;

            pushSyncUpdate(activeTrackingState.anilistId, activeTrackingState.malId, completedProgress, newStatus, null).then(async () => {
                await addAuditLogEntry({
                    type: "success",
                    action: "Auto-sync",
                    target: "MAL / AniList",
                    title: activeTrackingState.animeData?.title || "Currently watching",
                    details: `Episodes ${completedProgress}`
                });
                if (activeTrackingState.seriesId) {
                    // Fetch the latest memory to prevent wiping on Service Worker wake-up
                    chrome.storage.local.get("syncMemory", (data) => {
                        let currentMem = data.syncMemory || syncMemory || {};
                        syncMemory = currentMem;
                        let mem = currentMem[activeTrackingState.seriesId] || { ...activeTrackingState.animeData };
                        mem.eps = completedProgress;
                        mem.status = newStatus;
                        mem.cr_eps = completedCrEpisode;
                        if (mem.offset === undefined) mem.offset = completedCrEpisode - completedProgress;
                        if (!mem.cr_series_id && activeTrackingState.animeData?.cr_series_id) mem.cr_series_id = activeTrackingState.animeData.cr_series_id;
                        if (!mem.cr_season_sequence && activeTrackingState.animeData?.cr_season_sequence) mem.cr_season_sequence = activeTrackingState.animeData.cr_season_sequence;
                        if (!mem.cr_season_id && activeTrackingState.animeData?.cr_season_id) mem.cr_season_id = activeTrackingState.animeData.cr_season_id;
                        if (!mem.cr_series_title && activeTrackingState.animeData?.cr_series_title) mem.cr_series_title = activeTrackingState.animeData.cr_series_title;
                        if (!mem.cr_season_title && activeTrackingState.animeData?.cr_season_title) mem.cr_season_title = activeTrackingState.animeData.cr_season_title;
                        const liveManualMigration = findManualMigrationEntry(currentMem, activeTrackingState.seriesId, activeTrackingState.animeData);
                        if (liveManualMigration) {
                            mem = mergeManualEntryIntoCrunchyrollEntry(mem, liveManualMigration.entry);
                            removeMigratedManualEntry(liveManualMigration);
                            currentMem = syncMemory;
                        }

                        currentMem[activeTrackingState.seriesId] = mem;
                        syncMemory = currentMem; // Keep global variable in sync
                        chrome.storage.local.set({ syncMemory: currentMem });

                        const liveUpdatedPill = attachCrunchyrollGroup(
                            { ...mem, series_id: activeTrackingState.seriesId, action: "Updated", is_new: false, is_airing: isAiringEntry(mem) },
                            mem.cr_series_id || activeTrackingState.animeData?.cr_series_id,
                            mem.cr_series_title || activeTrackingState.animeData?.title,
                            mem.cr_season_sequence || activeTrackingState.animeData?.cr_season_sequence
                        );
                        const existingIdx = syncSessionState.feed.findIndex((item) => item.series_id === activeTrackingState.seriesId);
                        if (existingIdx >= 0) syncSessionState.feed[existingIdx] = liveUpdatedPill;
                        else if (syncSessionState.target === "Watchlist") syncSessionState.feed.push(liveUpdatedPill);
                        broadcastToPopup("PILL_UPDATE", { stats: syncSessionState.stats, pill: liveUpdatedPill });
                        queueSequelHintForPill(liveUpdatedPill, { force: true });
                    });
                }
            }).catch(e => {
                addAuditLogEntry({
                    type: "error",
                    action: "Auto-sync failed",
                    target: "MAL / AniList",
                    title: activeTrackingState.animeData?.title || "Currently watching",
                    details: `Episodes ${completedProgress}`,
                    error: e.message || "Account update failed"
                });
                activeTrackingState.hasUpdatedMal = false;
                activeTrackingState.lockedUntil = Date.now() + 60000;
                console.error("Live Sync Push Failed", e);
            });
        }
    }
});
