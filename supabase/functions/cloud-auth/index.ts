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
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function createDeviceToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function verifyProvider(provider: string, accessToken: string) {
  if (provider === "mal") {
    const response = await fetch("https://api.myanimelist.net/v2/users/@me", {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!response.ok) throw new Error("Invalid MAL connection.");
    const user = await response.json();
    return { id: String(user.id), username: String(user.name || "") };
  }

  if (provider === "anilist") {
    const response = await fetch("https://graphql.anilist.co", {
      method: "POST",
      headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query: "query { Viewer { id name } }" }),
    });
    const result = await response.json();
    const user = result?.data?.Viewer;
    if (!response.ok || !user?.id) throw new Error("Invalid AniList connection.");
    return { id: String(user.id), username: String(user.name || "") };
  }

  throw new Error("Unsupported account provider.");
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return json({ error: "Method not allowed." }, 405);

  try {
    const { provider, accessToken, deviceName } = await request.json();
    if (!provider || !accessToken) return json({ error: "Provider and access token are required." }, 400);
    const providerUser = await verifyProvider(provider, accessToken);
    const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
      auth: { persistSession: false, autoRefreshToken: false },
    });

    const { data: identity, error: lookupError } = await supabase
      .from("cloud_identities").select("account_id").eq("provider", provider)
      .eq("provider_user_id", providerUser.id).maybeSingle();
    if (lookupError) throw lookupError;
    let accountId = identity?.account_id;

    if (!accountId) {
      const { data: account, error: accountError } = await supabase.from("cloud_accounts").insert({}).select("id").single();
      if (accountError) throw accountError;
      accountId = account.id;
      const { error: identityError } = await supabase.from("cloud_identities").insert({
        provider, provider_user_id: providerUser.id, provider_username: providerUser.username, account_id: accountId,
      });
      if (identityError) {
        const { data: raced } = await supabase.from("cloud_identities").select("account_id")
          .eq("provider", provider).eq("provider_user_id", providerUser.id).single();
        if (!raced?.account_id) throw identityError;
        await supabase.from("cloud_accounts").delete().eq("id", accountId);
        accountId = raced.account_id;
      }
    } else {
      await supabase.from("cloud_identities").update({
        provider_username: providerUser.username,
      }).eq("provider", provider).eq("provider_user_id", providerUser.id);
    }

    const deviceToken = createDeviceToken();
    const { data: device, error: deviceError } = await supabase.from("cloud_devices").insert({
      account_id: accountId,
      token_hash: await sha256(deviceToken),
      device_name: String(deviceName || "Unknown device").slice(0, 120),
    }).select("id").single();
    if (deviceError) throw deviceError;
    return json({ success: true, deviceToken, deviceId: device.id, provider, username: providerUser.username });
  } catch (error) {
    console.error("cloud-auth error:", error);
    return json({ success: false, error: error instanceof Error ? error.message : "Cloud authentication failed." }, 401);
  }
});
