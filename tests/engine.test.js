// Checks the JavaScript engine against reference outputs from the Python notebook
// (sample-data/outputs/). Run with:  node --test tests/engine.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const CBC = require("../assets/cbc-engine.js");

const root = path.join(__dirname, "..", "sample-data");
const read = (name) => fs.readFileSync(path.join(root, name), "utf8");
const table = (name) => {
  const rows = CBC.parseCSV(read(name));
  return rows.slice(1).map((r) => Object.fromEntries(rows[0].map((h, i) => [h, r[i]])));
};
const close = (actual, expected, tolerance, label) => {
  const scale = Math.max(1, Math.abs(expected));
  assert.ok(
    Math.abs(actual - expected) <= tolerance * scale,
    `${label}: got ${actual}, expected ${expected}`
  );
};

const specs = CBC.parseSpecs(read("Feature_specs.csv"));
const template = CBC.buildTemplate(specs, read("Feature_template.csv"));
const { features, errors } = CBC.finalizeFeatures(template);

test("specs and template reproduce levels_used.csv", () => {
  assert.equal(errors.length, 0);
  assert.equal(CBC.levelsUsedToCSV(features).trim(), read("levels_used.csv").trim());
});

test("template generated from specs alone has the right shape", () => {
  const generated = CBC.buildTemplate(specs);
  assert.deepEqual(generated[0].levels, ["50", "100", "150", "200"]);
  assert.deepEqual(generated[1].levels, ["3", "8", "14"]);
  assert.deepEqual(generated[3].levels, ["", "", ""]);
  assert.equal(generated[0].prefix, "$");
  assert.equal(generated[1].suffix, " days");
  assert.equal(generated[1].label, "Time to next available appointment");
  assert.ok(CBC.finalizeFeatures(generated).errors.length > 0, "blank categorical levels are flagged");
});

test("default run count matches the Python script", () => {
  assert.equal(CBC.fullFactorialSize(features), 648);
  assert.equal(CBC.modelTermCount(features), 13);
  assert.equal(CBC.defaultRunCount(features), 36);
});

test("generated design is valid and at least as D-efficient as the Python design", () => {
  const { design, info } = CBC.generateDesign(features);
  assert.equal(design.length, 36);
  assert.equal(new Set(design.map((r) => r.levels.join("|"))).size, 36, "profiles are unique");
  const reference = CBC.parseDesign(read("fractional_factorial_design.csv"), features);
  const referenceLogDet = CBC.designLogDet(features, reference);
  // D-optimal search is a local search, so allow a hair's difference (0.5% D-efficiency).
  const relative = Math.exp((info.logDet - referenceLogDet) / info.terms);
  assert.ok(relative >= 0.995, `D-efficiency relative to the Python design: ${relative}`);
  for (const feature of CBC.designBalance(features, design)) {
    assert.ok(Math.min(...feature.counts) > 0, `${feature.name} uses every level`);
  }
  const again = CBC.generateDesign(features);
  assert.deepEqual(again.design, design, "same seed gives the same design");
  const round = CBC.parseDesign(CBC.designToCSV(features, design), features);
  assert.deepEqual(round, design);
});

test("analysis matches the Python outputs", () => {
  const design = CBC.parseDesign(read("fractional_factorial_design.csv"), features);
  const wide = CBC.parseResponses(read("Survey_response.csv"));
  const result = CBC.analyze(features, design, wide);
  assert.equal(result.warnings.length, 0);

  const metrics = table("outputs/conjoint_model_metrics.csv")[0];
  for (const key of Object.keys(metrics)) {
    close(result.metrics[key], Number(metrics[key]), 1e-7, key);
  }

  const coefficients = table("outputs/conjoint_coefficients.csv");
  assert.equal(result.coefficients.length, coefficients.length);
  coefficients.forEach((expected, i) => {
    const actual = result.coefficients[i];
    assert.equal(actual.feature, expected.feature);
    assert.equal(actual.level, expected.level);
    assert.equal(actual.significant, expected.significant === "True");
    for (const key of ["coefficient", "std_error", "z_value", "p_value", "odds_ratio", "ci_lower", "ci_upper"]) {
      if (expected[key] === "") assert.ok(Number.isNaN(actual[key]), `${key} is blank for reference`);
      else close(actual[key], Number(expected[key]), 1e-6, `${expected.feature}=${expected.level} ${key}`);
    }
  });

  const significance = table("outputs/conjoint_feature_significance.csv");
  significance.forEach((expected, i) => {
    const actual = result.featureSignificance[i];
    assert.equal(actual.feature, expected.feature);
    close(actual.wald_chi_square, Number(expected.wald_chi_square), 1e-6, "wald");
    close(actual.p_value, Number(expected.p_value), 1e-6, "wald p");
  });

  const top = table("outputs/conjoint_top_combinations.csv");
  top.forEach((expected, i) => {
    const actual = result.combinations[i];
    features.forEach((f, j) => assert.equal(actual.levels[j], expected[f.name]));
    close(actual.predicted_probability, Number(expected.predicted_probability), 1e-7, "probability");
  });

  const files = CBC.resultFiles(result, wide);
  assert.equal(files["conjoint_model_dataset.csv"].trim(), read("outputs/conjoint_model_dataset.csv").trim());
  assert.equal(files["conjoint_encoded_dataset.csv"].trim(), read("outputs/conjoint_encoded_dataset.csv").trim());
  assert.equal(Object.keys(files).length, 12);
});

test("survey answers convert to the wide response layout", () => {
  const design = CBC.parseDesign(read("fractional_factorial_design.csv"), features);
  const questions = CBC.buildQuestions(design, 4);
  assert.equal(questions.length, 9);
  const wide = CBC.answersToWide(design, [[1, 0, 9, 0, 0, 0, 0, 0, 36], [0, 0, 0, 0, 0, 0, 0, 0, 0]]);
  assert.equal(wide.rows[0].values.reduce((a, b) => a + b, 0), 3);
  assert.equal(wide.rows[0].values[0], 1);
  assert.equal(wide.rows[0].values[35], 1);
  const back = CBC.parseResponses(CBC.wideToCSV(wide));
  assert.deepEqual(back, wide);
});

test("too few respondents is reported instead of unreliable numbers", () => {
  const design = CBC.parseDesign(read("fractional_factorial_design.csv"), features);
  const wide = CBC.parseResponses(read("Survey_response.csv"));
  const few = { runIds: wide.runIds, rows: wide.rows.slice(0, 5) };
  assert.throws(() => CBC.analyze(features, design, few), /at least 15 respondents/);
  const enough = { runIds: wide.runIds, rows: wide.rows.slice(0, 40) };
  const result = CBC.analyze(features, design, enough);
  assert.equal(result.metrics.n_participants, 40);
  assert.ok(result.featureSignificance.every((row) => Number.isFinite(row.p_value)));
});

test("statistical helpers", () => {
  close(CBC.chi2SF(22.39413731849254, 12), 0.033332689589837546, 1e-10, "chi2 sf");
  close(CBC.normalQuantile(0.975), 1.959963984540054, 1e-10, "z");
});

test("zip writer produces a readable archive header", () => {
  const zip = CBC.makeZip({ "a.csv": "x,y\n1,2\n", "b.csv": "z\n" });
  assert.equal(zip[0], 0x50);
  assert.equal(zip[1], 0x4b);
});

test("built-in example bundle is in step with sample-data", () => {
  const sandbox = {};
  new Function("window", fs.readFileSync(path.join(root, "..", "assets", "sample-example.js"), "utf8"))(sandbox);
  const sample = sandbox.CBC_SAMPLES.npd;
  assert.equal(sample.specsCsv.trim(), read("Feature_specs.csv").replace(/^\uFEFF/, "").trim());
  const design = CBC.parseDesign(read("fractional_factorial_design.csv"), features);
  assert.deepEqual(sample.config.design, design.sort((a, b) => a.run_id - b.run_id));
  assert.deepEqual(sample.config.features.map((f) => [f.name, f.levels]), features.map((f) => [f.name, f.levels]));
  // The example's responses are the simulated, realistic set (scripts/make-example-data.js).
  const wide = CBC.parseResponses(sample.responsesCsv);
  assert.deepEqual(wide, CBC.parseResponses(read("example/Survey_response.csv")));
  assert.equal(wide.rows.length, 200);
  for (const row of wide.rows) {
    for (let q = 0; q < 36; q += 4) assert.ok(row.values.slice(q, q + 4).reduce((a, b) => a + b, 0) <= 1, "one choice per question");
  }
  const result = CBC.analyze(sample.config.features, sample.config.design, wide);
  assert.deepEqual(result.best.levels.slice(0, 3), ["50", "3", "25"], "lowest fee, shortest wait and lowest visit cost come out best");
  assert.ok(result.metrics.likelihood_ratio_p_value < 0.001);
});

test("attribute importance and willingness to pay", () => {
  const sandbox = {};
  new Function("window", fs.readFileSync(path.join(root, "..", "assets", "sample-example.js"), "utf8"))(sandbox);
  const sample = sandbox.CBC_SAMPLES.npd;
  const result = CBC.analyze(sample.config.features, sample.config.design, CBC.parseResponses(sample.responsesCsv));
  close(result.importance.reduce((sum, row) => sum + row.importance_percent, 0), 100, 1e-9, "importance adds up to 100%");
  assert.ok(result.importance[0].importance >= result.importance[1].importance);
  assert.deepEqual(CBC.priceFeatures(sample.config.features).map((f) => f.label), ["Monthly fee", "Cost per visit"]);
  const wtp = CBC.willingnessToPay(result, "Monthly_membership_fee_$");
  assert.equal(wtp.ok, true);
  assert.ok(wtp.rows.every((row) => row.feature !== "Monthly_membership_fee_$"));
  const team = wtp.rows.find((row) => row.level.startsWith("Care team"));
  const coefficient = result.coefficients.find((row) => row.level.startsWith("Care team")).coefficient;
  close(team.willingness_to_pay, coefficient / -wtp.slope, 1e-9, "wtp is effect / price effect per unit");
  assert.ok(team.willingness_to_pay > 0);
  assert.ok(CBC.resultFiles(result)["conjoint_attribute_importance.csv"].startsWith("feature,effect_range,importance,"));

  // The notebook's original sample is close to random: price does not lower choice there.
  const original = CBC.analyze(features, CBC.parseDesign(read("fractional_factorial_design.csv"), features), CBC.parseResponses(read("Survey_response.csv")));
  assert.equal(CBC.willingnessToPay(original, "Monthly_membership_fee_$").ok, false);
  assert.equal(CBC.willingnessToPay(result, "Visit_access_options").ok, false);
});

test("level wording for respondents", () => {
  const { formatLevel } = require("../assets/cbc-survey.js").CBCSurvey;
  assert.equal(formatLevel({ kind: "continuous", levels: ["50", "80"], prefix: "$", suffix: "" }, "80"), "$80");
  assert.equal(formatLevel({ kind: "discrete", levels: ["3", "7", "14"], prefix: "", suffix: " days" }, "7"), "7 days");
  assert.equal(formatLevel({ kind: "discrete", levels: ["1", "7"], prefix: "", suffix: " days" }, "1"), "1 day");
  assert.equal(formatLevel({ kind: "discrete", levels: ["5", "6.1"], prefix: "", suffix: " inches" }, "5"), "5.0 inches");
  assert.equal(formatLevel({ levels: ["3", "7"], prefix: "", suffix: " days" }, "7"), "7 days", "older saved experiments without a kind");
});
