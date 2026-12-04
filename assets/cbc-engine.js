/*
 * Choice-based conjoint engine (browser + Node).
 *
 * Runs the whole workflow in a web page with no server:
 *
 *   Feature_specs.csv -> Feature_template.csv -> fractional_factorial_design.csv
 *   -> survey responses -> logistic-regression conjoint results
 *
 * It is a JavaScript port of the Python in the AI Insights for Success conjoint
 * notebooks. tests/engine.test.js checks the numbers against a notebook's
 * outputs in sample-data/outputs/.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.CBC = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  // ---------------------------------------------------------------- CSV ----

  function parseCSV(text) {
    text = String(text).replace(/^﻿/, "");
    const rows = [];
    let row = [];
    let field = "";
    let inQuotes = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (inQuotes) {
        if (ch === '"') {
          if (text[i + 1] === '"') {
            field += '"';
            i++;
          } else inQuotes = false;
        } else field += ch;
      } else if (ch === '"') inQuotes = true;
      else if (ch === ",") {
        row.push(field);
        field = "";
      } else if (ch === "\n" || ch === "\r") {
        if (ch === "\r" && text[i + 1] === "\n") i++;
        row.push(field);
        field = "";
        rows.push(row);
        row = [];
      } else field += ch;
    }
    if (field !== "" || row.length) {
      row.push(field);
      rows.push(row);
    }
    // Drop fully blank lines.
    return rows.filter((r) => r.some((c) => String(c).trim() !== ""));
  }

  function csvCell(value) {
    if (value === null || value === undefined) return "";
    if (typeof value === "number") {
      if (!isFinite(value)) return "";
      return String(value);
    }
    if (typeof value === "boolean") return value ? "True" : "False";
    const text = String(value);
    return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
  }

  function toCSV(header, rows) {
    const lines = [header.map(csvCell).join(",")];
    for (const r of rows) lines.push(r.map(csvCell).join(","));
    return lines.join("\n") + "\n";
  }

  function cleanHeader(value) {
    return String(value === null || value === undefined ? "" : value)
      .replace(/﻿/g, "")
      .trim();
  }

  // ---------------------------------------------------- feature specs ----

  const SPEC_COLUMN_ALIASES = {
    name: ["Features", "Parameter Name", "Feature", "Parameter"],
    kind: ["Features_Type", "Parameter Type", "Feature Type", "Type"],
    levelCount: ["Level Number", "Levels", "Level Count", "Number of Levels"],
    minimum: ["Minimum", "Min"],
    maximum: ["Maximum", "Max"],
  };

  function normalizedColumnName(value) {
    return cleanHeader(value).toLowerCase().replace(/[^a-z0-9]+/g, "");
  }

  function normalizeKind(kind) {
    const value = cleanHeader(kind).toLowerCase();
    if (value === "continuous" || value === "numeric") return "continuous";
    if (value === "discrete" || value === "integer") return "discrete";
    if (value === "categorical" || value === "category" || value === "nominal") return "categorical";
    throw new Error(
      'Unsupported feature type "' + kind + '". Use Continuous, Discrete or Categorical.'
    );
  }

  function isNumericKind(kind) {
    return kind === "continuous" || kind === "discrete";
  }

  function optionalFloat(value, what) {
    const text = cleanHeader(value);
    if (text === "") return null;
    const number = Number(text);
    if (!isFinite(number)) throw new Error(what + ' must be a number, found "' + text + '".');
    return number;
  }

  /** Canonical text for a level: numbers lose trailing zeros, labels are trimmed. */
  function normalizeLevel(value, kind) {
    const text = cleanHeader(value);
    if (text === "") return "";
    if (isNumericKind(kind)) {
      const number = Number(text);
      if (!isFinite(number)) throw new Error('"' + text + '" is not a number.');
      return String(Number.isInteger(number) ? number : Math.round(number * 1e6) / 1e6);
    }
    return text;
  }

  /** Parse Feature_specs.csv text into [{name, kind, levelCount, minimum, maximum}]. */
  function parseSpecs(text) {
    const rows = parseCSV(text);
    if (rows.length < 2) {
      throw new Error("The file has no feature rows. It needs a header row and one row per feature.");
    }
    const header = rows[0].map(cleanHeader);
    const lookup = {};
    header.forEach((column, index) => {
      lookup[normalizedColumnName(column)] = index;
    });
    const resolved = {};
    const missing = [];
    for (const field of Object.keys(SPEC_COLUMN_ALIASES)) {
      const aliases = SPEC_COLUMN_ALIASES[field];
      const match = aliases.find((alias) => normalizedColumnName(alias) in lookup);
      if (match === undefined) missing.push(aliases[0]);
      else resolved[field] = lookup[normalizedColumnName(match)];
    }
    if (missing.length) {
      throw new Error(
        "Missing column" + (missing.length > 1 ? "s" : "") + ": " + missing.join(", ") +
          ". Found: " + header.join(", ") + "."
      );
    }
    const specs = [];
    const seen = new Set();
    rows.slice(1).forEach((row, index) => {
      const line = index + 2;
      const name = cleanHeader(row[resolved.name]);
      if (!name) throw new Error("Row " + line + " has no feature name.");
      if (seen.has(name)) throw new Error('Feature "' + name + '" is listed more than once.');
      seen.add(name);
      const kind = normalizeKind(row[resolved.kind]);
      const levelCount = Number(cleanHeader(row[resolved.levelCount]));
      if (!Number.isInteger(levelCount) || levelCount < 2) {
        throw new Error('"' + name + '": Level Number must be a whole number of 2 or more.');
      }
      if (levelCount > 12) {
        throw new Error('"' + name + '": more than 12 levels is not supported.');
      }
      const minimum = optionalFloat(row[resolved.minimum], '"' + name + '" Minimum');
      const maximum = optionalFloat(row[resolved.maximum], '"' + name + '" Maximum');
      if (minimum !== null && maximum !== null && minimum >= maximum) {
        throw new Error('"' + name + '": Minimum must be smaller than Maximum.');
      }
      specs.push({ name, kind, levelCount, minimum, maximum });
    });
    return specs;
  }

  function roundHalfEven(value) {
    const floor = Math.floor(value);
    const diff = value - floor;
    if (diff > 0.5) return floor + 1;
    if (diff < 0.5) return floor;
    return floor % 2 === 0 ? floor : floor + 1;
  }

  /** Evenly spaced levels between Minimum and Maximum (numpy.linspace). */
  function generatedNumericLevels(spec) {
    if (spec.minimum === null || spec.maximum === null) return null;
    const levels = [];
    for (let i = 0; i < spec.levelCount; i++) {
      let value = spec.minimum + ((spec.maximum - spec.minimum) * i) / (spec.levelCount - 1);
      if (spec.kind === "discrete") value = roundHalfEven(value);
      const text = normalizeLevel(value, spec.kind);
      if (!levels.includes(text)) levels.push(text);
    }
    return levels.length === spec.levelCount ? levels : null;
  }

  function comparableName(value) {
    let text = cleanHeader(value).toLowerCase();
    text = text.replace(/dollars/g, "$").replace(/dollar/g, "$");
    text = text.replace(/[^a-z0-9]+/g, "");
    for (const suffix of ["usd", "days", "day"]) {
      if (text.endsWith(suffix)) text = text.slice(0, -suffix.length);
    }
    return text;
  }

  function similarity(a, b) {
    // Dice coefficient on character bigrams; stands in for difflib's ratio.
    if (a === b) return 1;
    if (a.length < 2 || b.length < 2) return 0;
    const counts = new Map();
    for (let i = 0; i < a.length - 1; i++) {
      const gram = a.slice(i, i + 2);
      counts.set(gram, (counts.get(gram) || 0) + 1);
    }
    let overlap = 0;
    for (let i = 0; i < b.length - 1; i++) {
      const gram = b.slice(i, i + 2);
      const left = counts.get(gram) || 0;
      if (left > 0) {
        counts.set(gram, left - 1);
        overlap++;
      }
    }
    return (2 * overlap) / (a.length + b.length - 2);
  }

  function matchTemplateColumn(featureName, columns) {
    const target = comparableName(featureName);
    if (!target) return -1;
    let best = -1;
    let bestScore = 0;
    columns.forEach((column, index) => {
      const candidate = comparableName(column);
      if (!candidate) return;
      let score;
      if (candidate === target) score = 1;
      else if (candidate.includes(target) || target.includes(candidate)) score = 0.95;
      else score = similarity(target, candidate);
      if (score > bestScore) {
        bestScore = score;
        best = index;
      }
    });
    return bestScore >= 0.62 ? best : -1;
  }

  const UNIT_SUFFIXES = [
    [/[_\s](\$|usd|dollars?)$/i, "$", ""],
    [/[_\s](£|gbp|pounds?)$/i, "£", ""],
    [/[_\s](€|eur|euros?)$/i, "€", ""],
    [/[_\s](%|percent|pct)$/i, "", "%"],
    [/[_\s]days?$/i, "", " days"],
    [/[_\s]hours?$/i, "", " hours"],
    [/[_\s]weeks?$/i, "", " weeks"],
    [/[_\s]months?$/i, "", " months"],
    [/[_\s]years?$/i, "", " years"],
    [/[_\s]inch(es)?$/i, "", " inches"],
    [/[_\s]MP$/, "", " MP"],
    [/[_\s]GB$/, "", " GB"],
    [/[_\s]TB$/, "", " TB"],
    [/[_\s]MB$/, "", " MB"],
    [/[_\s]kg$/i, "", " kg"],
    [/[_\s]mAh$/i, "", " mAh"],
  ];

  /** Turn a column name such as "Price_$" into a label and unit text for respondents. */
  function humanLabel(name) {
    let label = cleanHeader(name);
    let prefix = "";
    let suffix = "";
    for (const [pattern, before, after] of UNIT_SUFFIXES) {
      if (pattern.test(label)) {
        prefix = before;
        suffix = after;
        label = label.replace(pattern, "");
        break;
      }
    }
    // "Battery life_Up_to_Days" reads as "Up to 5 days".
    if (/[_\s]up[_\s]to$/i.test(label)) {
      prefix = "Up to " + prefix;
      label = label.replace(/[_\s]up[_\s]to$/i, "");
    }
    label = label.replace(/_/g, " ").replace(/\s+/g, " ").trim();
    if (label) label = label.charAt(0).toUpperCase() + label.slice(1).replace(/ ([A-Z])(?=[a-z])/g, (m, c) => " " + c.toLowerCase());
    return { label: label || cleanHeader(name), prefix, suffix };
  }

  /**
   * Build the editable feature template from the specs: numeric features get
   * evenly spaced levels from Minimum/Maximum, categorical features get blank
   * slots to fill in. An existing Feature_template.csv can pre-fill the slots.
   */
  function buildTemplate(specs, templateText) {
    let header = null;
    let body = null;
    if (templateText) {
      const rows = parseCSV(templateText);
      if (rows.length) {
        header = rows[0].map(cleanHeader);
        body = rows.slice(1);
      }
    }
    return specs.map((spec) => {
      const numeric = isNumericKind(spec.kind);
      let levels = null;
      if (header) {
        const column = matchTemplateColumn(spec.name, header);
        if (column >= 0) {
          const found = [];
          for (const row of body) {
            let text;
            try {
              text = normalizeLevel(row[column], spec.kind);
            } catch (error) {
              throw new Error('Template column "' + header[column] + '": ' + error.message);
            }
            if (text !== "" && !found.includes(text)) found.push(text);
          }
          if (found.length) levels = found.slice(0, spec.levelCount);
        }
      }
      if (!levels && numeric) levels = generatedNumericLevels(spec);
      levels = levels ? levels.slice() : [];
      while (levels.length < spec.levelCount) levels.push("");
      const display = humanLabel(spec.name);
      return {
        name: spec.name,
        kind: spec.kind,
        levelCount: spec.levelCount,
        minimum: spec.minimum,
        maximum: spec.maximum,
        levels,
        label: display.label,
        prefix: numeric ? display.prefix : "",
        suffix: numeric ? display.suffix : "",
      };
    });
  }

  /**
   * Validate edited template levels. Returns {features, errors}; features have
   * clean, de-duplicated levels (numeric ones sorted ascending, as in Python).
   */
  function finalizeFeatures(templateFeatures) {
    const errors = [];
    const features = templateFeatures.map((feature) => {
      const numeric = isNumericKind(feature.kind);
      const levels = [];
      feature.levels.forEach((raw, index) => {
        let text = "";
        try {
          text = normalizeLevel(raw, feature.kind);
        } catch (error) {
          errors.push({ feature: feature.name, index, message: "must be a number" });
          return;
        }
        if (text === "") {
          errors.push({ feature: feature.name, index, message: "is empty" });
          return;
        }
        if (text.includes("|")) {
          errors.push({ feature: feature.name, index, message: 'cannot contain "|"' });
          return;
        }
        if (levels.includes(text)) {
          errors.push({ feature: feature.name, index, message: "is a duplicate" });
          return;
        }
        levels.push(text);
      });
      if (numeric) levels.sort((a, b) => Number(a) - Number(b));
      return {
        name: feature.name,
        kind: feature.kind,
        label: cleanHeader(feature.label) || feature.name,
        prefix: feature.prefix || "",
        suffix: feature.suffix || "",
        levels,
      };
    });
    return { features, errors };
  }

  function templateToCSV(templateFeatures) {
    const depth = Math.max.apply(null, templateFeatures.map((f) => f.levels.length));
    const rows = [];
    for (let i = 0; i < depth; i++) {
      rows.push(templateFeatures.map((f) => (i < f.levels.length ? f.levels[i] : "")));
    }
    return toCSV(templateFeatures.map((f) => f.name), rows);
  }

  function specsToCSV(specs) {
    const title = { continuous: "Continuous", discrete: "Discrete", categorical: "Categorical" };
    return toCSV(
      ["Features", "Features_Type", "Level Number", "Minimum", "Maximum"],
      specs.map((s) => [s.name, title[s.kind], s.levelCount, s.minimum, s.maximum])
    );
  }

  function levelsUsedToCSV(features) {
    return toCSV(
      ["Parameter Name", "Parameter Type", "Level Number", "Levels Used"],
      features.map((f) => [f.name, f.kind, f.levels.length, f.levels.join(" | ")])
    );
  }

  // ------------------------------------------------------ linear algebra ----

  /** Cholesky factor of a symmetric positive-definite matrix, or null. */
  function cholesky(a) {
    const n = a.length;
    const l = [];
    for (let i = 0; i < n; i++) l.push(new Float64Array(n));
    for (let i = 0; i < n; i++) {
      for (let j = 0; j <= i; j++) {
        let sum = a[i][j];
        for (let k = 0; k < j; k++) sum -= l[i][k] * l[j][k];
        if (i === j) {
          if (!(sum > 1e-12)) return null;
          l[i][i] = Math.sqrt(sum);
        } else l[i][j] = sum / l[j][j];
      }
    }
    return l;
  }

  function logDetFromCholesky(l) {
    let total = 0;
    for (let i = 0; i < l.length; i++) total += Math.log(l[i][i]);
    return 2 * total;
  }

  /** Inverse of a symmetric positive-definite matrix, or null if singular. */
  function invertSPD(a) {
    const n = a.length;
    const l = cholesky(a);
    if (!l) return null;
    const inverse = [];
    for (let column = 0; column < n; column++) {
      const y = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        let sum = i === column ? 1 : 0;
        for (let k = 0; k < i; k++) sum -= l[i][k] * y[k];
        y[i] = sum / l[i][i];
      }
      const x = new Float64Array(n);
      for (let i = n - 1; i >= 0; i--) {
        let sum = y[i];
        for (let k = i + 1; k < n; k++) sum -= l[k][i] * x[k];
        x[i] = sum / l[i][i];
      }
      inverse.push(x);
    }
    // inverse[column][row] == inverse[row][column] by symmetry.
    return inverse;
  }

  function gram(rows, p) {
    const m = [];
    for (let i = 0; i < p; i++) m.push(new Float64Array(p));
    for (const x of rows) {
      for (let i = 0; i < p; i++) {
        const xi = x[i];
        if (xi === 0) continue;
        for (let j = 0; j <= i; j++) m[i][j] += xi * x[j];
      }
    }
    for (let i = 0; i < p; i++) for (let j = 0; j < i; j++) m[j][i] = m[i][j];
    return m;
  }

  // ------------------------------------------------- special functions ----

  function logGamma(x) {
    const c = [
      76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155,
      0.1208650973866179e-2, -0.5395239384953e-5,
    ];
    let y = x;
    let tmp = x + 5.5;
    tmp -= (x + 0.5) * Math.log(tmp);
    let series = 1.000000000190015;
    for (let j = 0; j < 6; j++) series += c[j] / ++y;
    return -tmp + Math.log((2.5066282746310005 * series) / x);
  }

  /** Regularized upper incomplete gamma function Q(a, x). */
  function gammaQ(a, x) {
    if (!(x > 0)) return 1;
    if (x < a + 1) {
      let ap = a;
      let sum = 1 / a;
      let term = sum;
      for (let n = 0; n < 1000; n++) {
        ap += 1;
        term *= x / ap;
        sum += term;
        if (Math.abs(term) < Math.abs(sum) * 1e-16) break;
      }
      return 1 - sum * Math.exp(-x + a * Math.log(x) - logGamma(a));
    }
    const tiny = 1e-300;
    let b = x + 1 - a;
    let c = 1 / tiny;
    let d = 1 / b;
    let h = d;
    for (let i = 1; i < 1000; i++) {
      const an = -i * (i - a);
      b += 2;
      d = an * d + b;
      if (Math.abs(d) < tiny) d = tiny;
      c = b + an / c;
      if (Math.abs(c) < tiny) c = tiny;
      d = 1 / d;
      const delta = d * c;
      h *= delta;
      if (Math.abs(delta - 1) < 1e-16) break;
    }
    return Math.exp(-x + a * Math.log(x) - logGamma(a)) * h;
  }

  function chi2SF(x, df) {
    if (!(df > 0) || !isFinite(x)) return NaN;
    return x <= 0 ? 1 : gammaQ(df / 2, x / 2);
  }

  function normalTwoSidedP(z) {
    return isFinite(z) ? gammaQ(0.5, (z * z) / 2) : NaN;
  }

  /** Inverse standard normal CDF (Acklam's algorithm plus one Newton step). */
  function normalQuantile(p) {
    const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
    const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
    const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
    const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
    let x;
    if (p < 0.02425) {
      const q = Math.sqrt(-2 * Math.log(p));
      x = (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
        ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
    } else if (p <= 1 - 0.02425) {
      const q = p - 0.5;
      const r = q * q;
      x = ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) /
        (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
    } else {
      const q = Math.sqrt(-2 * Math.log(1 - p));
      x = -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
        ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
    }
    // One Newton refinement using the exact tail probability.
    const tail = 0.5 * gammaQ(0.5, (x * x) / 2);
    const cdf = x < 0 ? tail : 1 - tail;
    const pdf = Math.exp((-x * x) / 2) / Math.sqrt(2 * Math.PI);
    if (pdf > 0) x -= (cdf - p) / pdf;
    return x;
  }

  // ------------------------------------------------------------- design ----

  function mulberry32(seed) {
    let state = seed >>> 0;
    return function () {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function fullFactorialSize(features) {
    return features.reduce((product, f) => product * f.levels.length, 1);
  }

  function modelTermCount(features) {
    return 1 + features.reduce((sum, f) => sum + f.levels.length - 1, 0);
  }

  /** Mixed-radix decode: candidate number -> level index per feature. */
  function decodeCandidate(index, features) {
    const tuple = new Array(features.length);
    for (let f = features.length - 1; f >= 0; f--) {
      const k = features[f].levels.length;
      tuple[f] = index % k;
      index = Math.floor(index / k);
    }
    return tuple;
  }

  /** Effect-coded main-effects row: intercept + (k - 1) columns per feature. */
  function effectRow(tuple, features, p) {
    const x = new Float64Array(p);
    x[0] = 1;
    let offset = 1;
    for (let f = 0; f < features.length; f++) {
      const k = features[f].levels.length;
      const level = tuple[f];
      if (level === k - 1) for (let j = 0; j < k - 1; j++) x[offset + j] = -1;
      else x[offset + level] = 1;
      offset += k - 1;
    }
    return x;
  }

  function gcd(a, b) {
    while (b) {
      const t = a % b;
      a = b;
      b = t;
    }
    return a;
  }

  /** Same default as the Python script: balanced and at least 2x the model terms. */
  function defaultRunCount(features) {
    const nCandidates = fullFactorialSize(features);
    const nTerms = modelTermCount(features);
    const minimumRuns = Math.min(nCandidates, Math.max(2 * nTerms, nTerms + 4));
    let lcm = 1;
    for (const f of features) lcm = (lcm * f.levels.length) / gcd(lcm, f.levels.length);
    const balanced = Math.ceil(minimumRuns / lcm) * lcm;
    const practicalLimit = Math.ceil(minimumRuns * 1.5);
    return balanced <= nCandidates && balanced <= practicalLimit ? balanced : minimumRuns;
  }

  function logDetOfRows(rows, p) {
    const l = cholesky(gram(rows, p));
    return l ? logDetFromCholesky(l) : -Infinity;
  }

  /**
   * Select a D-optimal main-effects fraction of the full factorial.
   * Random starts followed by Fedorov best-exchange, as in the Python script.
   * Returns {design: [{run_id, levels: [text per feature]}], info}.
   */
  function generateDesign(features, options) {
    options = options || {};
    const seed = options.seed === undefined ? 42 : options.seed;
    const starts = options.starts || 200;
    const maxIter = options.maxIter || 300;
    const maxCandidates = options.maxCandidates || 8000;

    const nFull = fullFactorialSize(features);
    if (!(nFull <= 1e9)) {
      throw new Error("These features give more than a billion possible profiles. Use fewer features or levels.");
    }
    const p = modelTermCount(features);
    const nRuns = options.runs === undefined || options.runs === null ? defaultRunCount(features) : options.runs;
    if (!Number.isInteger(nRuns) || nRuns < 1) throw new Error("Number of profiles must be a whole number.");
    if (nRuns > nFull) {
      throw new Error("Number of profiles cannot be larger than the " + nFull + " possible profiles.");
    }
    if (nRuns < p) {
      throw new Error("At least " + p + " profiles are needed to estimate every feature level.");
    }

    const rng = mulberry32(seed);
    const randomInt = (n) => Math.floor(rng() * n);

    // Candidate set: the full factorial, or a random sample of it when huge.
    let candidateIds;
    if (nFull <= maxCandidates) {
      candidateIds = Array.from({ length: nFull }, (_, i) => i);
    } else {
      const chosen = new Set();
      while (chosen.size < maxCandidates) chosen.add(randomInt(nFull));
      candidateIds = Array.from(chosen).sort((a, b) => a - b);
    }
    const tuples = candidateIds.map((id) => decodeCandidate(id, features));
    const x = tuples.map((tuple) => effectRow(tuple, features, p));
    const n = x.length;
    const sampled = nFull > maxCandidates;

    let selected;
    if (nRuns === n) {
      selected = Array.from({ length: n }, (_, i) => i);
    } else {
      // Several restarts; each takes the best of a batch of random subsets and
      // then applies Fedorov exchange (the single best swap, repeated until
      // nothing improves). The most informative result wins.
      // The number of restarts is sized to the problem so large designs stay fast.
      const workPerRestart = nRuns * n * p * (nRuns + p);
      const restarts = options.restarts || Math.max(2, Math.min(40, Math.round(1.5e9 / workPerRestart)));
      const startsPerRestart = Math.max(1, Math.ceil(starts / restarts));
      const pool = Array.from({ length: n }, (_, i) => i);
      const v = new Float64Array(n * p);
      const d = new Float64Array(n);
      let overallScore = -Infinity;
      for (let restart = 0; restart < restarts; restart++) {
        let current = null;
        let startScore = -Infinity;
        for (let s = 0; s < startsPerRestart; s++) {
          for (let i = 0; i < nRuns; i++) {
            const j = i + randomInt(n - i);
            const swap = pool[i];
            pool[i] = pool[j];
            pool[j] = swap;
          }
          const trial = pool.slice(0, nRuns);
          const score = logDetOfRows(trial.map((i) => x[i]), p);
          if (score > startScore) {
            startScore = score;
            current = trial;
          }
        }
        if (!current || !isFinite(startScore)) continue;

        const inDesign = new Uint8Array(n);
        for (const i of current) inDesign[i] = 1;
        for (let iteration = 0; iteration < maxIter; iteration++) {
          const inverse = invertSPD(gram(current.map((i) => x[i]), p));
          if (!inverse) break;
          for (let c = 0; c < n; c++) {
            const xc = x[c];
            let quad = 0;
            for (let i = 0; i < p; i++) {
              const row = inverse[i];
              let sum = 0;
              for (let j = 0; j < p; j++) sum += row[j] * xc[j];
              v[c * p + i] = sum;
              quad += sum * xc[i];
            }
            d[c] = quad;
          }
          // det(new) / det(old) for swapping design row `out` with candidate c.
          let bestRatio = 1 + 1e-9;
          let bestPosition = -1;
          let bestCandidate = -1;
          for (let position = 0; position < nRuns; position++) {
            const xOut = x[current[position]];
            const dOut = d[current[position]];
            for (let c = 0; c < n; c++) {
              if (inDesign[c]) continue;
              let cross = 0;
              const base = c * p;
              for (let i = 0; i < p; i++) cross += v[base + i] * xOut[i];
              const ratio = (1 + d[c]) * (1 - dOut) + cross * cross;
              if (ratio > bestRatio) {
                bestRatio = ratio;
                bestPosition = position;
                bestCandidate = c;
              }
            }
          }
          if (bestPosition < 0) break;
          inDesign[current[bestPosition]] = 0;
          inDesign[bestCandidate] = 1;
          current[bestPosition] = bestCandidate;
        }
        const score = logDetOfRows(current.map((i) => x[i]), p);
        if (score > overallScore) {
          overallScore = score;
          selected = current;
        }
      }
      if (!selected) {
        throw new Error("Could not find a usable design. Increase the number of profiles.");
      }
    }

    const logDet = logDetOfRows(selected.map((i) => x[i]), p);
    const design = selected.map((candidate, index) => ({
      run_id: index + 1,
      levels: tuples[candidate].map((level, f) => features[f].levels[level]),
    }));
    return {
      design,
      info: {
        fullFactorial: nFull,
        terms: p,
        runs: design.length,
        logDet,
        sampledCandidates: sampled ? n : null,
      },
    };
  }

  function designLogDet(features, design) {
    const p = modelTermCount(features);
    const rows = design.map((run) =>
      effectRow(run.levels.map((level, f) => features[f].levels.indexOf(level)), features, p)
    );
    return logDetOfRows(rows, p);
  }

  /** How often each level appears in the design. */
  function designBalance(features, design) {
    return features.map((feature, f) => ({
      name: feature.name,
      counts: feature.levels.map((level) => design.filter((run) => run.levels[f] === level).length),
    }));
  }

  function designToCSV(features, design) {
    return toCSV(
      ["run_id"].concat(features.map((f) => f.name)),
      design.map((run) => [run.run_id].concat(run.levels))
    );
  }

  /** Read a fractional_factorial_design.csv produced earlier (by this app or the Python script). */
  function parseDesign(text, features) {
    const rows = parseCSV(text);
    if (rows.length < 2) throw new Error("The design file has no profile rows.");
    const header = rows[0].map(cleanHeader);
    const runColumn = header.indexOf("run_id");
    if (runColumn < 0) throw new Error('The design file needs a "run_id" column.');
    const columns = features.map((feature) => {
      const index = header.indexOf(feature.name);
      if (index < 0) throw new Error('The design file has no column for "' + feature.name + '".');
      return index;
    });
    const seen = new Set();
    return rows.slice(1).map((row) => {
      const runId = Number(cleanHeader(row[runColumn]));
      if (!Number.isInteger(runId)) throw new Error("run_id values must be whole numbers.");
      if (seen.has(runId)) throw new Error("run_id " + runId + " appears more than once.");
      seen.add(runId);
      const levels = features.map((feature, f) => {
        const level = normalizeLevel(row[columns[f]], feature.kind);
        if (!feature.levels.includes(level)) {
          throw new Error(
            'Design value "' + level + '" for "' + feature.name + '" is not one of its levels (' +
              feature.levels.join(", ") + ")."
          );
        }
        return level;
      });
      return { run_id: runId, levels };
    });
  }

  /** Split the design into questions of `size` profiles, in run_id order. */
  function buildQuestions(design, size) {
    const questions = [];
    for (let i = 0; i < design.length; i += size) questions.push(design.slice(i, i + size));
    return questions;
  }

  // ---------------------------------------------------------- responses ----

  /**
   * Convert stored survey answers into the wide Survey_response.csv layout.
   * Each answer list holds the chosen run_id per question (0 = none of these).
   */
  function answersToWide(design, answerSets) {
    const runIds = design.map((run) => run.run_id);
    const rows = answerSets.map((answers, index) => {
      const chosen = new Set((answers || []).map(Number).filter((id) => id > 0));
      return { participant: String(index + 1), values: runIds.map((id) => (chosen.has(id) ? 1 : 0)) };
    });
    return { runIds, rows };
  }

  function wideToCSV(wide) {
    return toCSV(
      ["Participant_ID"].concat(wide.runIds.map((id) => "run_id_" + id)),
      wide.rows.map((row) => [row.participant].concat(row.values))
    );
  }

  /** Parse a Survey_response.csv (one row per participant, run_id_N columns of 0/1). */
  function parseResponses(text) {
    const rows = parseCSV(text);
    if (rows.length < 2) throw new Error("The response file has no participant rows.");
    const header = rows[0].map(cleanHeader);
    const runColumns = [];
    header.forEach((column, index) => {
      const match = /^run_id_(\d+)$/.exec(column);
      if (match) runColumns.push({ index, runId: Number(match[1]) });
    });
    if (!runColumns.length) {
      throw new Error("The response file needs columns named run_id_1, run_id_2, ...");
    }
    runColumns.sort((a, b) => a.runId - b.runId);
    const aliases = ["Participant_ID", "participant_id", "Participant", "Respondent_ID"];
    let participantColumn = header.findIndex((column) => aliases.includes(column));
    if (participantColumn < 0) participantColumn = 0;
    const participantIsRun = runColumns.some((c) => c.index === participantColumn);
    const out = rows.slice(1).map((row, r) => ({
      participant: participantIsRun ? String(r + 1) : cleanHeader(row[participantColumn]),
      values: runColumns.map((column) => {
        const text = cleanHeader(row[column.index]);
        const number = Number(text);
        if (text === "" || (number !== 0 && number !== 1)) {
          throw new Error(
            "Responses must be 0 or 1. Row " + (r + 2) + ", column " + header[column.index] +
              ' has "' + text + '".'
          );
        }
        return number;
      }),
    }));
    return { runIds: runColumns.map((c) => c.runId), rows: out };
  }

  // ----------------------------------------------------------- analysis ----

  function safeName(value) {
    const text = String(value).trim().replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
    return text || "value";
  }

  function indicatorName(feature, level) {
    return safeName(feature) + "__" + safeName(level);
  }

  function compareParticipants(a, b) {
    const na = Number(a);
    const nb = Number(b);
    if (a !== "" && b !== "" && isFinite(na) && isFinite(nb)) return na - nb;
    return a < b ? -1 : a > b ? 1 : 0;
  }

  /**
   * Fit the binary-logit conjoint model and build every output table.
   * features: [{name, kind, levels}], design: [{run_id, levels}],
   * wide: {runIds, rows: [{participant, values}]}.
   */
  function analyze(features, design, wide, options) {
    options = options || {};
    const alpha = options.alpha === undefined ? 0.05 : options.alpha;
    const topN = options.topN || 10;
    const warnings = [];

    const designByRun = new Map(design.map((run) => [run.run_id, run]));
    const missingRuns = wide.runIds.filter((id) => !designByRun.has(id));
    if (missingRuns.length) {
      throw new Error("Responses refer to run_id values that are not in the design: " + missingRuns.join(", "));
    }
    if (!wide.rows.length) throw new Error("There are no responses to analyze yet.");

    // Long dataset, sorted by participant then run_id (as the Python does).
    const participants = wide.rows.slice().sort((a, b) => compareParticipants(a.participant, b.participant));
    const runOrder = wide.runIds
      .map((id, index) => ({ id, index }))
      .sort((a, b) => a.id - b.id);
    const long = [];
    const groupIndex = new Map();
    for (const row of participants) {
      if (!groupIndex.has(row.participant)) groupIndex.set(row.participant, groupIndex.size);
      for (const run of runOrder) {
        long.push({
          participant: row.participant,
          group: groupIndex.get(row.participant),
          run_id: run.id,
          outcome: row.values[run.index],
          levels: designByRun.get(run.id).levels,
        });
      }
    }
    const nObs = long.length;
    const nGroups = groupIndex.size;

    // Dummy coding with the first level of each feature as the reference.
    const terms = [];
    features.forEach((feature, f) => {
      feature.levels.forEach((level, l) => {
        if (l > 0) terms.push({ f, l, column: indicatorName(feature.name, level) });
      });
    });
    const k = terms.length + 1;
    const rowFor = (levels) => {
      const row = new Float64Array(k);
      row[0] = 1;
      terms.forEach((term, t) => {
        if (levels[term.f] === features[term.f].levels[term.l]) row[t + 1] = 1;
      });
      return row;
    };
    // Respondent-clustered standard errors are only meaningful with more
    // respondents than model terms, so wait for a sensible minimum.
    const minimumRespondents = Math.max(10, k + 2);
    if (nGroups < minimumRespondents && !options.allowFewRespondents) {
      const error = new Error(
        "Results need at least " + minimumRespondents + " respondents so that every feature level can be " +
          "measured. There " + (nGroups === 1 ? "is 1" : "are " + nGroups) + " so far."
      );
      error.code = "TOO_FEW_RESPONDENTS";
      error.minimumRespondents = minimumRespondents;
      throw error;
    }
    const X = long.map((obs) => rowFor(obs.levels));
    const y = long.map((obs) => obs.outcome);
    const positives = y.reduce((sum, value) => sum + value, 0);
    if (positives === 0 || positives === nObs) {
      throw new Error(
        "Every answer is the same (" + (positives === 0 ? "nothing was ever chosen" : "everything was chosen") +
          "), so there is nothing to model yet. Collect more responses."
      );
    }
    if (nObs <= k) {
      throw new Error("Not enough responses yet to estimate " + (k - 1) + " feature-level effects.");
    }

    // Newton-Raphson for the logistic regression.
    const beta = new Float64Array(k);
    const mean = positives / nObs;
    beta[0] = Math.log(mean / (1 - mean));
    let hessianInverse = null;
    let converged = false;
    const mu = new Float64Array(nObs);
    for (let iteration = 0; iteration < 100; iteration++) {
      const hessian = [];
      for (let i = 0; i < k; i++) hessian.push(new Float64Array(k));
      const gradient = new Float64Array(k);
      for (let r = 0; r < nObs; r++) {
        const x = X[r];
        let eta = 0;
        for (let i = 0; i < k; i++) eta += x[i] * beta[i];
        const m = 1 / (1 + Math.exp(-eta));
        mu[r] = m;
        const w = m * (1 - m);
        const residual = y[r] - m;
        for (let i = 0; i < k; i++) {
          const xi = x[i];
          if (xi === 0) continue;
          gradient[i] += xi * residual;
          for (let j = 0; j <= i; j++) hessian[i][j] += w * xi * x[j];
        }
      }
      for (let i = 0; i < k; i++) for (let j = 0; j < i; j++) hessian[j][i] = hessian[i][j];
      hessianInverse = invertSPD(hessian);
      if (!hessianInverse) {
        throw new Error(
          "There are not enough responses yet to measure every feature level. " +
            "Collect more responses and check again."
        );
      }
      let maxStep = 0;
      for (let i = 0; i < k; i++) {
        let step = 0;
        for (let j = 0; j < k; j++) step += hessianInverse[i][j] * gradient[j];
        beta[i] += step;
        maxStep = Math.max(maxStep, Math.abs(step));
      }
      if (maxStep < 1e-10) {
        converged = true;
        break;
      }
      if (maxStep > 1e6 || !isFinite(maxStep)) break;
    }
    if (!converged || Array.from(beta).some((b) => Math.abs(b) > 15)) {
      warnings.push(
        "The model did not settle on stable estimates. This usually means there are too few responses; " +
          "treat these results as provisional."
      );
    }

    // Final fitted values, log-likelihood and information matrix.
    let logLikelihood = 0;
    const information = [];
    for (let i = 0; i < k; i++) information.push(new Float64Array(k));
    for (let r = 0; r < nObs; r++) {
      const x = X[r];
      let eta = 0;
      for (let i = 0; i < k; i++) eta += x[i] * beta[i];
      const m = 1 / (1 + Math.exp(-eta));
      mu[r] = m;
      logLikelihood += y[r] ? Math.log(m) : Math.log(1 - m);
      const w = m * (1 - m);
      for (let i = 0; i < k; i++) {
        const xi = x[i];
        if (xi === 0) continue;
        for (let j = 0; j <= i; j++) information[i][j] += w * xi * x[j];
      }
    }
    for (let i = 0; i < k; i++) for (let j = 0; j < i; j++) information[j][i] = information[i][j];
    const bread = invertSPD(information) || hessianInverse;

    // Participant-clustered sandwich covariance (statsmodels cov_type="cluster").
    let covariance = bread.map((row) => Array.from(row));
    let clustered = false;
    if (options.clusterSE !== false && nGroups > 1) {
      const scores = [];
      for (let g = 0; g < nGroups; g++) scores.push(new Float64Array(k));
      for (let r = 0; r < nObs; r++) {
        const residual = y[r] - mu[r];
        const target = scores[long[r].group];
        const x = X[r];
        for (let i = 0; i < k; i++) target[i] += x[i] * residual;
      }
      const meat = gram(scores, k);
      const correction = (nGroups / (nGroups - 1)) * ((nObs - 1) / (nObs - k));
      const left = [];
      for (let i = 0; i < k; i++) {
        const row = new Float64Array(k);
        for (let j = 0; j < k; j++) {
          let sum = 0;
          for (let l = 0; l < k; l++) sum += bread[i][l] * meat[l][j];
          row[j] = sum;
        }
        left.push(row);
      }
      covariance = [];
      for (let i = 0; i < k; i++) {
        const row = new Array(k);
        for (let j = 0; j < k; j++) {
          let sum = 0;
          for (let l = 0; l < k; l++) sum += left[i][l] * bread[l][j];
          row[j] = sum * correction;
        }
        covariance.push(row);
      }
      clustered = true;
    } else if (options.clusterSE !== false) {
      warnings.push("Only one participant so far, so standard errors are not adjusted for repeated answers.");
    }

    // Model metrics.
    const nullLogLikelihood = positives * Math.log(mean) + (nObs - positives) * Math.log(1 - mean);
    const lrStat = 2 * (logLikelihood - nullLogLikelihood);
    const dfModel = k - 1;
    const metrics = {
      n_observations: nObs,
      n_participants: nGroups,
      n_profiles: wide.runIds.length,
      n_features: features.length,
      positive_outcomes: positives,
      positive_rate: mean,
      log_likelihood: logLikelihood,
      null_log_likelihood: nullLogLikelihood,
      likelihood_ratio_chi_square: lrStat,
      likelihood_ratio_df: dfModel,
      likelihood_ratio_p_value: chi2SF(lrStat, dfModel),
      mcfadden_pseudo_r2: 1 - logLikelihood / nullLogLikelihood,
      aic: -2 * logLikelihood + 2 * k,
      bic: -2 * logLikelihood + k * Math.log(nObs),
    };

    // Coefficient table (one row per feature level; reference rows are zero).
    const zCritical = normalQuantile(1 - alpha / 2);
    const coefficients = [];
    features.forEach((feature, f) => {
      feature.levels.forEach((level, l) => {
        const isReference = l === 0;
        const row = {
          feature: feature.name,
          level,
          reference_level: feature.levels[0],
          is_reference: isReference,
          coefficient: 0,
          std_error: NaN,
          z_value: NaN,
          p_value: NaN,
          odds_ratio: 1,
          ci_lower: NaN,
          ci_upper: NaN,
          odds_ratio_ci_lower: NaN,
          odds_ratio_ci_upper: NaN,
          significant: false,
        };
        if (!isReference) {
          const index = 1 + terms.findIndex((term) => term.f === f && term.l === l);
          const b = beta[index];
          const se = Math.sqrt(covariance[index][index]);
          row.coefficient = b;
          row.std_error = se;
          row.z_value = b / se;
          row.p_value = normalTwoSidedP(row.z_value);
          row.odds_ratio = Math.exp(b);
          row.ci_lower = b - zCritical * se;
          row.ci_upper = b + zCritical * se;
          row.odds_ratio_ci_lower = Math.exp(row.ci_lower);
          row.odds_ratio_ci_upper = Math.exp(row.ci_upper);
          row.significant = row.p_value < alpha;
        }
        coefficients.push(row);
      });
    });

    // Joint Wald test per feature.
    const featureSignificance = features
      .map((feature, f) => {
        const indices = [];
        terms.forEach((term, t) => {
          if (term.f === f) indices.push(t + 1);
        });
        const sub = indices.map((i) => indices.map((j) => covariance[i][j]));
        const inverse = invertSPD(sub);
        let chiSquare = NaN;
        if (inverse) {
          chiSquare = 0;
          for (let i = 0; i < indices.length; i++) {
            for (let j = 0; j < indices.length; j++) {
              chiSquare += beta[indices[i]] * inverse[i][j] * beta[indices[j]];
            }
          }
        }
        const pValue = chi2SF(chiSquare, indices.length);
        return {
          feature: feature.name,
          reference_level: feature.levels[0],
          degrees_of_freedom: indices.length,
          wald_chi_square: chiSquare,
          p_value: pValue,
          significant: pValue < alpha,
        };
      })
      .sort((a, b) => (isNaN(a.p_value) ? 1 : isNaN(b.p_value) ? -1 : a.p_value - b.p_value));

    // Predicted probability for feature-level combinations.
    const coefficientOf = features.map((feature, f) =>
      feature.levels.map((level, l) => {
        if (l === 0) return 0;
        return beta[1 + terms.findIndex((term) => term.f === f && term.l === l)];
      })
    );
    const nFull = fullFactorialSize(features);
    const combinations = [];
    const predict = (tuple) => {
      let eta = beta[0];
      for (let f = 0; f < features.length; f++) eta += coefficientOf[f][tuple[f]];
      const probability = 1 / (1 + Math.exp(-eta));
      return {
        levels: tuple.map((level, f) => features[f].levels[level]),
        predicted_probability: probability,
        predicted_odds: probability / (1 - probability),
      };
    };
    let allCombinations = true;
    if (nFull <= 250000) {
      for (let i = 0; i < nFull; i++) combinations.push(predict(decodeCandidate(i, features)));
      combinations.sort((a, b) => b.predicted_probability - a.predicted_probability);
    } else {
      // Additive model: the best combination takes the best level of every feature.
      allCombinations = false;
      combinations.push(
        predict(coefficientOf.map((values) => values.indexOf(Math.max.apply(null, values))))
      );
    }

    // Attribute importance: how far each feature can move the outcome (range of
    // its level effects), as a share of the total across features.
    const ranges = features.map((feature, f) => Math.max.apply(null, coefficientOf[f]) - Math.min.apply(null, coefficientOf[f]));
    const totalRange = ranges.reduce((sum, value) => sum + value, 0);
    const importance = features
      .map((feature, f) => {
        const values = coefficientOf[f];
        return {
          feature: feature.name,
          effect_range: ranges[f],
          importance: totalRange > 0 ? ranges[f] / totalRange : 0,
          importance_percent: totalRange > 0 ? (100 * ranges[f]) / totalRange : 0,
          most_preferred_level: feature.levels[values.indexOf(Math.max.apply(null, values))],
          least_preferred_level: feature.levels[values.indexOf(Math.min.apply(null, values))],
        };
      })
      .sort((a, b) => b.importance - a.importance);

    return {
      features,
      design,
      alpha,
      topN,
      importance,
      warnings,
      clustered,
      metrics,
      coefficients,
      featureSignificance,
      combinations,
      allCombinations,
      best: combinations[0],
      intercept: beta[0],
      long,
      terms,
    };
  }

  /** Every output file the Python workflow writes, as {filename: csv text}. */
  function resultFiles(result, wide) {
    const features = result.features;
    const names = features.map((f) => f.name);
    const files = {};
    if (wide) files["Survey_response.csv"] = wideToCSV(wide);
    files["conjoint_model_dataset.csv"] = toCSV(
      ["Participant_ID", "outcome", "run_id"].concat(names),
      result.long.map((o) => [o.participant, o.outcome, o.run_id].concat(o.levels))
    );
    const indicators = [];
    features.forEach((feature, f) =>
      feature.levels.forEach((level) => indicators.push({ f, level, column: indicatorName(feature.name, level) }))
    );
    files["conjoint_encoded_dataset.csv"] = toCSV(
      ["Participant_ID", "outcome", "run_id"].concat(names, indicators.map((i) => i.column)),
      result.long.map((o) =>
        [o.participant, o.outcome, o.run_id].concat(
          o.levels,
          indicators.map((i) => (o.levels[i.f] === i.level ? 1 : 0))
        )
      )
    );
    const metricKeys = Object.keys(result.metrics);
    files["conjoint_model_metrics.csv"] = toCSV(metricKeys, [metricKeys.map((key) => result.metrics[key])]);
    const coefficientKeys = Object.keys(result.coefficients[0]);
    const coefficientRows = (rows) => rows.map((row) => coefficientKeys.map((key) => row[key]));
    files["conjoint_coefficients.csv"] = toCSV(coefficientKeys, coefficientRows(result.coefficients));
    files["conjoint_significant_levels.csv"] = toCSV(
      coefficientKeys,
      coefficientRows(result.coefficients.filter((row) => row.significant))
    );
    const significanceKeys = Object.keys(result.featureSignificance[0]);
    const significanceRows = (rows) => rows.map((row) => significanceKeys.map((key) => row[key]));
    files["conjoint_feature_significance.csv"] = toCSV(significanceKeys, significanceRows(result.featureSignificance));
    files["conjoint_significant_features.csv"] = toCSV(
      significanceKeys,
      significanceRows(result.featureSignificance.filter((row) => row.significant))
    );
    const combinationHeader = names.concat(["predicted_probability", "predicted_odds"]);
    const combinationRows = (rows) =>
      rows.map((row) => row.levels.concat([row.predicted_probability, row.predicted_odds]));
    files["conjoint_best_combination.csv"] = toCSV(combinationHeader, combinationRows([result.best]));
    files["conjoint_top_combinations.csv"] = toCSV(
      combinationHeader,
      combinationRows(result.combinations.slice(0, result.topN))
    );
    const importanceKeys = Object.keys(result.importance[0]);
    files["conjoint_attribute_importance.csv"] = toCSV(
      importanceKeys,
      result.importance.map((row) => importanceKeys.map((key) => row[key]))
    );
    files["conjoint_optimum_combination_long.csv"] = toCSV(
      ["feature", "optimum_level", "predicted_probability_for_combination", "predicted_odds_for_combination"],
      names.map((name, f) => [name, result.best.levels[f], result.best.predicted_probability, result.best.predicted_odds])
    );
    return files;
  }

  // ------------------------------------------------- willingness to pay ----

  /** Number features that look like a price: a currency sign, or price/fee/cost in the name. */
  function priceFeatures(features) {
    return features.filter(
      (feature) =>
        isNumericKind(feature.kind) &&
        feature.levels.length >= 2 &&
        (/[$£€]/.test((feature.prefix || "") + (feature.suffix || "") + feature.name) ||
          /price|fee|cost|tariff|charge/i.test(feature.name + " " + (feature.label || "")))
    );
  }

  /**
   * Approximate willingness to pay. A straight line is fitted through the price
   * feature's level effects to get the effect of one currency unit; each other
   * level's effect is then divided by it. Returns {ok, reason, slope, rows}.
   */
  function willingnessToPay(result, priceFeatureName) {
    const price = result.features.find((feature) => feature.name === priceFeatureName);
    if (!price || !isNumericKind(price.kind)) return { ok: false, reason: "Choose a number feature that holds the price.", rows: [] };
    const points = result.coefficients
      .filter((row) => row.feature === price.name)
      .map((row) => ({ x: Number(row.level), y: row.coefficient }));
    const n = points.length;
    const meanX = points.reduce((sum, p) => sum + p.x, 0) / n;
    const meanY = points.reduce((sum, p) => sum + p.y, 0) / n;
    let sxx = 0;
    let sxy = 0;
    points.forEach((p) => {
      sxx += (p.x - meanX) * (p.x - meanX);
      sxy += (p.x - meanX) * (p.y - meanY);
    });
    const slope = sxx > 0 ? sxy / sxx : 0;
    if (!(slope < 0)) {
      return {
        ok: false,
        slope,
        reason:
          "In these responses a higher price did not lower the chance of being chosen, so willingness to pay cannot be worked out. " +
          "This usually means more responses are needed, or that this feature is not really the price.",
        rows: [],
      };
    }
    const perUnit = -slope;
    const rows = result.coefficients
      .filter((row) => row.feature !== price.name)
      .map((row) => ({
        feature: row.feature,
        level: row.level,
        reference_level: row.reference_level,
        is_reference: row.is_reference,
        coefficient: row.coefficient,
        willingness_to_pay: row.coefficient / perUnit,
        willingness_to_pay_ci_lower: row.is_reference ? NaN : row.ci_lower / perUnit,
        willingness_to_pay_ci_upper: row.is_reference ? NaN : row.ci_upper / perUnit,
        significant: row.significant,
        price_feature: price.name,
      }));
    return { ok: true, reason: "", slope, priceFeature: price.name, rows };
  }

  function willingnessToPayCSV(wtp) {
    const keys = [
      "feature", "level", "reference_level", "is_reference", "coefficient", "willingness_to_pay",
      "willingness_to_pay_ci_lower", "willingness_to_pay_ci_upper", "significant", "price_feature",
    ];
    return toCSV(keys, wtp.rows.map((row) => keys.map((key) => row[key])));
  }

  // ---------------------------------------------------------- scenarios ----

  const SCENARIO_LABEL_COLUMNS = ["Phone Model", "Model", "Scenario", "Scenario Name", "Product", "Name"];

  /**
   * Read a Forecasting_Model_Spec.csv: one row per product scenario, one column
   * per feature, plus an optional name column. Returns [{label, values}].
   */
  function parseScenarios(text, features) {
    const rows = parseCSV(text);
    if (rows.length < 2) throw new Error("The scenario file has no scenario rows.");
    const header = rows[0].map(cleanHeader);
    const columns = features.map((feature) => {
      const index = header.indexOf(feature.name);
      if (index < 0) throw new Error('The scenario file is missing a column for "' + feature.name + '".');
      return index;
    });
    const labelColumn = header.findIndex((column) => SCENARIO_LABEL_COLUMNS.includes(column));
    return rows.slice(1).map((row) => {
      const values = {};
      features.forEach((feature, f) => {
        values[feature.name] = cleanHeader(row[columns[f]]);
      });
      return { label: labelColumn >= 0 ? cleanHeader(row[labelColumn]) : "", values };
    });
  }

  function scenariosToCSV(features, scenarios) {
    return toCSV(
      ["Scenario"].concat(features.map((f) => f.name)),
      scenarios.map((scenario) => [scenario.label || ""].concat(features.map((f) => scenario.values[f.name] || "")))
    );
  }

  function isClose(a, b) {
    return Math.abs(a - b) <= 1e-8 + 1e-5 * Math.abs(b);
  }

  function describeWeights(weights) {
    if (weights.length === 1) return weights[0].level;
    return weights.map((w) => w.level + " (" + w.weight.toFixed(3) + ")").join(" | ");
  }

  /**
   * How one scenario value enters the model. Listed levels are used as they are.
   * A number between two listed levels is interpolated between their effects; a
   * number outside the listed range uses the nearest level. Categories must be
   * ones the model has seen.
   */
  function scenarioValueWeights(value, feature) {
    const original = cleanHeader(value);
    const called = feature.label || feature.name;
    if (original === "") throw new Error("Missing value for " + called + ".");

    if (isNumericKind(feature.kind)) {
      const number = Number(original);
      if (!isFinite(number)) throw new Error(called + ' needs a number, found "' + original + '".');
      const shown = String(Number.isInteger(number) ? number : Math.round(number * 1e6) / 1e6);
      const pairs = feature.levels.map((level) => ({ value: Number(level), level })).sort((a, b) => a.value - b.value);
      for (const pair of pairs) {
        if (isClose(number, pair.value)) {
          return { shown, weights: [{ level: pair.level, weight: 1 }], handling: "exact listed numeric value", note: "" };
        }
      }
      const lowest = pairs[0];
      const highest = pairs[pairs.length - 1];
      if (number < lowest.value) {
        return {
          shown,
          weights: [{ level: lowest.level, weight: 1 }],
          handling: "nearest boundary numeric value",
          note: feature.name + ": " + original + " is below the listed range; " + lowest.level + " used for prediction",
        };
      }
      if (number > highest.value) {
        return {
          shown,
          weights: [{ level: highest.level, weight: 1 }],
          handling: "nearest boundary numeric value",
          note: feature.name + ": " + original + " is above the listed range; " + highest.level + " used for prediction",
        };
      }
      for (let i = 0; i < pairs.length - 1; i++) {
        const lower = pairs[i];
        const upper = pairs[i + 1];
        if (lower.value <= number && number <= upper.value) {
          const upperWeight = (number - lower.value) / (upper.value - lower.value);
          return {
            shown,
            weights: [
              { level: lower.level, weight: 1 - upperWeight },
              { level: upper.level, weight: upperWeight },
            ],
            handling: "interpolated numeric value",
            note: feature.name + ": " + original + " interpolated between " + lower.level + " and " + upper.level,
          };
        }
      }
    }

    if (feature.levels.includes(original)) {
      return { shown: original, weights: [{ level: original, weight: 1 }], handling: "exact listed categorical value", note: "" };
    }
    const match = feature.levels.find((level) => level.trim().toLowerCase() === original.toLowerCase());
    if (match !== undefined) {
      return {
        shown: match,
        weights: [{ level: match, weight: 1 }],
        handling: "case-insensitive categorical match",
        note: feature.name + ": " + original + " matched to listed category " + match,
      };
    }
    throw new Error(
      '"' + original + '" is not one of the options tested for ' + called + ". Use one of: " +
        feature.levels.join(", ") + "."
    );
  }

  /**
   * Predict the purchase probability of each scenario from a fitted model
   * (the object returned by analyze). A scenario that cannot be scored gets an
   * `error` message instead of a probability.
   */
  function forecastScenarios(result, scenarios) {
    const features = result.features;
    const coefficient = new Map(result.coefficients.map((row) => [row.feature + "\u0000" + row.level, row.coefficient]));
    const predictions = [];
    const mapping = [];
    scenarios.forEach((scenario, index) => {
      const label = cleanHeader(scenario.label) || "Scenario " + (index + 1);
      const entry = { scenario_id: index + 1, scenario_label: label, shown: [], probability: NaN, notes: [], error: "" };
      let eta = result.intercept;
      const rows = [];
      try {
        features.forEach((feature) => {
          const original = scenario.values ? scenario.values[feature.name] : "";
          const handled = scenarioValueWeights(original, feature);
          handled.weights.forEach((w) => {
            eta += w.weight * (coefficient.get(feature.name + "\u0000" + w.level) || 0);
          });
          entry.shown.push(handled.shown);
          if (handled.note) entry.notes.push(handled.note);
          rows.push({
            scenario_id: index + 1,
            scenario_label: label,
            feature: feature.name,
            original_value: cleanHeader(original),
            value_shown_in_prediction_table: handled.shown,
            model_input: describeWeights(handled.weights),
            handling: handled.handling,
            note: handled.note,
          });
        });
        entry.probability = 1 / (1 + Math.exp(-eta));
        rows.forEach((row) => mapping.push(row));
      } catch (error) {
        entry.error = error.message;
      }
      predictions.push(entry);
    });
    return { predictions, mapping };
  }

  /** The two scenario output files, as {filename: csv text}. Unscorable scenarios are left out. */
  function scenarioFiles(result, forecast) {
    const names = result.features.map((f) => f.name);
    const scored = forecast.predictions.filter((p) => !p.error);
    const mappingKeys = [
      "scenario_id", "scenario_label", "feature", "original_value",
      "value_shown_in_prediction_table", "model_input", "handling", "note",
    ];
    return {
      "scenario_predictions.csv": toCSV(
        ["scenario_id", "scenario_label"].concat(names, ["predicted_purchase_probability", "predicted_purchase_probability_percent"]),
        scored.map((p) => [p.scenario_id, p.scenario_label].concat(p.shown, [p.probability, p.probability * 100]))
      ),
      "scenario_level_mapping.csv": toCSV(mappingKeys, forecast.mapping.map((row) => mappingKeys.map((key) => row[key]))),
    };
  }

  // ---------------------------------------------------------------- zip ----

  let crcTable = null;
  function crc32(bytes) {
    if (!crcTable) {
      crcTable = new Uint32Array(256);
      for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        crcTable[n] = c >>> 0;
      }
    }
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) crc = crcTable[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  }

  /** Build an uncompressed .zip (Uint8Array) from {filename: text}. */
  function makeZip(files) {
    const encoder = new TextEncoder();
    const entries = Object.keys(files).map((name) => {
      const data = encoder.encode(files[name]);
      return { name: encoder.encode(name), data, crc: crc32(data) };
    });
    let size = 22;
    for (const e of entries) size += 30 + e.name.length + e.data.length + 46 + e.name.length;
    const out = new Uint8Array(size);
    const view = new DataView(out.buffer);
    let offset = 0;
    const central = [];
    for (const e of entries) {
      central.push(offset);
      view.setUint32(offset, 0x04034b50, true);
      view.setUint16(offset + 4, 20, true);
      view.setUint16(offset + 6, 0x0800, true);
      view.setUint16(offset + 8, 0, true);
      view.setUint16(offset + 10, 0, true);
      view.setUint16(offset + 12, 0x21, true);
      view.setUint32(offset + 14, e.crc, true);
      view.setUint32(offset + 18, e.data.length, true);
      view.setUint32(offset + 22, e.data.length, true);
      view.setUint16(offset + 26, e.name.length, true);
      view.setUint16(offset + 28, 0, true);
      out.set(e.name, offset + 30);
      out.set(e.data, offset + 30 + e.name.length);
      offset += 30 + e.name.length + e.data.length;
    }
    const centralStart = offset;
    entries.forEach((e, index) => {
      view.setUint32(offset, 0x02014b50, true);
      view.setUint16(offset + 4, 20, true);
      view.setUint16(offset + 6, 20, true);
      view.setUint16(offset + 8, 0x0800, true);
      view.setUint16(offset + 10, 0, true);
      view.setUint16(offset + 12, 0, true);
      view.setUint16(offset + 14, 0x21, true);
      view.setUint32(offset + 16, e.crc, true);
      view.setUint32(offset + 20, e.data.length, true);
      view.setUint32(offset + 24, e.data.length, true);
      view.setUint16(offset + 28, e.name.length, true);
      view.setUint32(offset + 42, central[index], true);
      out.set(e.name, offset + 46);
      offset += 46 + e.name.length;
    });
    view.setUint32(offset, 0x06054b50, true);
    view.setUint16(offset + 8, entries.length, true);
    view.setUint16(offset + 10, entries.length, true);
    view.setUint32(offset + 12, offset - centralStart, true);
    view.setUint32(offset + 16, centralStart, true);
    return out;
  }

  return {
    parseCSV,
    toCSV,
    parseSpecs,
    specsToCSV,
    buildTemplate,
    finalizeFeatures,
    templateToCSV,
    levelsUsedToCSV,
    humanLabel,
    isNumericKind,
    normalizeLevel,
    fullFactorialSize,
    modelTermCount,
    defaultRunCount,
    generateDesign,
    designLogDet,
    designBalance,
    designToCSV,
    parseDesign,
    buildQuestions,
    answersToWide,
    wideToCSV,
    parseResponses,
    analyze,
    resultFiles,
    priceFeatures,
    willingnessToPay,
    willingnessToPayCSV,
    parseScenarios,
    scenariosToCSV,
    forecastScenarios,
    scenarioFiles,
    makeZip,
    chi2SF,
    normalQuantile,
  };
});
