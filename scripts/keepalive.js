// Makes one small database call so a free-plan Supabase project keeps showing
// activity. Run daily by .github/workflows/keepalive.yml.
// It reads the same public settings the app uses (assets/config.js); no secrets.
const fs = require("node:fs");
const path = require("node:path");

const sandbox = {};
new Function("window", fs.readFileSync(path.join(__dirname, "..", "assets", "config.js"), "utf8"))(sandbox);
const config = sandbox.CBC_CONFIG || {};
const url = String(config.supabaseUrl || "").trim().replace(/\/+$/, "").replace(/\/rest\/v1$/i, "");
const key = String(config.supabaseKey || "").trim();

if (!url || !key) {
  console.log("assets/config.js has no Supabase settings yet; nothing to ping.");
  process.exit(0);
}

const headers = { "Content-Type": "application/json", apikey: key };
if (/^eyJ/.test(key)) headers.Authorization = "Bearer " + key;

// Looks up an experiment id that never exists: a real (read-only) database query.
fetch(url + "/rest/v1/rpc/cbc_get_experiment", {
  method: "POST",
  headers,
  body: JSON.stringify({ p_id: "00000000-0000-0000-0000-000000000000" }),
}).then(
  async (response) => {
    const text = await response.text();
    if (!response.ok) {
      console.error("Ping failed: HTTP " + response.status + " " + text.slice(0, 300));
      process.exit(1);
    }
    console.log("Ping ok (HTTP " + response.status + ").");
  },
  (error) => {
    console.error("Ping failed: " + error.message);
    process.exit(1);
  }
);
