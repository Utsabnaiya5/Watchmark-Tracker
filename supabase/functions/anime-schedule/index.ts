const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function clampNumber(value: unknown, fallback: number, min: number, max: number) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(parsed)));
}

function normalizeAirType(value: unknown) {
  const airType = String(value || "all").toLowerCase();
  return ["raw", "sub", "dub", "all"].includes(airType) ? airType : "all";
}

function cleanRoute(value: unknown) {
  const route = String(value || "").trim().toLowerCase();
  return /^[a-z0-9-]{1,120}$/.test(route) ? route : "";
}

async function fetchAnimeSchedule(url: string, token: string) {
  const authVariants = [
    { Authorization: `Bearer ${token}` },
    { Authorization: `Token ${token}` },
    { "x-api-key": token },
  ];

  let lastStatus = 0;
  let lastText = "";
  for (const headers of authVariants) {
    const response = await fetch(url, { headers });
    lastStatus = response.status;
    lastText = await response.text();
    if (response.ok) return JSON.parse(lastText);
    if (response.status !== 401 && response.status !== 403) break;
  }

  throw new Error(`AnimeSchedule request failed (${lastStatus}): ${lastText.slice(0, 160)}`);
}

function decodeHtml(value: string) {
  return value
    .replace(/&#43;/g, "+")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, "\"")
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function parseReleaseTime(html: string, airType: string) {
  const aliases = airType === "sub" ? ["sub", "subs"] : [airType];
  const blocks = [...html.matchAll(/<div[^>]*class="[^"]*release-time-wrapper[^"]*"[^>]*>[\s\S]*?<\/div>/gi)]
    .map((match) => match[0]);
  const block = blocks.find((candidate) => aliases.some((alias) => new RegExp(`release-time-wrapper-${alias}\\b`, "i").test(candidate)))
    || blocks.find((candidate) => aliases.some((alias) => new RegExp(`release-time-type-${alias}\\b`, "i").test(candidate)))
    || blocks.find((candidate) => aliases.some((alias) => new RegExp(`id="release-time-${alias}"`, "i").test(candidate)));
  if (!block) return null;

  const episodeMatch = block.match(/release-time-episode-number[^>]*>\s*Episode\s+(\d+)/i);
  const timeMatch = block.match(/<time[^>]*class="[^"]*release-time[^"]*"[^>]*datetime="([^"]+)"[^>]*>([\s\S]*?)<\/time>/i);
  if (!timeMatch) return null;

  return {
    airType,
    episodeNumber: episodeMatch ? Number(episodeMatch[1]) : null,
    episodeDate: decodeHtml(timeMatch[1]),
    label: decodeHtml(timeMatch[2].replace(/<[^>]+>/g, "").trim()),
  };
}

function getIsoWeek(date: Date) {
  const tempDate = new Date(date.valueOf());
  tempDate.setDate(tempDate.getDate() + 4 - (tempDate.getDay() || 7));
  const yearStart = new Date(tempDate.getFullYear(), 0, 1);
  const week = Math.ceil((((tempDate.getTime() - yearStart.getTime()) / 86400000) + 1) / 7);
  return { year: tempDate.getFullYear(), week };
}

async function fetchReleaseTimes(route: string, token: string, tz: string) {
  const today = new Date();
  const { year, week } = getIsoWeek(today);
  const url = `https://animeschedule.net/api/v3/timetables/all?year=${year}&week=${week}&tz=${encodeURIComponent(tz)}`;
  let rows: any[] = [];
  try {
    rows = await fetchAnimeSchedule(url, token);
  } catch (e) {
    console.error("Timetable fetch failed:", e);
  }

  if (!Array.isArray(rows)) rows = [];
  let matched = rows.filter((r: any) => r.route === route);

  if (matched.length === 0) {
    const nextWeekDate = new Date(today.getTime() + 7 * 24 * 60 * 60 * 1000);
    const nextWeekParts = getIsoWeek(nextWeekDate);
    const nextUrl = `https://animeschedule.net/api/v3/timetables/all?year=${nextWeekParts.year}&week=${nextWeekParts.week}&tz=${encodeURIComponent(tz)}`;
    try {
      const nextRows = await fetchAnimeSchedule(nextUrl, token);
      if (Array.isArray(nextRows)) {
        matched = nextRows.filter((r: any) => r.route === route);
      }
    } catch (e) {
      console.error("Next week timetable fetch failed:", e);
    }
  }

  if (matched.length > 0) {
    return matched.map((row: any) => ({
      airType: row.airType,
      episodeNumber: row.episodeNumber,
      episodeDate: row.episodeDate,
      label: `${row.airType.toUpperCase()} Ep ${row.episodeNumber}`
    }));
  }

  try {
    const response = await fetch(`https://animeschedule.net/anime/${route}`);
    const html = await response.text();
    if (response.ok) {
      return ["raw", "sub", "dub"]
        .map((airType) => parseReleaseTime(html, airType))
        .filter(Boolean);
    }
  } catch (e) {
    console.error("Scraping fallback failed:", e);
  }

  return [];
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return json({ success: false, error: "Method not allowed." }, 405);

  try {
    const token = Deno.env.get("ANIME_SCHEDULE_TOKEN");
    if (!token) return json({ success: false, error: "AnimeSchedule token is not configured." }, 500);

    const body = await request.json();
    const action = String(body.action || "timetable");

    if (action === "release_time") {
      const route = cleanRoute(body.route);
      if (!route) return json({ success: false, error: "Invalid AnimeSchedule route." }, 400);
      const tz = String(body.tz || "Asia/Kolkata").slice(0, 80);
      const releaseTimes = await fetchReleaseTimes(route, token, tz);
      return json({ success: true, route, releaseTimes });
    }

    if (action !== "timetable") return json({ success: false, error: "Unsupported AnimeSchedule action." }, 400);

    const year = clampNumber(body.year, new Date().getUTCFullYear(), 2000, 2100);
    const week = clampNumber(body.week, 1, 1, 53);
    const airType = normalizeAirType(body.airType);
    const tz = encodeURIComponent(String(body.tz || "Asia/Kolkata").slice(0, 80));
    const url = `https://animeschedule.net/api/v3/timetables/${airType}?year=${year}&week=${week}&tz=${tz}`;
    const rows = await fetchAnimeSchedule(url, token);

    return json({ success: true, year, week, airType, tz: decodeURIComponent(tz), rows: Array.isArray(rows) ? rows : [] });
  } catch (error) {
    console.error("anime-schedule error:", error);
    return json({
      success: false,
      error: error instanceof Error ? error.message : "AnimeSchedule request failed.",
    }, 500);
  }
});
