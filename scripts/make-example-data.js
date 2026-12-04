// Creates the responses behind the built-in live example:
//   sample-data/example/Survey_response.csv
//
// 200 made-up respondents answer the sample questionnaire (9 questions, 4 plans
// each, or "none of these"). Each has their own version of sensible preferences:
// lower fees, shorter waits, lower visit costs, more follow-up and more access
// are better. The file in sample-data/Survey_response.csv is different: it is
// the notebook's original sample, kept so the tests can compare with the notebook.
//
// Run with:  node scripts/make-example-data.js   (same output every time)
const fs = require("node:fs");
const path = require("node:path");
const CBC = require("../assets/cbc-engine.js");

const root = path.join(__dirname, "..", "sample-data");
const read = (name) => fs.readFileSync(path.join(root, name), "utf8");

// Average preference for each level, on the logit scale.
const PREFERENCES = {
  "Monthly_membership_fee_$": { 50: 0, 80: -0.35, 130: -0.95, 200: -1.8 },
  "Time_to_next_available_appointment_days": { 3: 0, 7: -0.9, 14: -1.7 },
  "Out-of-pocket_cost_per_visit_$": { 25: 0, 75: -0.5, 150: -1.25 },
  "Care_coordination_&_follow-up": {
    "No portal follow-up": 0,
    "Portal for results and refills": 0.5,
    "Care team follows up within 48 hours and coordinates referrals": 1.0,
  },
  "Visit_access_options": {
    "Weekday daytime only": 0,
    "Evening appointments available": 0.5,
    "Evening + weekend + telehealth available": 1.3,
  },
  "Care_Provider_Facility": { "Hospital": 0, "Local clinic": 0.6 },
};
const NONE_APPEAL = -1.1; // how attractive "none of these" is
const RESPONDENTS = 200;

let state = 20261204;
function random() {
  state = (state + 0x6d2b79f5) >>> 0;
  let t = state;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const normal = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
const gumbel = () => -Math.log(-Math.log(1 - random() * 0.999999 - 1e-9));

const features = CBC.finalizeFeatures(
  CBC.buildTemplate(CBC.parseSpecs(read("Feature_specs.csv")), read("Feature_template.csv"))
).features;
const design = CBC.parseDesign(read("fractional_factorial_design.csv"), features).sort((a, b) => a.run_id - b.run_id);
const questions = CBC.buildQuestions(design, 4);

const answerSets = [];
for (let r = 0; r < RESPONDENTS; r++) {
  // This respondent's own preferences: the average, stretched and nudged a little.
  const own = features.map((feature) => {
    const stretch = Math.max(0.2, 1 + 0.35 * normal());
    const values = {};
    for (const level of feature.levels) {
      const base = PREFERENCES[feature.name][level];
      if (base === undefined) throw new Error("No preference set for " + feature.name + " = " + level);
      values[level] = base * stretch + (base === 0 ? 0 : 0.15 * normal());
    }
    return values;
  });
  const noneAppeal = NONE_APPEAL + 0.5 * normal();
  answerSets.push(
    questions.map((profiles) => {
      let best = 0;
      let bestValue = noneAppeal + gumbel();
      for (const profile of profiles) {
        const value = profile.levels.reduce((sum, level, f) => sum + own[f][level], 0) + gumbel();
        if (value > bestValue) {
          bestValue = value;
          best = profile.run_id;
        }
      }
      return best;
    })
  );
}

fs.mkdirSync(path.join(root, "example"), { recursive: true });
fs.writeFileSync(path.join(root, "example", "Survey_response.csv"), CBC.wideToCSV(CBC.answersToWide(design, answerSets)));
console.log("wrote sample-data/example/Survey_response.csv for", RESPONDENTS, "simulated respondents");
