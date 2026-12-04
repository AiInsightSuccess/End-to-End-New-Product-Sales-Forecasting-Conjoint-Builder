// Checks the JavaScript engine against reference outputs from the Python notebook
// (sample-data/outputs/). Run with:  node --test tests/engine.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const CBC = require("../assets/cbc-engine.js");

const root = path.join(__dirname, "..", "sample-data");
const close = (actual, expected, tolerance, label) => {
  const scale = Math.max(1, Math.abs(expected));
  assert.ok(
    Math.abs(actual - expected) <= tolerance * scale,
    `${label}: got ${actual}, expected ${expected}`
  );
};

const fcRead = (name) => fs.readFileSync(path.join(root, name), "utf8");
const fcTable = (name) => {
  const rows = CBC.parseCSV(fcRead(name));
  return rows.slice(1).map((r) => Object.fromEntries(rows[0].map((h, i) => [h, r[i]])));
};
const fcFeatures = CBC.finalizeFeatures(
  CBC.buildTemplate(CBC.parseSpecs(fcRead("Feature_specs.csv")), fcRead("Feature_template.csv"))
).features;
const fcDesign = CBC.parseDesign(fcRead("fractional_factorial_design.csv"), fcFeatures);
const fcResult = CBC.analyze(fcFeatures, fcDesign, CBC.parseResponses(fcRead("Survey_response.csv")));

test("inputs, default design size and labels", () => {
  assert.equal(CBC.levelsUsedToCSV(fcFeatures).trim(), fcRead("levels_used.csv").trim());
  assert.equal(CBC.defaultRunCount(fcFeatures), 60);
  const template = CBC.buildTemplate(CBC.parseSpecs(fcRead("Feature_specs.csv")));
  assert.deepEqual(
    template.map((f) => [f.label, f.prefix, f.suffix]),
    [
      ["Brand", "", ""],
      ["Price", "$", ""],
      ["Screen size", "", " inches"],
      ["Camera pixel", "", " MP"],
      ["Storage", "", " GB"],
      ["Folding", "", ""],
      ["Battery life", "Up to ", " days"],
    ]
  );
});

test("generated design is at least as D-efficient as the notebook's", () => {
  const { design, info } = CBC.generateDesign(fcFeatures);
  assert.equal(design.length, 60);
  const relative = Math.exp((info.logDet - CBC.designLogDet(fcFeatures, fcDesign)) / info.terms);
  assert.ok(relative >= 0.995, `relative D-efficiency ${relative}`);
});

test("conjoint model matches the notebook", () => {
  const metrics = fcTable("outputs/conjoint_model_metrics.csv")[0];
  for (const key of Object.keys(metrics)) close(fcResult.metrics[key], Number(metrics[key]), 1e-7, key);
  fcTable("outputs/conjoint_coefficients.csv").forEach((expected, i) => {
    const actual = fcResult.coefficients[i];
    assert.equal(actual.feature + "=" + actual.level, expected.feature + "=" + expected.level);
    for (const key of ["coefficient", "std_error", "p_value", "ci_lower", "ci_upper"]) {
      if (expected[key] !== "") close(actual[key], Number(expected[key]), 1e-6, `${expected.feature}=${expected.level} ${key}`);
    }
  });
  fcTable("outputs/conjoint_feature_significance.csv").forEach((expected, i) => {
    assert.equal(fcResult.featureSignificance[i].feature, expected.feature);
    close(fcResult.featureSignificance[i].wald_chi_square, Number(expected.wald_chi_square), 1e-6, "wald");
  });
  fcTable("outputs/conjoint_top_combinations.csv").forEach((expected, i) => {
    close(fcResult.combinations[i].predicted_probability, Number(expected.predicted_probability), 1e-7, "top " + i);
  });
});

test("scenario predictions match the notebook", () => {
  const scenarios = CBC.parseScenarios(fcRead("Forecasting_Model_Spec.csv"), fcFeatures);
  const forecast = CBC.forecastScenarios(fcResult, scenarios);
  const expected = fcTable("outputs/nothing_brand_scenario_predictions.csv");
  assert.equal(forecast.predictions.length, expected.length);
  expected.forEach((row, i) => {
    const got = forecast.predictions[i];
    assert.equal(got.error, "");
    assert.equal(got.scenario_label, row.scenario_label);
    fcFeatures.forEach((f, j) => assert.equal(got.shown[j], row[f.name]));
    close(got.probability, Number(row.predicted_purchase_probability), 1e-9, row.scenario_label);
  });
  const mapping = fcTable("outputs/nothing_brand_scenario_level_mapping.csv");
  assert.equal(forecast.mapping.length, mapping.length);
  mapping.forEach((row, i) => {
    for (const key of ["feature", "value_shown_in_prediction_table", "model_input", "handling", "note"]) {
      assert.equal(forecast.mapping[i][key], row[key], `mapping row ${i} ${key}`);
    }
  });
  const files = CBC.scenarioFiles(fcResult, forecast);
  assert.equal(files["scenario_predictions.csv"].trim().split("\n").length, 4);
  // Round trip through the scenario file format.
  assert.deepEqual(CBC.parseScenarios(CBC.scenariosToCSV(fcFeatures, scenarios), fcFeatures), scenarios);
});

test("out-of-range, unknown and missing scenario values", () => {
  const base = { Brand: "Apple", "Price_$": "300", Screen_Size_inch: "6.1", Camera_Pixel_MP: "48", Storage_GB: "256", Folding: "No", "Battery life_Up_to_Days": "3" };
  const make = (changes) => ({ label: "", values: Object.assign({}, base, changes) });
  const { predictions } = CBC.forecastScenarios(fcResult, [
    make({}),
    make({ "Price_$": "99" }),
    make({ "Price_$": "5000" }),
    make({ Brand: "apple" }),
    make({ Brand: "Nokia" }),
    make({ "Price_$": "" }),
    make({ "Price_$": "cheap" }),
  ]);
  close(predictions[1].probability, predictions[0].probability, 1e-12, "below range uses the lowest level");
  assert.match(predictions[1].notes[0], /below the listed range; 300 used/);
  const top = CBC.forecastScenarios(fcResult, [make({ "Price_$": "1300" })]).predictions[0];
  close(predictions[2].probability, top.probability, 1e-12, "above range uses the highest level");
  close(predictions[3].probability, predictions[0].probability, 1e-12, "case-insensitive category");
  assert.match(predictions[4].error, /not one of the options tested/);
  assert.match(predictions[5].error, /Missing value/);
  assert.match(predictions[6].error, /needs a number/);
  // Halfway between two tested prices sits between their two predictions on the logit scale.
  const logit = (p) => Math.log(p / (1 - p));
  const [low, mid, high] = CBC.forecastScenarios(fcResult, [make({ "Price_$": "300" }), make({ "Price_$": "525" }), make({ "Price_$": "750" })]).predictions;
  close(logit(mid.probability), (logit(low.probability) + logit(high.probability)) / 2, 1e-9, "interpolation");
});

test("built-in example bundle is in step with sample-data", () => {
  const sandbox = {};
  new Function("window", fs.readFileSync(path.join(root, "..", "assets", "sample-forecast.js"), "utf8"))(sandbox);
  const sample = sandbox.CBC_SAMPLES.forecast;
  assert.equal(sample.config.theme, "orange");
  assert.deepEqual(sample.config.design, fcDesign.slice().sort((a, b) => a.run_id - b.run_id));
  const result = CBC.analyze(sample.config.features, sample.config.design, CBC.parseResponses(sample.responsesCsv));
  const forecast = CBC.forecastScenarios(result, CBC.parseScenarios(sample.scenariosCsv, sample.config.features));
  close(forecast.predictions[1].probability, 0.044846791230661494, 1e-9, "example scenario 2");
});

test("level wording for respondents", () => {
  const { formatLevel } = require("../assets/cbc-survey.js").CBCSurvey;
  const screen = { kind: "discrete", levels: ["5", "6.1", "6.5", "7"], prefix: "", suffix: " inches" };
  assert.equal(formatLevel(screen, "7"), "7.0 inches");
  assert.equal(formatLevel(screen, "6.1"), "6.1 inches");
  const battery = { kind: "continuous", levels: ["1", "3", "5"], prefix: "Up to ", suffix: " days" };
  assert.equal(formatLevel(battery, "1"), "Up to 1 day");
  assert.equal(formatLevel(battery, "5"), "Up to 5 days");
  assert.equal(formatLevel({ kind: "continuous", levels: ["300", "750"], prefix: "$", suffix: "" }, "300"), "$300");
  assert.equal(formatLevel({ kind: "categorical", levels: ["Yes", "No"], prefix: "", suffix: "" }, "Yes"), "Yes");
  assert.equal(formatLevel({ levels: ["3", "7"], prefix: "", suffix: " days" }, "7"), "7 days", "older saved experiments without a kind");
});

test("csv, zip and statistics helpers", () => {
  assert.deepEqual(CBC.parseCSV('a,b\n"x, y","say ""hi"""\n'), [["a", "b"], ["x, y", 'say "hi"']]);
  close(CBC.chi2SF(22.39413731849254, 12), 0.033332689589837546, 1e-10, "chi2 sf");
  close(CBC.normalQuantile(0.975), 1.959963984540054, 1e-10, "z");
  const zip = CBC.makeZip({ "a.csv": "x,y\n1,2\n" });
  assert.equal(String.fromCharCode(zip[0], zip[1]), "PK");
});

test("survey answers convert to the wide response layout", () => {
  const questions = CBC.buildQuestions(fcDesign, 4);
  assert.equal(questions.length, 15);
  const wide = CBC.answersToWide(fcDesign, [[1, 0, 9], [0, 0, 0]]);
  assert.equal(wide.rows[0].values.reduce((a, b) => a + b, 0), 2);
  assert.deepEqual(CBC.parseResponses(CBC.wideToCSV(wide)), wide);
});

test("too few respondents is reported instead of unreliable numbers", () => {
  const wide = CBC.parseResponses(fcRead("Survey_response.csv"));
  assert.throws(() => CBC.analyze(fcFeatures, fcDesign, { runIds: wide.runIds, rows: wide.rows.slice(0, 10) }), /at least 22 respondents/);
});

test("attribute importance and willingness to pay", () => {
  const total = fcResult.importance.reduce((sum, row) => sum + row.importance_percent, 0);
  close(total, 100, 1e-9, "importance adds up to 100%");
  assert.ok(fcResult.importance[0].importance >= fcResult.importance[1].importance, "sorted, largest first");
  const brand = fcResult.importance.find((row) => row.feature === "Brand");
  const coefs = fcResult.coefficients.filter((row) => row.feature === "Brand").map((row) => row.coefficient);
  close(brand.effect_range, Math.max(...coefs) - Math.min(...coefs), 1e-12, "range");
  assert.ok(CBC.resultFiles(fcResult)["conjoint_attribute_importance.csv"].startsWith("feature,effect_range,importance,"));

  assert.deepEqual(CBC.priceFeatures(fcFeatures).map((f) => f.name), ["Price_$"]);
  const wtp = CBC.willingnessToPay(fcResult, "Price_$");
  assert.equal(wtp.ok, true);
  assert.ok(wtp.slope < 0);
  assert.ok(wtp.rows.every((row) => row.feature !== "Price_$"));
  const apple = fcResult.coefficients.find((row) => row.feature === "Brand" && row.level === "Samsung");
  const row = wtp.rows.find((r) => r.feature === "Brand" && r.level === "Samsung");
  close(row.willingness_to_pay, apple.coefficient / -wtp.slope, 1e-9, "wtp is effect / price effect per unit");
  assert.equal(CBC.willingnessToPay(fcResult, "Brand").ok, false);
  // A feature whose effect rises with its value is not a usable price.
  const fake = Object.assign({}, fcResult, {
    coefficients: fcResult.coefficients.map((r) => (r.feature === "Price_$" ? Object.assign({}, r, { coefficient: Number(r.level) / 1000 }) : r)),
  });
  assert.equal(CBC.willingnessToPay(fake, "Price_$").ok, false);
  assert.ok(CBC.willingnessToPayCSV(wtp).split("\n").length > 10);
});
