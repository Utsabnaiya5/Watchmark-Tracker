import { createClient } from "npm:@supabase/supabase-js@2";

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

async function sha256(value: string) {
  const bytes = new TextEncoder().encode(value);
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);

  try {
    const authorization = request.headers.get("authorization") || "";
    const deviceToken = authorization.replace(/^Bearer\s+/i, "");
    if (!deviceToken) return json({ error: "Device token required." }, 401);

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
      { auth: { persistSession: false, autoRefreshToken: false } },
    );
    const tokenHash = await sha256(deviceToken);
    const { data: device, error: deviceError } = await supabase
      .from("cloud_devices")
      .select("id, account_id")
      .eq("token_hash", tokenHash)
      .maybeSingle();
    if (deviceError || !device) return json({ error: "Invalid device token." }, 401);

    const body = await request.json();
    const action = body.action;

    if (action === "disconnect") {
      const { error } = await supabase.from("cloud_devices").delete().eq("id", device.id);
      if (error) throw error;
      return json({ success: true });
    }

    await supabase.from("cloud_devices").update({ last_seen_at: new Date().toISOString() }).eq("id", device.id);

    if (action === "pull") {
      const syncCursor = new Date().toISOString();
      const entries: Array<{
        entry_key: string;
        data: unknown;
        updated_at: string;
        deleted_at: string | null;
        field_meta: Record<string, string>;
      }> = [];
      const pageSize = 1000;
      for (let from = 0; ; from += pageSize) {
        let query = supabase
          .from("sync_entries")
          .select("entry_key, data, updated_at, deleted_at, field_meta")
          .eq("account_id", device.account_id)
          .order("updated_at", { ascending: true })
          .lte("updated_at", syncCursor)
          .range(from, from + pageSize - 1);
        if (body.since) query = query.gt("updated_at", body.since);
        const { data, error } = await query;
        if (error) throw error;
        entries.push(...(data || []));
        if (!data || data.length < pageSize) break;
      }
      return json({ success: true, entries, syncedAt: syncCursor });
    }

    if (action === "push") {
      const entries = Array.isArray(body.entries) ? body.entries.slice(0, 500) : [];
      const normalizedEntries = entries
        .filter((incoming) => incoming?.entry_key)
        .map((incoming) => ({
          entry_key: String(incoming.entry_key),
          data: incoming.deleted_at ? null : incoming.data,
          updated_at: incoming.updated_at || new Date().toISOString(),
          deleted_at: incoming.deleted_at || null,
          field_meta: incoming.field_meta || {},
        }));
      const { error } = await supabase.rpc("upsert_sync_entries", {
        p_account_id: device.account_id,
        p_device_id: device.id,
        p_entries: normalizedEntries,
      });
      if (error) throw error;
      return json({ success: true, syncedAt: new Date().toISOString() });
    }

    return json({ error: "Unsupported sync action." }, 400);
  } catch (error) {
    console.error("cloud-sync error:", error);
    return json({
      success: false,
      error: error instanceof Error ? error.message : "Cloud synchronization failed.",
    }, 500);
  }
});
