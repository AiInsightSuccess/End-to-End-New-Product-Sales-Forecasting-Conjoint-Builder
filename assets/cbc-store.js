/*
 * Where experiments and responses are kept.
 *
 *   - Supabase, when assets/config.js has a project URL and key. The
 *     browser only calls the five functions defined in supabase/schema.sql.
 *   - Otherwise this browser's localStorage (demo mode).
 *
 * Every method returns a promise.
 */
(function (root) {
  "use strict";

  const config = root.CBC_CONFIG || {};
  // Accept the project URL with or without the "/rest/v1" API path on the end.
  const url = String(config.supabaseUrl || "").trim().replace(/\/+$/, "").replace(/\/rest\/v1$/i, "");
  const key = String(config.supabaseKey || config.supabaseAnonKey || "").trim();
  const remote = Boolean(url && key);

  function friendly(message) {
    const text = String(message || "");
    if (/wrong results key/i.test(text)) return "This results link is not valid for that experiment.";
    if (/experiment not found/i.test(text)) return "This experiment could not be found. It may have been deleted.";
    if (/response limit/i.test(text)) return "This experiment has reached its response limit.";
    if (/too large/i.test(text)) return "This experiment is too large to save. Use fewer profiles or shorter labels.";
    if (/invalid input syntax for type uuid/i.test(text)) return "This link is incomplete or mistyped.";
    return text || "Something went wrong talking to the database.";
  }

  async function rpc(name, body) {
    const headers = { "Content-Type": "application/json", apikey: key };
    // Older "anon" keys are JWTs and are also sent as the bearer token.
    // Newer publishable keys (sb_publishable_...) must only go in apikey.
    if (/^eyJ/.test(key)) headers.Authorization = "Bearer " + key;
    let response;
    try {
      response = await fetch(url + "/rest/v1/rpc/" + name, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      });
    } catch (error) {
      throw new Error("Could not reach the database. Check your internet connection and try again.");
    }
    const text = await response.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch (error) {
      data = null;
    }
    if (!response.ok) {
      const error = new Error(friendly(data && (data.message || data.error || data.hint)));
      error.status = response.status;
      throw error;
    }
    return data;
  }

  const supabase = {
    mode: "supabase",
    async createExperiment(title, experimentConfig) {
      const data = await rpc("cbc_create_experiment", { p_title: title, p_config: experimentConfig });
      return { id: data.id, adminToken: data.admin_token };
    },
    getExperiment(id) {
      return rpc("cbc_get_experiment", { p_id: id });
    },
    async submitResponse(id, answers) {
      await rpc("cbc_submit_response", { p_experiment_id: id, p_answers: answers });
      return true;
    },
    async getResponses(id, adminToken) {
      return (await rpc("cbc_get_responses", { p_experiment_id: id, p_admin_token: adminToken })) || [];
    },
    async deleteExperiment(id, adminToken) {
      await rpc("cbc_delete_experiment", { p_experiment_id: id, p_admin_token: adminToken });
      return true;
    },
  };

  // ------------------------------------------------------- demo mode ----

  const LOCAL_KEY = "cbc.demo.experiments";
  const memory = {};

  function readAll() {
    try {
      return JSON.parse(root.localStorage.getItem(LOCAL_KEY) || "{}") || {};
    } catch (error) {
      return memory.all || {};
    }
  }

  function writeAll(all) {
    memory.all = all;
    try {
      root.localStorage.setItem(LOCAL_KEY, JSON.stringify(all));
    } catch (error) {
      /* storage unavailable: keep it in memory for this page view */
    }
  }

  function randomId(bytes) {
    const values = new Uint8Array(bytes);
    root.crypto.getRandomValues(values);
    return Array.from(values, (v) => v.toString(16).padStart(2, "0")).join("");
  }

  function localExperiment(all, id, adminToken) {
    const experiment = all[id];
    if (!experiment) throw new Error(friendly("experiment not found"));
    if (adminToken !== undefined && experiment.adminToken !== adminToken) {
      throw new Error(friendly("wrong results key"));
    }
    return experiment;
  }

  const local = {
    mode: "local",
    async createExperiment(title, experimentConfig) {
      const all = readAll();
      const id = randomId(16);
      const adminToken = randomId(24);
      all[id] = {
        adminToken,
        title: String(title || "").slice(0, 200),
        config: experimentConfig,
        created_at: new Date().toISOString(),
        responses: [],
      };
      writeAll(all);
      return { id, adminToken };
    },
    async getExperiment(id) {
      const experiment = readAll()[id];
      if (!experiment) return null;
      return { id, title: experiment.title, config: experiment.config, created_at: experiment.created_at };
    },
    async submitResponse(id, answers) {
      const all = readAll();
      localExperiment(all, id).responses.push({ answers, created_at: new Date().toISOString() });
      writeAll(all);
      return true;
    },
    async getResponses(id, adminToken) {
      return localExperiment(readAll(), id, adminToken).responses.slice();
    },
    async deleteExperiment(id, adminToken) {
      const all = readAll();
      localExperiment(all, id, adminToken);
      delete all[id];
      writeAll(all);
      return true;
    },
  };

  root.CBCStore = remote ? supabase : local;
})(typeof self !== "undefined" ? self : this);
