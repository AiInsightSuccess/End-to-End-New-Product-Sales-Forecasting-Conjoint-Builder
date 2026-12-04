/*
 * Conjoint experiment builder: the step-by-step app in index.html.
 * The same file runs both AI Insights for Success builders; each page sets
 * what differs (theme, example, the extra forecast step) in window.CBC_APP.
 *
 *   1. Upload Feature_specs.csv
 *   2. Review and edit the generated Feature_template.csv
 *   3. Generate fractional_factorial_design.csv
 *   4. Create the experiment (questionnaire) link
 *   5. See the results
 *   6. Forecast purchase probability for new product scenarios (forecasting app)
 */
(function () {
  "use strict";

  const h = CBCSurvey.h;
  const store = CBCStore;
  const $ = (id) => document.getElementById(id);

  // App settings. A page can override any of them with window.CBC_APP.
  const APP = Object.assign(
    {
      storage: "cbc", // prefix for this app's saved draft and experiment list in the browser
      sample: "npd", // which built-in example (window.CBC_SAMPLES[...]) this app uses
      exampleId: "example", // survey.html?e=<exampleId> opens the example questionnaire
      theme: "", // "" (blue) or "orange"
      forecast: false, // adds step 6, Forecast
      zipName: "conjoint_results.zip",
      resultsIntro: "Which features and levels drive choice, and the combination respondents are most likely to choose.",
    },
    window.CBC_APP || {}
  );
  const SAMPLE = (window.CBC_SAMPLES || {})[APP.sample] || null;

  const BLANK_SPECS =
    "Features,Features_Type,Level Number,Minimum,Maximum\n" +
    "Price_$,Continuous,3,10,30\n" +
    "Delivery_time_days,Discrete,3,1,7\n" +
    "Colour,Categorical,3,,\n";

  const STEP_TITLES = [
    "Upload features",
    "Feature template",
    "Experiment design",
    "Experiment link",
    "Results",
  ].concat(APP.forecast ? ["Forecast"] : []);
  const STEP_COUNT = STEP_TITLES.length;

  const DRAFT_KEY = APP.storage + ".draft.v1";
  const MINE_KEY = APP.storage + ".myExperiments.v1";

  function freshState() {
    return {
      step: 1,
      specs: null,
      specsSource: "",
      template: null,
      features: null,
      design: null,
      designInfo: null,
      designSource: "",
      settings: {
        runs: null,
        optionsPerQuestion: 4,
        title: CBCSurvey.DEFAULT_TEXT.title,
        intro: "",
        question: CBCSurvey.DEFAULT_TEXT.question,
        allowNone: true,
        showRunId: true,
        randomize: true,
        priceFeature: "",
        analysis: { alpha: 0.05, topN: 10, clusterSE: true },
      },
      experiment: null, // {id, adminToken, title}
      uploadedResponses: null, // wide responses from an uploaded Survey_response.csv
      scenarios: null, // forecast scenarios: [{label, values: {feature name: text}}]
      viewOnly: false, // opened from a results link, or the built-in example
      example: false, // showing the built-in example with synthetic responses
    };
  }

  let state = freshState();
  let transient = { error: "", busy: false, responses: null, result: null, resultError: "", loadedAt: null };

  // ------------------------------------------------------------ storage ----

  function readJSON(key, fallback) {
    try {
      const value = JSON.parse(localStorage.getItem(key));
      return value === null || value === undefined ? fallback : value;
    } catch (error) {
      return fallback;
    }
  }

  function writeJSON(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (error) {
      /* storage unavailable or full: the app still works for this page view */
    }
  }

  function saveDraft() {
    if (state.viewOnly) return;
    writeJSON(DRAFT_KEY, state);
  }

  function myExperiments() {
    return readJSON(MINE_KEY, []);
  }

  function rememberExperiment(entry) {
    const list = myExperiments().filter((item) => item.id !== entry.id);
    list.unshift(entry);
    writeJSON(MINE_KEY, list.slice(0, 50));
  }

  function forgetExperiment(id) {
    writeJSON(MINE_KEY, myExperiments().filter((item) => item.id !== id));
  }

  // ------------------------------------------------------------ helpers ----

  function surveyUrl(id) {
    const url = new URL("survey.html", location.href);
    url.search = "?e=" + encodeURIComponent(id);
    url.hash = "";
    return url.toString();
  }

  function exampleSurveyUrl() {
    const url = new URL("survey.html", location.href);
    url.search = "?e=" + APP.exampleId;
    url.hash = "";
    return url.toString();
  }

  function resultsUrl(id, token) {
    const url = new URL(location.href);
    url.search = "";
    url.hash = "#results=" + encodeURIComponent(id) + "." + encodeURIComponent(token);
    return url.toString();
  }

  function download(filename, content, type) {
    const blob = content instanceof Uint8Array ? new Blob([content], { type: type || "application/zip" }) : new Blob(["﻿" + content], { type: type || "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = h("a", { href: url, download: filename });
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  function downloadButton(label, filename, getContent, extraClass) {
    return h("button", {
      class: "btn small " + (extraClass || ""),
      type: "button",
      text: label,
      onclick: () => {
        try {
          download(filename, getContent());
        } catch (error) {
          fail(error);
        }
      },
    });
  }

  function readFile(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(new Error("The file could not be read."));
      reader.readAsText(file);
    });
  }

  function filePicker(label, onText, extraClass) {
    const input = h("input", { type: "file", accept: ".csv,text/csv", class: "hidden" });
    input.addEventListener("change", () => {
      const file = input.files && input.files[0];
      input.value = "";
      if (!file) return;
      readFile(file).then((text) => onText(text, file.name)).catch(fail);
    });
    const button = h("button", { class: "btn " + (extraClass || ""), type: "button", text: label, onclick: () => input.click() });
    return h("span", null, [button, input]);
  }

  function copyText(text, button) {
    const done = () => {
      const original = button.textContent;
      button.textContent = "Copied";
      setTimeout(() => (button.textContent = original), 1500);
    };
    const fallback = () => {
      const area = h("textarea", { style: "position:fixed;opacity:0" });
      area.value = text;
      document.body.appendChild(area);
      area.select();
      try {
        document.execCommand("copy");
        done();
      } catch (error) {
        /* the link stays visible to copy by hand */
      }
      area.remove();
    };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, fallback);
    else fallback();
  }

  function linkBox(label, value, help, openable) {
    const input = h("input", { type: "text", readonly: true, value, "aria-label": label, onfocus: (event) => event.target.select() });
    const copy = h("button", { class: "btn", type: "button", text: "Copy" });
    copy.addEventListener("click", () => copyText(value, copy));
    return h("div", null, [
      h("div", { style: "font-weight:600;font-size:13px;margin-bottom:4px", text: label }),
      h("div", { class: "linkbox" }, [input, copy, openable ? h("a", { class: "btn", href: value, target: "_blank", rel: "noopener", text: "Open" }) : null]),
      help ? h("div", { class: "small muted", style: "margin-top:4px", text: help }) : null,
    ]);
  }

  function notice(kind, text) {
    return h("div", { class: "notice " + (kind || ""), role: kind === "error" ? "alert" : null, text });
  }

  function fail(error) {
    transient.error = (error && error.message) || String(error);
    render();
  }

  function fmt(value, digits) {
    if (value === null || value === undefined || Number.isNaN(value)) return "–";
    return Number(value).toFixed(digits === undefined ? 3 : digits);
  }

  function fmtP(value) {
    if (value === null || value === undefined || Number.isNaN(value)) return "–";
    return value < 0.001 ? "< 0.001" : value.toFixed(3);
  }

  function pct(value, digits) {
    return (100 * value).toFixed(digits === undefined ? 1 : digits) + "%";
  }

  function featureLabel(feature) {
    return feature.label || feature.name;
  }

  function levelText(feature, level) {
    return CBCSurvey.formatLevel(feature, level);
  }

  function clip(text, max) {
    return text.length > max ? text.slice(0, max - 1).trimEnd() + "…" : text;
  }

  function experimentConfig() {
    const s = state.settings;
    return {
      version: 1,
      brand: CBCSurvey.DEFAULT_TEXT.brand,
      title: s.title.trim() || CBCSurvey.DEFAULT_TEXT.title,
      intro: s.intro.trim(),
      question: s.question.trim() || CBCSurvey.DEFAULT_TEXT.question,
      allowNone: Boolean(s.allowNone),
      showRunId: Boolean(s.showRunId),
      randomize: Boolean(s.randomize),
      optionsPerQuestion: Number(s.optionsPerQuestion) || 4,
      theme: APP.theme,
      features: state.features,
      design: state.design,
    };
  }

  // -------------------------------------------------------- state changes ----

  function resetFrom(step) {
    // Anything after `step` depends on it, so clear it.
    if (step <= 1) state.template = null;
    if (step <= 2) {
      state.features = null;
      state.design = null;
      state.designInfo = null;
      state.designSource = "";
      state.settings.runs = null;
      state.scenarios = null;
    }
    if (step <= 3) {
      state.experiment = null;
      state.uploadedResponses = null;
      transient.responses = null;
      transient.result = null;
      transient.resultError = "";
    }
  }

  function loadSpecs(text, source, templateText) {
    const specs = CBC.parseSpecs(text);
    const template = CBC.buildTemplate(specs, templateText || "");
    state.specs = specs;
    state.specsSource = source;
    resetFrom(1);
    state.template = template;
    transient.error = "";
  }

  function canOpen(step) {
    if (step === 1) return !state.viewOnly;
    if (step === 2) return Boolean(state.template) && !state.viewOnly;
    if (step === 3) return Boolean(state.features) && !state.viewOnly;
    if (step === 4) return Boolean(state.design) && !state.viewOnly;
    return Boolean(state.design); // results and forecast
  }

  function go(step) {
    if (!canOpen(step)) return;
    state.step = step;
    transient.error = "";
    transient.invalid = null;
    saveDraft();
    render();
    window.scrollTo({ top: 0 });
    if (step === 3 && !state.design) generate();
    if (step >= 5) loadResults(false);
  }

  function defaultRuns() {
    const size = Number(state.settings.optionsPerQuestion) || 4;
    let runs = CBC.defaultRunCount(state.features);
    const rounded = Math.ceil(runs / size) * size;
    if (rounded <= CBC.fullFactorialSize(state.features)) runs = rounded;
    return runs;
  }

  function generate() {
    transient.busy = true;
    transient.error = "";
    render();
    setTimeout(() => {
      try {
        if (!state.settings.runs) state.settings.runs = defaultRuns();
        const out = CBC.generateDesign(state.features, { runs: Number(state.settings.runs) });
        state.design = out.design;
        state.designInfo = out.info;
        state.designSource = "generated";
        resetFrom(3);
      } catch (error) {
        transient.error = error.message;
      }
      transient.busy = false;
      saveDraft();
      render();
    }, 40);
  }

  // -------------------------------------------------------------- render ----

  function render() {
    renderSteps();
    const panel = $("panel");
    panel.textContent = "";
    const view = [null, stepUpload, stepTemplate, stepDesign, stepLink, stepResults, stepForecast][state.step]();
    panel.appendChild(view);
    renderMine();
  }

  function renderSteps() {
    const list = $("steps");
    list.textContent = "";
    list.style.gridTemplateColumns = "repeat(" + STEP_COUNT + ", minmax(0, 1fr))";
    STEP_TITLES.forEach((title, index) => {
      const step = index + 1;
      const done = step < state.step && canOpen(step);
      const item = h("li", { class: (step === state.step ? "active " : "") + (done ? "done" : "") }, [
        h("button", { type: "button", disabled: !canOpen(step), "aria-current": step === state.step ? "step" : null, onclick: () => go(step) }, [
          h("span", { class: "n", text: done ? "✓" : String(step) }),
          h("span", { class: "t", text: title }),
        ]),
      ]);
      list.appendChild(item);
    });
  }

  function panelCard(step, title, subtitle, body) {
    return h("div", { class: "card" }, [
      h("div", { class: "card-head" }, [
        h("div", { class: "kicker", text: "Step " + step + " of " + STEP_COUNT }),
        h("h2", { text: title }),
        subtitle ? h("p", { text: subtitle }) : null,
      ]),
      h("div", { class: "card-pad stack" }, [transient.error ? notice("error", transient.error) : null].concat(body)),
    ]);
  }

  function navRow(back, next) {
    return h("div", { class: "row spread", style: "margin-top:18px" }, [back || h("span"), next || h("span")]);
  }

  // Step 1 ------------------------------------------------------------------

  function stepUpload() {
    const drop = h("div", { class: "drop" }, [
      h("strong", { text: "Drop your Feature_specs.csv here" }),
      h("div", { class: "muted", text: "One row per product feature: its name, type, and how many levels to test." }),
      h("div", { class: "row", style: "justify-content:center;margin-top:14px" }, [
        filePicker("Choose a CSV file", (text, name) => {
          try {
            loadSpecs(text, name);
            saveDraft();
            render();
          } catch (error) {
            fail(error);
          }
        }, "primary"),
        SAMPLE ? h("button", {
          class: "btn",
          type: "button",
          text: SAMPLE.buttonLabel,
          onclick: () => {
            loadSpecs(SAMPLE.specsCsv, SAMPLE.sourceName, SAMPLE.templateCsv);
            // Use the sample's respondent-friendly wording ("Price", "$", ...).
            state.template.forEach((feature) => {
              const worded = SAMPLE.config.features.find((item) => item.name === feature.name);
              if (worded) {
                feature.label = worded.label;
                feature.prefix = worded.prefix;
                feature.suffix = worded.suffix;
              }
            });
            state.settings.intro = SAMPLE.config.intro;
            saveDraft();
            render();
          },
        }) : null,
      ]),
    ]);
    drop.addEventListener("dragover", (event) => {
      event.preventDefault();
      drop.classList.add("over");
    });
    drop.addEventListener("dragleave", () => drop.classList.remove("over"));
    drop.addEventListener("drop", (event) => {
      event.preventDefault();
      drop.classList.remove("over");
      const file = event.dataTransfer.files && event.dataTransfer.files[0];
      if (!file) return;
      readFile(file)
        .then((text) => {
          loadSpecs(text, file.name);
          saveDraft();
          render();
        })
        .catch(fail);
    });

    const format = h("details", null, [
      h("summary", { style: "cursor:pointer;font-weight:600", text: "What should the file look like?" }),
      h("div", { class: "stack", style: "margin-top:10px" }, [
        h("div", { class: "table-scroll" }, h("table", { class: "grid compact" }, [
          h("thead", null, h("tr", null, ["Column", "What to put in it"].map((t) => h("th", { text: t })))),
          h("tbody", null, [
            ["Features", "The feature name, for example Price_$ or Delivery_time_days."],
            ["Features_Type", "Continuous (any number), Discrete (whole numbers) or Categorical (named options)."],
            ["Level Number", "How many different values of this feature to test (2 or more)."],
            ["Minimum, Maximum", "For number features: the lowest and highest value. Leave blank for Categorical."],
          ].map((r) => h("tr", null, [h("td", { class: "nowrap", style: "font-weight:600", text: r[0] }), h("td", { text: r[1] })]))),
        ])),
        h("div", { class: "row" }, [
          downloadButton("Download a starter Feature_specs.csv", "Feature_specs.csv", () => BLANK_SPECS),
          SAMPLE ? downloadButton("Download the sample Feature_specs.csv", "Feature_specs.csv", () => SAMPLE.specsCsv) : null,
        ]),
      ]),
    ]);

    const body = [];
    if (SAMPLE) {
      body.push(h("div", { class: "example-strip" }, [
        h("span", null, [h("strong", { text: "New here? " }), SAMPLE.teaser]),
        h("span", { class: "row" }, [
          h("a", { class: "btn small", href: exampleSurveyUrl(), target: "_blank", rel: "noopener", text: "Try the example questionnaire" }),
          h("button", { class: "btn small primary", type: "button", text: "See the example results", onclick: () => { location.hash = "example"; } }),
        ]),
      ]));
    }
    body.push(drop, format);
    if (state.specs) {
      body.push(
        h("div", null, [
          h("h3", { style: "margin-bottom:8px", text: "Loaded: " + state.specsSource }),
          h("div", { class: "table-scroll" }, h("table", { class: "grid" }, [
            h("thead", null, h("tr", null, ["Feature", "Type", "Levels", "Minimum", "Maximum"].map((t, i) => h("th", { class: i > 1 ? "num" : null, text: t })))),
            h("tbody", null, state.specs.map((spec) => h("tr", null, [
              h("td", { text: spec.name }),
              h("td", { text: spec.kind.charAt(0).toUpperCase() + spec.kind.slice(1) }),
              h("td", { class: "num", text: String(spec.levelCount) }),
              h("td", { class: "num", text: spec.minimum === null ? "" : String(spec.minimum) }),
              h("td", { class: "num", text: spec.maximum === null ? "" : String(spec.maximum) }),
            ]))),
          ])),
        ])
      );
      body.push(navRow(null, h("button", { class: "btn primary", type: "button", text: "Continue to the feature template", onclick: () => go(2) })));
    }
    return panelCard(1, "Upload your feature list", "Start with a small CSV describing the features of the product or service you want to test.", body);
  }

  // Step 2 ------------------------------------------------------------------

  function stepTemplate() {
    const template = state.template;
    const depth = Math.max.apply(null, template.map((f) => f.levelCount));

    const table = h("table", { class: "grid template-grid" }, [
      h("thead", null, h("tr", null, [h("th", { text: "Level" })].concat(template.map((feature) =>
        h("th", null, [h("div", { text: feature.name }), h("span", { class: "badge neutral", text: feature.kind })])
      )))),
      h("tbody", null, Array.from({ length: depth }, (_, row) =>
        h("tr", null, [h("td", { class: "muted num", text: String(row + 1) })].concat(template.map((feature, f) => {
          if (row >= feature.levelCount) return h("td", { class: "muted", text: "" });
          const numeric = CBC.isNumericKind(feature.kind);
          const input = h("input", {
            type: "text",
            class: transient.invalid && transient.invalid.includes(f + ":" + row) ? "invalid" : null,
            inputmode: numeric ? "decimal" : null,
            value: feature.levels[row],
            placeholder: numeric ? "Number" : "Option " + (row + 1) + " name",
            "aria-label": feature.name + " level " + (row + 1),
          });
          input.addEventListener("input", () => {
            feature.levels[row] = input.value;
            input.classList.remove("invalid");
            resetFrom(2);
            saveDraft();
            refreshPreview();
          });
          return h("td", null, input);
        })))
      )),
    ]);

    // How each feature is shown to respondents.
    const previewCells = [];
    function refreshPreview() {
      template.forEach((feature, f) => {
        const filled = feature.levels.map((level) => String(level).trim()).filter((level) => level !== "");
        const shown = filled.length
          ? CBCSurvey.formatLevel({ kind: feature.kind, levels: filled, prefix: feature.prefix, suffix: feature.suffix }, filled[0])
          : "…";
        previewCells[f].textContent = (feature.label || feature.name) + ": " + shown;
      });
    }
    const displayTable = h("table", { class: "grid compact" }, [
      h("thead", null, h("tr", null, ["Feature", "Name shown to respondents", "Text before value", "Text after value", "Respondents see"].map((t) => h("th", { text: t })))),
      h("tbody", null, template.map((feature, f) => {
        const make = (key, placeholder, width) => {
          const input = h("input", { type: "text", value: feature[key], placeholder, style: "min-width:" + width + "px", "aria-label": feature.name + " " + placeholder });
          input.addEventListener("input", () => {
            feature[key] = input.value;
            if (state.features && state.features[f]) {
              state.features[f][key] = key === "label" ? input.value.trim() || feature.name : input.value;
            }
            state.experiment = null;
            saveDraft();
            refreshPreview();
          });
          return input;
        };
        const preview = h("td", { class: "muted" });
        previewCells[f] = preview;
        return h("tr", null, [
          h("td", { class: "small", text: feature.name }),
          h("td", null, make("label", "Name", 200)),
          h("td", null, make("prefix", "e.g. $", 70)),
          h("td", null, make("suffix", "e.g. days", 90)),
          preview,
        ]);
      })),
    ]);
    refreshPreview();

    function proceed() {
      const { features, errors } = CBC.finalizeFeatures(template);
      transient.invalid = null;
      if (errors.length) {
        // Remembered so the cells stay highlighted when the step is redrawn.
        transient.invalid = errors.map((error) => template.findIndex((feature) => feature.name === error.feature) + ":" + error.index);
        const first = errors[0];
        fail(new Error(
          "Please fix the highlighted cells. " + first.feature + ", level " + (first.index + 1) + " " + first.message +
            (errors.length > 1 ? " (and " + (errors.length - 1) + " more)." : ".")
        ));
        return;
      }
      const changed = JSON.stringify(features.map((f) => [f.name, f.levels])) !==
        JSON.stringify((state.features || []).map((f) => [f.name, f.levels]));
      if (changed) {
        resetFrom(2);
      }
      state.features = features;
      go(3);
    }

    return panelCard(2, "Review your feature template", "This is your Feature_template.csv. Check the levels, fill in the option names, and adjust anything you like.", [
      h("p", { class: "muted", text: "Number features are filled in with evenly spaced values between your minimum and maximum. Category features need a name for each option." }),
      h("div", { class: "table-scroll" }, table),
      h("div", { class: "row" }, [
        downloadButton("Download Feature_template.csv", "Feature_template.csv", () => CBC.templateToCSV(template)),
        filePicker("Fill from an existing Feature_template.csv", (text) => {
          try {
            const filled = CBC.buildTemplate(state.specs, text);
            filled.forEach((feature, f) => {
              feature.label = template[f].label;
              feature.prefix = template[f].prefix;
              feature.suffix = template[f].suffix;
            });
            state.template = filled;
            resetFrom(2);
            transient.error = "";
            saveDraft();
            render();
          } catch (error) {
            fail(error);
          }
        }, "small"),
      ]),
      h("h3", { style: "margin-top:20px", text: "How each feature appears in the questionnaire" }),
      h("div", { class: "table-scroll" }, displayTable),
      navRow(
        h("button", { class: "btn", type: "button", text: "Back", onclick: () => go(1) }),
        h("button", { class: "btn primary", type: "button", text: "Generate the experiment design", onclick: proceed })
      ),
    ]);
  }

  // Step 3 ------------------------------------------------------------------

  function stepDesign() {
    const features = state.features;
    const nFull = CBC.fullFactorialSize(features);
    const terms = CBC.modelTermCount(features);
    const size = Number(state.settings.optionsPerQuestion) || 4;

    if (transient.busy) {
      return panelCard(3, "Generating your experiment design", null, [h("div", null, [h("span", { class: "spinner" }), "Choosing the most informative set of product profiles…"])]);
    }

    const runsInput = h("input", { type: "number", min: String(terms), max: String(nFull), step: "1", value: String(state.settings.runs || defaultRuns()) });
    const sizeSelect = h("select", null, [2, 3, 4, 5].map((n) => h("option", { value: String(n), selected: n === size, text: n + " choices per question" })));
    sizeSelect.addEventListener("change", () => {
      state.settings.optionsPerQuestion = Number(sizeSelect.value);
      state.experiment = null;
      saveDraft();
      render();
    });

    const settings = h("div", { class: "form-grid" }, [
      h("label", { class: "field" }, [
        h("span", { text: "Number of product profiles" }),
        runsInput,
        h("small", { text: "Between " + terms + " and " + nFull + ". More profiles give more precise results but a longer questionnaire." }),
      ]),
      h("label", { class: "field" }, [
        h("span", { text: "Profiles shown side by side" }),
        sizeSelect,
        h("small", { text: "Each question asks respondents to pick one of these." }),
      ]),
      h("div", { style: "align-self:center" }, [
        h("button", {
          class: "btn",
          type: "button",
          text: "Regenerate design",
          onclick: () => {
            const runs = Number(runsInput.value);
            if (!Number.isInteger(runs) || runs < terms || runs > nFull) {
              fail(new Error("Number of product profiles must be a whole number between " + terms + " and " + nFull + "."));
              return;
            }
            state.settings.runs = runs;
            generate();
          },
        }),
      ]),
    ]);

    const body = [settings];

    if (state.design) {
      const design = state.design;
      const questions = Math.ceil(design.length / size);
      const leftover = design.length % size;
      body.push(h("div", { class: "tiles" }, [
        tile("Possible profiles", nFull.toLocaleString("en-US"), "every combination of levels"),
        tile("Profiles in your design", String(design.length), state.designSource === "uploaded" ? "from your uploaded file" : "chosen to be most informative"),
        tile("Questions per respondent", String(questions), size + " choices each"),
        tile("Feature levels measured", String(terms - 1), "plus one reference level per feature"),
      ]));
      if (leftover) {
        body.push(notice("warn", "The last question will show only " + leftover + " choice" + (leftover > 1 ? "s" : "") + ". Use a number of profiles that divides by " + size + " to avoid this."));
      }
      if (state.designInfo && state.designInfo.sampledCandidates) {
        body.push(notice("", "There are too many possible profiles to compare every one, so the design was chosen from a random sample of " + state.designInfo.sampledCandidates.toLocaleString("en-US") + " of them."));
      }
      body.push(h("div", { class: "table-scroll", style: "max-height:420px;overflow:auto" }, h("table", { class: "grid compact wrap-head" }, [
        h("thead", null, h("tr", null, [h("th", { class: "num", text: "run_id" })].concat(features.map((f) => h("th", { text: f.name }))))),
        h("tbody", null, design.map((run) => h("tr", null, [h("td", { class: "num", text: String(run.run_id) })].concat(run.levels.map((level) => h("td", { text: level })))))),
      ])));

      const balance = CBC.designBalance(features, design);
      body.push(h("details", null, [
        h("summary", { style: "cursor:pointer;font-weight:600", text: "How often each level appears" }),
        h("div", { class: "table-scroll", style: "margin-top:10px" }, h("table", { class: "grid compact" }, [
          h("thead", null, h("tr", null, ["Feature", "Level", "Times shown"].map((t, i) => h("th", { class: i === 2 ? "num" : null, text: t })))),
          h("tbody", null, [].concat.apply([], balance.map((entry, f) => entry.counts.map((count, l) => h("tr", null, [
            h("td", { text: l === 0 ? entry.name : "" }),
            h("td", { text: levelText(features[f], features[f].levels[l]) }),
            h("td", { class: "num", text: String(count) }),
          ]))))),
        ])),
      ]));

      body.push(h("div", { class: "row" }, [
        downloadButton("Download fractional_factorial_design.csv", "fractional_factorial_design.csv", () => CBC.designToCSV(features, design)),
        downloadButton("Download levels_used.csv", "levels_used.csv", () => CBC.levelsUsedToCSV(features)),
        filePicker("Use an existing design file instead", (text) => {
          try {
            const uploaded = CBC.parseDesign(text, features);
            uploaded.sort((a, b) => a.run_id - b.run_id);
            state.design = uploaded;
            state.designInfo = null;
            state.designSource = "uploaded";
            state.settings.runs = uploaded.length;
            resetFrom(3);
            transient.error = "";
            saveDraft();
            render();
          } catch (error) {
            fail(error);
          }
        }, "small"),
      ]));
    }

    body.push(navRow(
      h("button", { class: "btn", type: "button", text: "Back", onclick: () => go(2) }),
      state.design ? h("button", { class: "btn primary", type: "button", text: "Continue to the experiment link", onclick: () => go(4) }) : null
    ));
    return panelCard(3, "Your experiment design", "This is your fractional_factorial_design.csv: a small, carefully chosen set of product profiles that still lets you measure every feature level.", body);
  }

  function tile(label, value, sub) {
    return h("div", { class: "tile" }, [h("div", { class: "k", text: label }), h("div", { class: "v", text: value }), sub ? h("div", { class: "s", text: sub }) : null]);
  }

  // Step 4 ------------------------------------------------------------------

  function stepLink() {
    const s = state.settings;
    const bind = (key, element, isCheck) => {
      element.addEventListener(isCheck ? "change" : "input", () => {
        s[key] = isCheck ? element.checked : element.value;
        saveDraft();
      });
      return element;
    };
    const form = h("div", { class: "stack" }, [
      h("div", { class: "form-grid" }, [
        h("label", { class: "field" }, [h("span", { text: "Questionnaire title" }), bind("title", h("input", { type: "text", value: s.title, maxlength: "120" }))]),
        h("label", { class: "field" }, [h("span", { text: "Question wording" }), bind("question", h("input", { type: "text", value: s.question, maxlength: "160" }))]),
      ]),
      h("label", { class: "field" }, [
        h("span", { text: "Introduction shown at the top" }),
        bind("intro", h("textarea", { maxlength: "600", placeholder: s.allowNone ? CBCSurvey.DEFAULT_TEXT.intro : CBCSurvey.DEFAULT_TEXT.introNoNone }, s.intro)),
        h("small", { text: "Leave blank to use the standard wording shown in grey." }),
      ]),
      h("label", { class: "check" }, [bind("allowNone", h("input", { type: "checkbox", checked: s.allowNone }), true), h("span", { text: "Offer a “None of these” answer on every question" })]),
      h("label", { class: "check" }, [bind("showRunId", h("input", { type: "checkbox", checked: s.showRunId }), true), h("span", { text: "Show the Run ID under each choice" })]),
      h("label", { class: "check" }, [bind("randomize", h("input", { type: "checkbox", checked: s.randomize }), true), h("span", { text: "Give each respondent the questions, and the choices within each question, in a different random order (recommended: it stops the order influencing the results)" })]),
    ]);

    const createButton = h("button", { class: "btn primary", type: "button", text: state.experiment ? "Create a new experiment link" : "Create experiment link" });
    createButton.addEventListener("click", () => {
      createButton.disabled = true;
      createButton.textContent = "Creating…";
      const config = experimentConfig();
      store.createExperiment(config.title, config).then((created) => {
        state.experiment = { id: created.id, adminToken: created.adminToken, title: config.title };
        state.uploadedResponses = null;
        transient.responses = null;
        transient.result = null;
        transient.error = "";
        rememberExperiment({ id: created.id, adminToken: created.adminToken, title: config.title, created: new Date().toISOString(), mode: store.mode });
        saveDraft();
        render();
      }, fail);
    });

    const body = [
      form,
      h("div", { class: "row" }, [
        h("button", { class: "btn", type: "button", text: "Preview questionnaire", onclick: () => openPreview(experimentConfig()) }),
        createButton,
      ]),
    ];

    if (state.experiment) {
      body.push(h("div", { class: "card card-pad stack", style: "background:var(--blue-softer)" }, [
        h("h3", { text: "Your experiment is ready" }),
        store.mode === "local"
          ? notice("warn", "Demo mode: this link only opens in this browser on this computer, so you can try the whole flow yourself. Connect a database (see the setup guide) before sending it to respondents.")
          : null,
        linkBox("Link for respondents", surveyUrl(state.experiment.id), "Send this to the people you want to survey. Each person answers once.", true),
        linkBox("Your private results link", resultsUrl(state.experiment.id, state.experiment.adminToken), "Keep this to yourself and save it somewhere safe. Anyone with it can see the responses, and it cannot be recovered if lost."),
        h("p", { class: "small muted", text: "Changing the settings above does not change a link you have already created. Create a new link to use new settings." }),
      ]));
    }

    body.push(navRow(
      h("button", { class: "btn", type: "button", text: "Back", onclick: () => go(3) }),
      h("button", { class: "btn" + (state.experiment ? " primary" : ""), type: "button", text: state.experiment ? "Go to results" : "Skip: analyze a response file instead", onclick: () => go(5) })
    ));
    return panelCard(4, "Create your experiment link", "Turn the design into an online questionnaire. Respondents see a few profiles at a time and pick the one they prefer.", body);
  }

  function openPreview(config) {
    const holder = h("div");
    const modal = h("div", { class: "modal", role: "dialog", "aria-modal": "true", "aria-label": "Questionnaire preview" }, [
      h("div", { class: "modal-inner" }, [
        h("div", { class: "modal-bar" }, [
          h("span", { class: "badge", text: "Preview: answers are not saved" }),
          h("button", { class: "btn small", type: "button", text: "Close preview", onclick: () => close() }),
        ]),
        holder,
      ]),
    ]);
    const onKey = (event) => {
      if (event.key === "Escape") close();
    };
    function close() {
      document.removeEventListener("keydown", onKey);
      modal.remove();
    }
    modal.addEventListener("click", (event) => {
      if (event.target === modal) close();
    });
    document.addEventListener("keydown", onKey);
    document.body.appendChild(modal);
    CBCSurvey.mount(holder, config, { preview: true, onComplete: () => null });
  }

  // Step 5 ------------------------------------------------------------------

  function currentWide() {
    if (state.uploadedResponses) return state.uploadedResponses;
    if (transient.responses) return CBC.answersToWide(state.design, transient.responses.map((r) => r.answers));
    return null;
  }

  function analysisOptions() {
    const saved = state.settings.analysis || {};
    return {
      alpha: [0.01, 0.05, 0.1].includes(Number(saved.alpha)) ? Number(saved.alpha) : 0.05,
      topN: [5, 10, 20].includes(Number(saved.topN)) ? Number(saved.topN) : 10,
      clusterSE: saved.clusterSE !== false,
    };
  }

  function runAnalysis() {
    transient.result = null;
    transient.resultError = "";
    transient.resultWaiting = false;
    const wide = currentWide();
    if (!wide || !wide.rows.length) return;
    try {
      transient.result = CBC.analyze(state.features, state.design, wide, analysisOptions());
    } catch (error) {
      transient.resultError = error.message;
      transient.resultWaiting = error.code === "TOO_FEW_RESPONDENTS";
    }
  }

  function loadResults(force) {
    if (!state.experiment || state.uploadedResponses) {
      runAnalysis();
      render();
      return;
    }
    if (transient.responses && !force) return;
    transient.busy = true;
    render();
    store.getResponses(state.experiment.id, state.experiment.adminToken).then(
      (responses) => {
        transient.responses = responses;
        transient.loadedAt = new Date();
        transient.busy = false;
        transient.error = "";
        runAnalysis();
        render();
      },
      (error) => {
        transient.busy = false;
        transient.error = error.message;
        render();
      }
    );
  }

  function stepResults() {
    const features = state.features;
    const wide = currentWide();
    const count = wide ? wide.rows.length : 0;
    const fromUpload = Boolean(state.uploadedResponses);

    const toolbar = h("div", { class: "row spread" }, [
      h("div", null, [
        h("h3", { text: state.example ? SAMPLE.name : state.experiment ? state.experiment.title : "Analyze a response file" }),
        h("div", { class: "small muted", text: state.example
          ? SAMPLE.note
          : fromUpload
          ? count + " participants from your uploaded Survey_response.csv"
          : state.experiment
            ? count + (count === 1 ? " response" : " responses") + " so far" + (transient.loadedAt ? " (checked " + transient.loadedAt.toLocaleTimeString() + ")" : "")
            : "Upload a Survey_response.csv that was collected with this design." }),
      ]),
      h("div", { class: "row" }, [
        state.experiment && !fromUpload ? h("button", { class: "btn", type: "button", text: "Check for new responses", onclick: () => loadResults(true) }) : null,
        count && (!fromUpload || state.example) ? h("button", { class: "btn" + (state.example ? "" : " primary"), type: "button", text: "Download responses (CSV)", onclick: () => download("Survey_response.csv", CBC.wideToCSV(wide)) }) : null,
        fromUpload && state.experiment ? h("button", { class: "btn", type: "button", text: "Back to collected responses", onclick: () => { state.uploadedResponses = null; saveDraft(); loadResults(true); } }) : null,
        state.example ? null : filePicker("Upload Survey_response.csv", (text) => {
          try {
            const uploaded = CBC.parseResponses(text);
            const known = new Set(state.design.map((run) => run.run_id));
            const unknown = uploaded.runIds.filter((id) => !known.has(id));
            if (unknown.length) throw new Error("The file has columns for run_id " + unknown.slice(0, 5).join(", ") + ", which are not in this design.");
            state.uploadedResponses = uploaded;
            transient.error = "";
            saveDraft();
            runAnalysis();
            render();
          } catch (error) {
            fail(error);
          }
        }),
      ]),
    ]);

    const body = [toolbar];
    if (state.example) {
      body.push(h("div", { class: "example-strip" }, [
        h("span", null, [h("span", { class: "badge", text: "Example" }), " This is what you get at the end of a study. The responses are simulated, so the findings are for illustration only."]),
        h("span", { class: "row" }, [
          h("a", { class: "btn small", href: exampleSurveyUrl(), target: "_blank", rel: "noopener", text: "Try the example questionnaire" }),
          h("button", { class: "btn small primary", type: "button", text: "Start your own experiment", onclick: startOver }),
        ]),
      ]));
    }
    if (transient.busy) body.push(h("div", null, [h("span", { class: "spinner" }), "Loading responses…"]));
    else if (!count) {
      body.push(notice("", state.experiment
        ? "No responses yet. Share the respondent link, then come back here (or use your private results link) to see the results."
        : "No responses loaded yet."));
      if (state.experiment && !state.viewOnly) body.push(linkBox("Link for respondents", surveyUrl(state.experiment.id), null, true));
    } else if (transient.resultError) {
      body.push(notice(transient.resultWaiting ? "" : "warn", transient.resultError));
      if (transient.resultWaiting && state.experiment && !fromUpload) {
        if (!state.viewOnly) body.push(linkBox("Link for respondents", surveyUrl(state.experiment.id), null, true));
      }
    } else if (transient.result) {
      renderResults(body, transient.result, wide);
    }

    body.push(navRow(
      state.viewOnly ? null : h("button", { class: "btn", type: "button", text: "Back", onclick: () => go(4) }),
      APP.forecast && transient.result ? h("button", { class: "btn primary", type: "button", text: "Continue to forecast scenarios", onclick: () => go(6) }) : null
    ));
    return panelCard(5, "Results", APP.resultsIntro, body);
  }

  function renderResults(body, result, wide) {
    const features = result.features;
    const m = result.metrics;
    result.warnings.forEach((warning) => body.push(notice("warn", warning)));
    if (m.n_participants < 30) {
      body.push(notice("", "With " + m.n_participants + " respondent" + (m.n_participants === 1 ? "" : "s") + " these results are an early read. Aim for at least 30, and ideally 100 or more, before making decisions."));
    }

    const modelSignificant = m.likelihood_ratio_p_value < result.alpha;
    body.push(h("div", { class: "tiles" }, [
      tile("Respondents", String(m.n_participants), m.n_observations.toLocaleString("en-US") + " profile ratings"),
      tile("Profiles chosen", pct(m.positive_rate), m.positive_outcomes.toLocaleString("en-US") + " of " + m.n_observations.toLocaleString("en-US") + " shown"),
      tile("Model fit (pseudo R²)", fmt(m.mcfadden_pseudo_r2, 4), "McFadden"),
      tile("Model p-value", fmtP(m.likelihood_ratio_p_value), modelSignificant ? "features explain choice" : "no clear effect yet"),
    ]));

    // Best combination.
    const best = result.best;
    body.push(h("div", { class: "card card-pad stack", style: "background:var(--blue-softer)" }, [
      h("div", { class: "row spread" }, [
        h("h3", { text: "Most preferred combination" }),
        h("span", { class: "badge", text: "Predicted to be chosen " + pct(best.predicted_probability) + " of the time" }),
      ]),
      h("div", { class: "table-scroll" }, h("table", { class: "grid compact" }, [
        h("thead", null, h("tr", null, ["Feature", "Best level"].map((t) => h("th", { text: t })))),
        h("tbody", null, features.map((feature, f) => h("tr", null, [
          h("td", { style: "font-weight:600", text: featureLabel(feature) }),
          h("td", { text: levelText(feature, best.levels[f]) }),
        ]))),
      ])),
    ]));

    // Feature significance.
    const featureByName = new Map(features.map((f) => [f.name, f]));
    body.push(h("h3", { style: "margin-top:22px", text: "Which features matter" }));
    body.push(h("p", { class: "small muted", text: "A joint test for each feature. A p-value below " + result.alpha + " means the feature has a clear effect on choice; a shorter bar is stronger evidence." }));
    body.push(chartBlock(significanceChart(result, featureByName), "conjoint_feature_p_values.png"));

    // Attribute importance.
    body.push(h("h3", { style: "margin-top:22px", text: "How much each feature matters" }));
    body.push(h("p", { class: "small muted", text: "Each feature's share of the total influence on choice: the gap between its most and least preferred level, compared across features." }));
    body.push(chartBlock(importanceChart(result, featureByName), "conjoint_attribute_importance.png"));
    body.push(h("details", null, [
      h("summary", { style: "cursor:pointer;font-weight:600", text: "Show as a table" }),
      h("div", { class: "table-scroll", style: "margin-top:10px" }, h("table", { class: "grid compact" }, [
        h("thead", null, h("tr", null, ["Feature", "Wald chi-square", "df", "p-value", ""].map((t, i) => h("th", { class: i > 0 && i < 4 ? "num" : null, text: t })))),
        h("tbody", null, result.featureSignificance.map((row) => h("tr", null, [
          h("td", { text: featureLabel(featureByName.get(row.feature)) }),
          h("td", { class: "num", text: fmt(row.wald_chi_square, 2) }),
          h("td", { class: "num", text: String(row.degrees_of_freedom) }),
          h("td", { class: "num", text: fmtP(row.p_value) }),
          h("td", null, row.significant ? h("span", { class: "badge good", text: "Significant" }) : h("span", { class: "badge neutral", text: "Not significant" })),
        ]))),
      ])),
    ]));

    // Coefficients.
    body.push(h("h3", { style: "margin-top:22px", text: "How each level changes the chance of being chosen" }));
    body.push(h("p", { class: "small muted", text: "Each bar compares a level with the first (reference) level of its feature. Bars to the right make a profile more likely to be chosen, bars to the left less likely. Thin lines show the 95% confidence interval." }));
    body.push(chartBlock(coefficientChart(result), "conjoint_coefficients_by_feature.png"));
    body.push(h("div", { class: "legend" }, [
      h("span", null, [h("i", { style: "background:var(--pos)" }), "More likely to be chosen than the reference level"]),
      h("span", null, [h("i", { style: "background:var(--neg)" }), "Less likely"]),
      h("span", { text: "★ significant at " + pct(result.alpha, 0) }),
    ]));
    body.push(h("details", null, [
      h("summary", { style: "cursor:pointer;font-weight:600", text: "Show as a table" }),
      h("div", { class: "table-scroll", style: "margin-top:10px" }, h("table", { class: "grid compact" }, [
        h("thead", null, h("tr", null, ["Feature", "Level", "Coefficient", "Std. error", "p-value", "Odds ratio", "95% CI (odds ratio)"].map((t, i) => h("th", { class: i > 1 ? "num" : null, text: t })))),
        h("tbody", null, result.coefficients.map((row) => {
          const feature = featureByName.get(row.feature);
          return h("tr", null, [
            h("td", { text: featureLabel(feature) }),
            h("td", { text: levelText(feature, row.level) + (row.is_reference ? " (reference)" : "") }),
            h("td", { class: "num", text: fmt(row.coefficient) }),
            h("td", { class: "num", text: fmt(row.std_error) }),
            h("td", { class: "num", text: fmtP(row.p_value) + (row.significant ? " ★" : "") }),
            h("td", { class: "num", text: fmt(row.odds_ratio, 2) }),
            h("td", { class: "num", text: row.is_reference ? "–" : fmt(row.odds_ratio_ci_lower, 2) + " to " + fmt(row.odds_ratio_ci_upper, 2) }),
          ]);
        })),
      ])),
    ]));

    // Top combinations.
    const top = result.combinations.slice(0, result.topN);
    if (top.length > 1) {
      const maxP = top[0].predicted_probability;
      body.push(h("h3", { style: "margin-top:22px", text: "Top " + top.length + " combinations" }));
      body.push(h("div", { class: "table-scroll" }, h("table", { class: "grid compact" }, [
        h("thead", null, h("tr", null, [h("th", { class: "num", text: "#" }), h("th", { text: "Predicted chance of being chosen" })].concat(features.map((f) => h("th", { text: featureLabel(f) }))))),
        h("tbody", null, top.map((row, index) => h("tr", null, [
          h("td", { class: "num", text: String(index + 1) }),
          h("td", { class: "nowrap num", style: "text-align:left" }, [h("span", { class: "inline-bar", style: "width:" + Math.max(4, Math.round((90 * row.predicted_probability) / maxP)) + "px" }), pct(row.predicted_probability)]),
        ].concat(row.levels.map((level, f) => h("td", { text: levelText(features[f], level) })))))),
      ])));
    }

    // Willingness to pay.
    const prices = CBC.priceFeatures(features);
    let wtp = null;
    if (prices.length) {
      const chosen = prices.find((f) => f.name === state.settings.priceFeature) || prices[0];
      wtp = CBC.willingnessToPay(result, chosen.name);
      const money = (value) => (value < 0 ? "−" : "+") + levelText(chosen, String(Math.round(Math.abs(value))));
      const tested = Number(chosen.levels[chosen.levels.length - 1]) - Number(chosen.levels[0]);
      body.push(h("h3", { style: "margin-top:22px", text: "What each level is worth (approximate willingness to pay)" }));
      if (prices.length > 1) {
        const pick = h("select", { style: "max-width:320px", "aria-label": "Price feature" }, prices.map((f) => h("option", { value: f.name, selected: f.name === chosen.name, text: featureLabel(f) })));
        pick.addEventListener("change", () => {
          state.settings.priceFeature = pick.value;
          if (!state.viewOnly) saveDraft();
          render();
        });
        body.push(h("label", { class: "field" }, [h("span", { text: "Measure value against" }), pick]));
      }
      if (!wtp.ok) {
        body.push(notice("", wtp.reason));
      } else {
        body.push(h("p", { class: "small muted", text:
          "How much more of “" + featureLabel(chosen) + "” the average respondent would accept to get this level instead of the reference level " +
          "(a minus sign means they would need that much less). It assumes price affects choice in a straight line across the prices tested, so treat it as a guide." }));
        body.push(h("div", { class: "table-scroll" }, h("table", { class: "grid compact" }, [
          h("thead", null, h("tr", null, ["Feature", "Level", "Compared with", "Worth"].map((t, i) => h("th", { class: i === 3 ? "num" : null, text: t })))),
          h("tbody", null, wtp.rows.filter((row) => !row.is_reference).map((row) => {
            const feature = featureByName.get(row.feature);
            const beyond = Math.abs(row.willingness_to_pay) > tested;
            return h("tr", null, [
              h("td", { text: featureLabel(feature) }),
              h("td", { text: levelText(feature, row.level) }),
              h("td", { class: "muted", text: levelText(feature, row.reference_level) }),
              h("td", { class: "num nowrap" }, [
                h("strong", { text: money(row.willingness_to_pay) + (row.significant ? " ★" : "") }),
                beyond ? h("div", { class: "small muted", text: "beyond the prices tested" }) : null,
              ]),
            ]);
          })),
        ])));
        body.push(h("p", { class: "small muted", text: "★ the level's effect is significant at " + pct(result.alpha, 0) + ". Amounts larger than the range of prices tested are extrapolations." }));
      }
    }

    // Analysis settings.
    const options = analysisOptions();
    const setOption = (key, value) => {
      state.settings.analysis = Object.assign({}, options, { [key]: value });
      if (!state.viewOnly) saveDraft();
      runAnalysis();
      render();
    };
    const optionSelect = (key, choices, format) => {
      const select = h("select", null, choices.map((value) => h("option", { value: String(value), selected: value === options[key], text: format(value) })));
      select.addEventListener("change", () => setOption(key, Number(select.value)));
      return select;
    };
    const clusterBox = h("input", { type: "checkbox", checked: options.clusterSE });
    clusterBox.addEventListener("change", () => setOption("clusterSE", clusterBox.checked));
    body.push(h("details", { class: "no-print", style: "margin-top:22px" }, [
      h("summary", { style: "cursor:pointer;font-weight:600", text: "Analysis settings" }),
      h("div", { class: "form-grid", style: "margin-top:10px" }, [
        h("label", { class: "field" }, [h("span", { text: "Significance level" }), optionSelect("alpha", [0.01, 0.05, 0.1], (v) => pct(v, 0) + (v === 0.05 ? " (standard)" : ""))]),
        h("label", { class: "field" }, [h("span", { text: "Top combinations to list" }), optionSelect("topN", [5, 10, 20], (v) => String(v))]),
        h("label", { class: "check", style: "align-self:end" }, [clusterBox, h("span", { text: "Allow for each respondent answering several questions (clustered standard errors, recommended)" })]),
      ]),
    ]));

    // Downloads.
    const files = () => {
      const all = CBC.resultFiles(result, wide);
      if (wtp && wtp.ok) all["conjoint_willingness_to_pay.csv"] = CBC.willingnessToPayCSV(wtp);
      all["fractional_factorial_design.csv"] = CBC.designToCSV(features, result.design);
      all["levels_used.csv"] = CBC.levelsUsedToCSV(features);
      return all;
    };
    const names = Object.keys(files());
    body.push(h("h3", { style: "margin-top:22px", text: "Download the results" }));
    body.push(h("div", { class: "row" }, [
      h("button", { class: "btn primary", type: "button", text: "Download everything (.zip)", onclick: () => download(APP.zipName, CBC.makeZip(files())) }),
      h("button", { class: "btn", type: "button", text: "Print or save as PDF", onclick: () => window.print() }),
    ]));
    body.push(h("details", null, [
      h("summary", { style: "cursor:pointer;font-weight:600", text: "Individual files (" + names.length + ")" }),
      h("div", { class: "row", style: "margin-top:10px" }, names.map((name) => downloadButton(name, name, () => files()[name]))),
    ]));
    body.push(h("p", { class: "small muted", text: "The files follow the Python notebook's layout, with attribute importance and willingness to pay added" + (result.clustered ? ". The model is a logistic regression with standard errors clustered by respondent." : ". The model is a logistic regression.") }));
  }

  // Step 6 ------------------------------------------------------------------

  function defaultScenarios(result) {
    if (SAMPLE && SAMPLE.scenariosCsv && state.specsSource === SAMPLE.sourceName) {
      try {
        return CBC.parseScenarios(SAMPLE.scenariosCsv, state.features);
      } catch (error) {
        /* the sample levels were edited: fall through to the generic default */
      }
    }
    const values = {};
    state.features.forEach((feature, f) => {
      values[feature.name] = result.best.levels[f];
    });
    return [{ label: "", values }];
  }

  function stepForecast() {
    const features = state.features;
    const result = transient.result;
    const back = h("button", { class: "btn", type: "button", text: "Back to results", onclick: () => go(5) });
    const title = "Forecast product scenarios";
    const subtitle = "Describe the products you are considering. For each one, the model predicts how likely a respondent is to choose it.";

    if (transient.busy) {
      return panelCard(6, title, subtitle, [h("div", null, [h("span", { class: "spinner" }), "Loading responses\u2026"])]);
    }
    if (!result) {
      return panelCard(6, title, subtitle, [
        notice("", transient.resultError || "Forecasts are built on the survey results. Collect responses, or upload a Survey_response.csv in the Results step, then come back here."),
        navRow(back, null),
      ]);
    }
    if (!state.scenarios || !state.scenarios.length) state.scenarios = defaultScenarios(result);
    const scenarios = state.scenarios;
    const keep = () => {
      if (!state.viewOnly) saveDraft();
    };

    const outputs = []; // per scenario: the cell that shows its probability
    const notesBox = h("div");
    let forecast = null;

    function refresh() {
      forecast = CBC.forecastScenarios(result, scenarios);
      const scored = forecast.predictions.filter((p) => !p.error);
      const top = Math.max.apply(null, scored.map((p) => p.probability).concat([0.0001]));
      forecast.predictions.forEach((prediction, index) => {
        const cell = outputs[index];
        cell.textContent = "";
        if (prediction.error) {
          cell.appendChild(h("span", { class: "small", style: "color:var(--bad);white-space:normal", text: prediction.error }));
        } else {
          cell.appendChild(h("span", { class: "inline-bar", style: "width:" + Math.max(3, Math.round((120 * prediction.probability) / top)) + "px" }));
          cell.appendChild(h("strong", { class: "num", text: pct(prediction.probability) }));
        }
      });
      // Notes come back as "Price_$: 700 interpolated ..."; show the respondent-facing feature name instead.
      const friendly = (note) => {
        const feature = features.find((f) => note.indexOf(f.name + ": ") === 0);
        return feature ? featureLabel(feature) + " " + note.slice(feature.name.length + 2) : note;
      };
      const notes = [];
      forecast.predictions.forEach((p) => p.notes.forEach((note) => notes.push(p.scenario_label + ": " + friendly(note))));
      notesBox.textContent = "";
      if (notes.length) {
        notesBox.appendChild(h("div", { class: "notice" }, [
          h("strong", { text: "How some values were handled" }),
          h("ul", { style: "margin:6px 0 0;padding-left:18px" }, notes.map((note) => h("li", { text: note }))),
        ]));
      }
      keep();
    }

    function redraw() {
      keep();
      render();
    }

    const head = h("tr", null, [h("th", { text: "Scenario" })].concat(
      features.map((feature) => {
        const numeric = CBC.isNumericKind(feature.kind);
        const unit = (feature.suffix || "").trim() || (feature.prefix || "").trim();
        return h("th", null, [
          h("div", { text: featureLabel(feature) + (numeric && unit ? " (" + unit + ")" : "") }),
          numeric ? h("div", { class: "small muted", style: "font-weight:400", text: "tested " + feature.levels[0] + " to " + feature.levels[feature.levels.length - 1] }) : null,
        ]);
      }),
      [h("th", { text: "Predicted purchase probability" }), h("th", { text: "" })]
    ));

    const rows = scenarios.map((scenario, index) => {
      const name = h("input", { type: "text", value: scenario.label || "", placeholder: "Scenario " + (index + 1), style: "min-width:104px", "aria-label": "Scenario " + (index + 1) + " name" });
      name.addEventListener("input", () => {
        scenario.label = name.value;
        refresh();
      });
      const cells = features.map((feature) => {
        const current = scenario.values[feature.name] === undefined ? "" : String(scenario.values[feature.name]);
        let control;
        if (CBC.isNumericKind(feature.kind)) {
          control = h("input", { type: "text", inputmode: "decimal", value: current, style: "min-width:58px;width:100%", "aria-label": featureLabel(feature) });
          control.addEventListener("input", () => {
            scenario.values[feature.name] = control.value;
            refresh();
          });
        } else {
          const known = feature.levels.includes(current);
          control = h("select", { style: "min-width:84px", "aria-label": featureLabel(feature) },
            (known ? [] : [h("option", { value: current, selected: true, text: current === "" ? "Choose\u2026" : current + " (not tested)" })]).concat(
              feature.levels.map((level) => h("option", { value: level, selected: level === current, text: level }))
            ));
          control.addEventListener("change", () => {
            scenario.values[feature.name] = control.value;
            refresh();
          });
        }
        return h("td", null, control);
      });
      const output = h("td", { class: "nowrap" });
      outputs.push(output);
      const remove = h("button", {
        class: "btn small",
        type: "button",
        text: "✕",
        title: "Remove this scenario",
        disabled: scenarios.length < 2,
        "aria-label": "Remove scenario " + (index + 1),
        onclick: () => {
          scenarios.splice(index, 1);
          redraw();
        },
      });
      return h("tr", null, [h("td", null, name)].concat(cells, [output, h("td", null, remove)]));
    });

    const table = h("table", { class: "grid compact wrap-head" }, [h("thead", null, head), h("tbody", null, rows)]);
    refresh();

    const body = [];
    if (state.example) {
      body.push(h("div", { class: "example-strip" }, [
        h("span", null, [h("span", { class: "badge", text: "Example" }), " Change any value below to see the prediction move. The responses behind it are simulated."]),
        h("button", { class: "btn small primary", type: "button", text: "Start your own experiment", onclick: startOver }),
      ]));
    }
    body.push(
      h("div", { class: "table-scroll" }, table),
      h("div", { class: "row" }, [
        h("button", {
          class: "btn",
          type: "button",
          text: "Add scenario",
          onclick: () => {
            const last = scenarios[scenarios.length - 1];
            scenarios.push({ label: "", values: Object.assign({}, last.values) });
            redraw();
          },
        }),
        filePicker("Upload Forecasting_Model_Spec.csv", (text) => {
          try {
            const uploaded = CBC.parseScenarios(text, features);
            if (uploaded.length > 200) throw new Error("Please keep the scenario file to 200 rows or fewer.");
            state.scenarios = uploaded;
            transient.error = "";
            redraw();
          } catch (error) {
            fail(error);
          }
        }),
      ]),
      notesBox,
      h("p", { class: "small muted", text:
        "Purchase probability is the model's estimate of how likely a respondent is to choose this product when it is offered, " +
        "based on the survey answers. It is a stated-preference estimate, not a sales volume: turning it into unit sales needs " +
        "assumptions about market size, awareness and availability. A number between two tested levels is interpolated between " +
        "them; a number outside the tested range is treated as the nearest tested level." }),
      h("h3", { style: "margin-top:18px", text: "Download the forecast" }),
      h("div", { class: "row" }, [
        h("button", { class: "btn primary", type: "button", text: "Download predictions (CSV)", onclick: () => download("scenario_predictions.csv", CBC.scenarioFiles(result, forecast)["scenario_predictions.csv"]) }),
        downloadButton("Download how values were handled (CSV)", "scenario_level_mapping.csv", () => CBC.scenarioFiles(result, forecast)["scenario_level_mapping.csv"]),
        downloadButton("Download these scenarios (CSV)", "Forecasting_Model_Spec.csv", () => CBC.scenariosToCSV(features, scenarios)),
      ]),
      navRow(back, null)
    );
    return panelCard(6, title, subtitle, body);
  }

  // -------------------------------------------------------------- charts ----

  function svgEl(tag, attrs, text) {
    const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const name of Object.keys(attrs || {})) node.setAttribute(name, attrs[name]);
    if (text !== undefined) node.textContent = text;
    return node;
  }

  /** Horizontal bar with a rounded data end, anchored square on the baseline. */
  function barPath(x0, x1, y, thickness) {
    const r = Math.min(4, Math.abs(x1 - x0), thickness / 2);
    const top = y;
    const bottom = y + thickness;
    if (x1 >= x0) {
      return "M" + x0 + "," + top + "H" + (x1 - r) + "Q" + x1 + "," + top + " " + x1 + "," + (top + r) +
        "V" + (bottom - r) + "Q" + x1 + "," + bottom + " " + (x1 - r) + "," + bottom + "H" + x0 + "Z";
    }
    return "M" + x0 + "," + top + "H" + (x1 + r) + "Q" + x1 + "," + top + " " + x1 + "," + (top + r) +
      "V" + (bottom - r) + "Q" + x1 + "," + bottom + " " + (x1 + r) + "," + bottom + "H" + x0 + "Z";
  }

  function coefficientChart(result) {
    const width = 960;
    const labelWidth = 330;
    const plotLeft = labelWidth + 70;
    const plotRight = width - 70;
    const rowHeight = 28;
    const groupHeight = 30;
    const features = result.features;
    const byFeature = features.map((feature) => result.coefficients.filter((row) => row.feature === feature.name));

    let extent = 0.05;
    result.coefficients.forEach((row) => {
      if (row.is_reference) return;
      const low = isFinite(row.ci_lower) ? row.ci_lower : row.coefficient;
      const high = isFinite(row.ci_upper) ? row.ci_upper : row.coefficient;
      extent = Math.max(extent, Math.abs(low), Math.abs(high), Math.abs(row.coefficient));
    });
    const scale = (value) => (plotLeft + plotRight) / 2 + (value / extent) * ((plotRight - plotLeft) / 2);
    const zero = scale(0);

    let height = 26;
    byFeature.forEach((rows) => (height += groupHeight + rows.length * rowHeight + 6));
    height += 26;
    const svg = svgEl("svg", { viewBox: "0 0 " + width + " " + height, role: "img", "aria-label": "Coefficient for each feature level compared with its reference level" });

    // Axis ticks.
    const ticks = [-extent, -extent / 2, 0, extent / 2, extent];
    ticks.forEach((tick) => {
      svg.appendChild(svgEl("line", { class: tick === 0 ? "axis" : "gridline", x1: scale(tick), x2: scale(tick), y1: 20, y2: height - 24 }));
      svg.appendChild(svgEl("text", { x: scale(tick), y: height - 8, "text-anchor": "middle" }, (tick > 0 ? "+" : "") + tick.toFixed(2)));
    });
    svg.appendChild(svgEl("text", { x: plotLeft, y: 12, "text-anchor": "start" }, "← less likely to be chosen"));
    svg.appendChild(svgEl("text", { x: plotRight, y: 12, "text-anchor": "end" }, "more likely to be chosen →"));

    let y = 26;
    byFeature.forEach((rows, f) => {
      const feature = features[f];
      svg.appendChild(svgEl("text", { class: "group-label", x: 4, y: y + 19 }, clip(featureLabel(feature), 60)));
      y += groupHeight;
      rows.forEach((row) => {
        const label = levelText(feature, row.level);
        const mid = y + rowHeight / 2;
        svg.appendChild(svgEl("text", { x: labelWidth, y: mid + 4, "text-anchor": "end" }, clip(label, 46)));
        let tip;
        if (row.is_reference) {
          svg.appendChild(svgEl("circle", { cx: zero, cy: mid, r: 4, fill: "#fff", stroke: "#64748b", "stroke-width": 1.5 }));
          svg.appendChild(svgEl("text", { x: zero + 10, y: mid + 4 }, "reference level"));
          tip = featureLabel(feature) + ": " + label + "\nReference level. Other levels are compared with this one.";
        } else {
          const x1 = scale(row.coefficient);
          svg.appendChild(svgEl("path", { class: row.coefficient >= 0 ? "bar-pos" : "bar-neg", d: barPath(zero, x1, mid - 7, 14) }));
          if (isFinite(row.ci_lower) && isFinite(row.ci_upper)) {
            svg.appendChild(svgEl("line", { class: "whisker", x1: scale(row.ci_lower), x2: scale(row.ci_upper), y1: mid, y2: mid }));
          }
          const text = (row.coefficient >= 0 ? "+" : "−") + Math.abs(row.coefficient).toFixed(2) + (row.significant ? " ★" : "");
          if (row.coefficient >= 0) {
            svg.appendChild(svgEl("text", { class: "value", x: Math.max(x1, isFinite(row.ci_upper) ? scale(row.ci_upper) : x1) + 6, y: mid + 4 }, text));
          } else {
            svg.appendChild(svgEl("text", { class: "value", x: Math.min(x1, isFinite(row.ci_lower) ? scale(row.ci_lower) : x1) - 6, y: mid + 4, "text-anchor": "end" }, text));
          }
          tip = featureLabel(feature) + ": " + label +
            "\nCoefficient " + fmt(row.coefficient) + " (95% CI " + fmt(row.ci_lower, 2) + " to " + fmt(row.ci_upper, 2) + ")" +
            "\nOdds ratio " + fmt(row.odds_ratio, 2) + " vs " + levelText(feature, row.reference_level) +
            "\np-value " + fmtP(row.p_value) + (row.significant ? " (significant)" : "");
        }
        const hit = svgEl("rect", { class: "hit", x: 0, y, width, height: rowHeight });
        hit.setAttribute("data-tip", tip);
        svg.appendChild(hit);
        y += rowHeight;
      });
      y += 6;
    });
    return svg;
  }

  function importanceChart(result, featureByName) {
    const width = 960;
    const labelWidth = 330;
    const plotLeft = labelWidth + 12;
    const plotRight = width - 90;
    const rowHeight = 30;
    const rows = result.importance;
    const height = 8 + rows.length * rowHeight + 26;
    const top = Math.max(0.01, rows[0].importance);
    const limit = Math.min(1, Math.ceil(top * 10) / 10);
    const scale = (share) => plotLeft + (share / limit) * (plotRight - plotLeft);
    const svg = svgEl("svg", { viewBox: "0 0 " + width + " " + height, role: "img", "aria-label": "Share of influence on choice for each feature" });
    for (let tick = 0; tick <= limit + 1e-9; tick += limit / 4) {
      svg.appendChild(svgEl("line", { class: tick === 0 ? "axis" : "gridline", x1: scale(tick), x2: scale(tick), y1: 4, y2: height - 24 }));
      svg.appendChild(svgEl("text", { x: scale(tick), y: height - 8, "text-anchor": "middle" }, Math.round(tick * 100) + "%"));
    }
    rows.forEach((row, index) => {
      const y = 8 + index * rowHeight;
      const mid = y + rowHeight / 2;
      const feature = featureByName.get(row.feature);
      svg.appendChild(svgEl("text", { x: labelWidth, y: mid + 4, "text-anchor": "end" }, clip(featureLabel(feature), 46)));
      svg.appendChild(svgEl("path", { class: "bar-plain", d: barPath(plotLeft, Math.max(scale(row.importance), plotLeft + 2), mid - 7, 14) }));
      svg.appendChild(svgEl("text", { class: "value", x: scale(row.importance) + 8, y: mid + 4 }, pct(row.importance, 0)));
      const hit = svgEl("rect", { class: "hit", x: 0, y, width, height: rowHeight });
      hit.setAttribute("data-tip", featureLabel(feature) + "\n" + pct(row.importance) + " of the total influence on choice\nMost preferred: " + levelText(feature, row.most_preferred_level) + "\nLeast preferred: " + levelText(feature, row.least_preferred_level));
      svg.appendChild(hit);
    });
    return svg;
  }

  /** Save an on-screen SVG chart as a PNG image (styles are copied in first). */
  function downloadChart(svg, filename) {
    const box = svg.viewBox.baseVal;
    const copy = svg.cloneNode(true);
    const originals = svg.querySelectorAll("*");
    const copies = copy.querySelectorAll("*");
    const properties = ["fill", "stroke", "stroke-width", "stroke-dasharray", "opacity", "font-family", "font-size", "font-weight", "paint-order", "stroke-linejoin"];
    originals.forEach((node, index) => {
      const style = getComputedStyle(node);
      copies[index].setAttribute("style", properties.map((name) => name + ":" + style.getPropertyValue(name)).join(";"));
    });
    copy.querySelectorAll(".hit").forEach((node) => node.remove());
    copy.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    copy.setAttribute("width", box.width);
    copy.setAttribute("height", box.height);
    const background = svgEl("rect", { x: 0, y: 0, width: box.width, height: box.height, fill: "#ffffff" });
    copy.insertBefore(background, copy.firstChild);
    const image = new Image();
    const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(copy)], { type: "image/svg+xml;charset=utf-8" }));
    image.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = box.width * 2;
      canvas.height = box.height * 2;
      canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      canvas.toBlob((blob) => {
        const link = h("a", { href: URL.createObjectURL(blob), download: filename });
        document.body.appendChild(link);
        link.click();
        link.remove();
      }, "image/png");
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      fail(new Error("The chart image could not be created in this browser."));
    };
    image.src = url;
  }

  function chartBlock(svg, filename) {
    return h("div", null, [
      h("div", { class: "chart" }, svg),
      h("div", { class: "no-print", style: "text-align:right;margin-top:4px" },
        h("button", { class: "btn small", type: "button", text: "Download chart (PNG)", onclick: () => downloadChart(svg, filename) })),
    ]);
  }

  function significanceChart(result, featureByName) {
    const width = 960;
    const labelWidth = 330;
    const plotLeft = labelWidth + 12;
    const plotRight = width - 150;
    const rowHeight = 30;
    const rows = result.featureSignificance;
    const height = 22 + rows.length * rowHeight + 26;
    const scale = (p) => plotLeft + p * (plotRight - plotLeft);
    const svg = svgEl("svg", { viewBox: "0 0 " + width + " " + height, role: "img", "aria-label": "p-value for each feature" });

    [0, 0.25, 0.5, 0.75, 1].forEach((tick) => {
      svg.appendChild(svgEl("line", { class: tick === 0 ? "axis" : "gridline", x1: scale(tick), x2: scale(tick), y1: 18, y2: height - 24 }));
      svg.appendChild(svgEl("text", { x: scale(tick), y: height - 8, "text-anchor": "middle" }, tick.toFixed(2)));
    });
    rows.forEach((row, index) => {
      const y = 22 + index * rowHeight;
      const mid = y + rowHeight / 2;
      const feature = featureByName.get(row.feature);
      const known = isFinite(row.p_value);
      const p = known ? row.p_value : 0;
      svg.appendChild(svgEl("text", { x: labelWidth, y: mid + 4, "text-anchor": "end", style: row.significant ? "font-weight:700" : "" }, clip(featureLabel(feature), 46)));
      if (known) svg.appendChild(svgEl("path", { class: "bar-plain", d: barPath(plotLeft, Math.max(scale(p), plotLeft + 2), mid - 7, 14) }));
      // Keep the label clear of the dashed threshold line when the bar ends near it.
      const labelX = Math.abs(scale(p) - scale(result.alpha)) < 14 || scale(p) < scale(result.alpha) ? Math.max(scale(p), scale(result.alpha)) + 10 : scale(p) + 8;
      const pText = row.p_value < 0.001 ? "p < 0.001" : "p = " + fmtP(row.p_value);
      svg.appendChild(svgEl("text", { class: "value", x: labelX, y: mid + 4 }, known ? pText + (row.significant ? " ★ significant" : "") : "not enough data"));
      const hit = svgEl("rect", { class: "hit", x: 0, y, width, height: rowHeight });
      hit.setAttribute("data-tip", featureLabel(feature) + "\np-value " + fmtP(row.p_value) + "\nWald chi-square " + fmt(row.wald_chi_square, 2) + " on " + row.degrees_of_freedom + " df\n" + (row.significant ? "Clear effect on choice" : "No clear effect on choice yet"));
      svg.appendChild(hit);
    });
    const threshold = scale(result.alpha);
    svg.appendChild(svgEl("line", { class: "threshold", x1: threshold, x2: threshold, y1: 14, y2: height - 24 }));
    svg.appendChild(svgEl("text", { x: threshold + 4, y: 12 }, "significance threshold " + result.alpha));
    return svg;
  }

  // ------------------------------------------------------------- tooltip ----

  const tooltip = $("tooltip");
  document.addEventListener("mousemove", (event) => {
    const target = event.target.closest ? event.target.closest("[data-tip]") : null;
    if (!target) {
      tooltip.classList.add("hidden");
      return;
    }
    tooltip.textContent = target.getAttribute("data-tip");
    tooltip.classList.remove("hidden");
    const box = tooltip.getBoundingClientRect();
    let left = event.clientX + 14;
    let top = event.clientY + 14;
    if (left + box.width > window.innerWidth - 8) left = event.clientX - box.width - 14;
    if (top + box.height > window.innerHeight - 8) top = event.clientY - box.height - 14;
    tooltip.style.left = Math.max(8, left) + "px";
    tooltip.style.top = Math.max(8, top) + "px";
  });

  // ------------------------------------------------------ my experiments ----

  function renderMine() {
    const holder = $("my-experiments");
    holder.textContent = "";
    const list = myExperiments().filter((item) => (item.mode || "supabase") === store.mode);
    if (!list.length || state.viewOnly) return;
    holder.appendChild(h("div", { class: "card card-pad stack" }, [
      h("h3", { text: "Experiments created in this browser" }),
      h("div", { class: "table-scroll" }, h("table", { class: "grid compact" }, [
        h("thead", null, h("tr", null, ["Title", "Created", ""].map((t) => h("th", { text: t })))),
        h("tbody", null, list.map((item) => h("tr", null, [
          h("td", { text: item.title }),
          h("td", { class: "nowrap", text: new Date(item.created).toLocaleString() }),
          h("td", null, h("div", { class: "row", style: "justify-content:flex-end" }, [
            h("a", { class: "btn small", href: resultsUrl(item.id, item.adminToken), target: "_blank", rel: "noopener", text: "Results" }),
            h("a", { class: "btn small", href: surveyUrl(item.id), target: "_blank", rel: "noopener", text: "Questionnaire" }),
            h("button", {
              class: "btn small danger",
              type: "button",
              text: "Delete",
              onclick: (event) => {
                const button = event.currentTarget;
                if (button.dataset.armed !== "1") {
                  button.dataset.armed = "1";
                  button.textContent = "Delete responses too?";
                  setTimeout(() => {
                    button.dataset.armed = "";
                    button.textContent = "Delete";
                  }, 4000);
                  return;
                }
                store.deleteExperiment(item.id, item.adminToken).catch(() => null).then(() => {
                  forgetExperiment(item.id);
                  if (state.experiment && state.experiment.id === item.id) {
                    state.experiment = null;
                    transient.responses = null;
                    transient.result = null;
                    saveDraft();
                  }
                  render();
                });
              },
            }),
          ])),
        ]))),
      ])),
    ]));
  }

  // ---------------------------------------------------------------- boot ----

  function renderBanner() {
    const banner = $("mode-banner");
    banner.textContent = "";
    if (store.mode === "local") {
      banner.appendChild(notice("warn", "Demo mode: no database is connected, so experiments and responses are kept only in this browser. You can try every step, but questionnaire links will not open for other people."));
    }
    const privacyUrl = String((window.CBC_CONFIG && window.CBC_CONFIG.privacyUrl) || "").trim();
    if (/^https?:\/\//i.test(privacyUrl)) {
      const link = $("privacy-link");
      link.href = privacyUrl;
      link.classList.remove("hidden");
    }
    if (window.self !== window.top) {
      const open = $("open-tab");
      open.href = location.href;
      open.classList.remove("hidden");
    }
  }

  function openResultsLink(id, token) {
    state = freshState();
    state.viewOnly = true;
    state.step = 5;
    const panel = $("panel");
    renderSteps();
    panel.textContent = "";
    panel.appendChild(h("div", { class: "card card-pad" }, [h("span", { class: "spinner" }), "Loading the experiment…"]));
    store.getExperiment(id).then((experiment) => {
      if (!experiment) throw new Error("This experiment could not be found. It may have been deleted.");
      const config = experiment.config;
      state.features = config.features;
      state.design = config.design;
      state.settings.optionsPerQuestion = config.optionsPerQuestion || 4;
      state.experiment = { id, adminToken: token, title: config.title || experiment.title || "Experiment" };
      render();
      loadResults(true);
    }).catch((error) => {
      panel.textContent = "";
      panel.appendChild(h("div", { class: "card card-pad stack" }, [
        notice("error", error.message),
        h("div", null, h("button", { class: "btn", type: "button", text: "Start a new experiment", onclick: startOver })),
      ]));
    });
  }

  function openExample() {
    if (!SAMPLE) return;
    const sample = SAMPLE;
    state = freshState();
    transient = { error: "", busy: false, responses: null, result: null, resultError: "", loadedAt: null };
    state.viewOnly = true;
    state.example = true;
    state.step = 5;
    state.features = sample.config.features;
    state.design = sample.config.design;
    state.settings.optionsPerQuestion = sample.config.optionsPerQuestion;
    state.uploadedResponses = CBC.parseResponses(sample.responsesCsv);
    if (sample.scenariosCsv) state.scenarios = CBC.parseScenarios(sample.scenariosCsv, state.features);
    runAnalysis();
    render();
    window.scrollTo({ top: 0 });
  }

  function startOver() {
    const wasViewOnly = state.viewOnly;
    state = freshState();
    transient = { error: "", busy: false, responses: null, result: null, resultError: "", loadedAt: null };
    if (location.hash) history.replaceState(null, "", location.pathname + location.search);
    if (wasViewOnly) {
      // Leaving a results link: go back to whatever draft this browser had.
      boot();
      return;
    }
    saveDraft();
    render();
  }

  $("start-over").addEventListener("click", (event) => {
    const button = event.currentTarget;
    const hasWork = Boolean(state.specs) && !state.viewOnly;
    if (hasWork && button.dataset.armed !== "1") {
      button.dataset.armed = "1";
      button.textContent = "Click again to clear this draft";
      setTimeout(() => {
        button.dataset.armed = "";
        button.textContent = "Start over";
      }, 4000);
      return;
    }
    button.dataset.armed = "";
    button.textContent = "Start over";
    startOver();
  });

  function boot() {
    renderBanner();
    const match = /^#results=([^.]+)\.(.+)$/.exec(location.hash);
    if (match) {
      openResultsLink(decodeURIComponent(match[1]), decodeURIComponent(match[2]));
      return;
    }
    if (location.hash === "#example" && SAMPLE) {
      openExample();
      return;
    }
    const draft = readJSON(DRAFT_KEY, null);
    if (draft && draft.settings && !draft.viewOnly) {
      state = Object.assign(freshState(), draft);
      state.settings = Object.assign(freshState().settings, draft.settings);
      if (!canOpen(state.step)) state.step = 1;
    }
    render();
    if (state.step === 3 && !state.design) generate();
    if (state.step >= 5) loadResults(true);
  }

  window.addEventListener("hashchange", () => {
    const match = /^#results=([^.]+)\.(.+)$/.exec(location.hash);
    if (match) openResultsLink(decodeURIComponent(match[1]), decodeURIComponent(match[2]));
    else if (location.hash === "#example") openExample();
  });

  boot();
})();
