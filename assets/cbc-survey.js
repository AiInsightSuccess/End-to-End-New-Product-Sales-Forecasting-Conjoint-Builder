/*
 * Questionnaire renderer, shared by survey.html (respondents) and the
 * "Preview questionnaire" button in index.html.
 *
 *   CBCSurvey.mount(container, config, { onComplete(answers) -> Promise })
 *
 * One question per screen. Each question shows a set of profiles side by side
 * (Choice A, B, C, ...) plus an optional "None of these". The answer list holds
 * the chosen run_id per question, or 0 for "None of these".
 */
(function (root) {
  "use strict";

  function h(tag, attrs, children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const name of Object.keys(attrs)) {
        const value = attrs[name];
        if (value === false || value === null || value === undefined) continue;
        if (name === "class") node.className = value;
        else if (name === "text") node.textContent = value;
        else if (name.slice(0, 2) === "on") node.addEventListener(name.slice(2), value);
        else node.setAttribute(name, value === true ? "" : value);
      }
    }
    for (const child of [].concat(children || [])) {
      if (child === null || child === undefined || child === false) continue;
      node.appendChild(typeof child === "string" ? document.createTextNode(child) : child);
    }
    return node;
  }

  const DEFAULT_TEXT = {
    brand: "AI Insights for Success",
    title: "Choice-Based Conjoint Questionnaire",
    intro:
      "Please review the options below and select the one you would be most likely to choose. " +
      "You may also select “None of these”.",
    introNoNone: "Please review the options below and select the one you would be most likely to choose.",
    question: "Which option would you choose?",
  };

  const SINGULAR = { " days": " day", " hours": " hour", " weeks": " week", " months": " month", " years": " year", " inches": " inch" };

  function decimalsOf(text) {
    const match = /\.(\d+)$/.exec(String(text));
    return match ? match[1].length : 0;
  }

  /**
   * How a level reads to people: "$300", "6.1 inches", "Up to 1 day".
   * Number features show the same number of decimals for every level (5.0, 6.1, 7.0).
   */
  function formatLevel(feature, level) {
    let text = String(level);
    let suffix = feature.suffix || "";
    if ((feature.kind === "continuous" || feature.kind === "discrete") && text !== "" && isFinite(Number(text))) {
      const decimals = Math.max.apply(null, (feature.levels || []).concat([text]).map(decimalsOf));
      if (decimals > 0 && decimals <= 6) text = Number(text).toFixed(decimals);
      if (Number(text) === 1 && SINGULAR[suffix]) suffix = SINGULAR[suffix];
    }
    return (feature.prefix || "") + text + suffix;
  }

  function letter(index) {
    return index < 26 ? String.fromCharCode(65 + index) : String(index + 1);
  }

  function shuffle(list) {
    for (let i = list.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const swap = list[i];
      list[i] = list[j];
      list[j] = swap;
    }
    return list;
  }

  function chunk(list, size) {
    const out = [];
    for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
    return out;
  }

  function privacyLine() {
    const url = String((root.CBC_CONFIG && root.CBC_CONFIG.privacyUrl) || "").trim();
    return h("p", { class: "small muted privacy-line" }, [
      "This questionnaire does not ask for your name, email or any contact details. " +
        "Your choices are stored without your identity and are shared with the organiser of this study. ",
      /^https?:\/\//i.test(url) ? h("a", { href: url, target: "_blank", rel: "noopener", text: "Privacy Policy" }) : null,
    ]);
  }

  function mount(container, config, options) {
    options = options || {};
    const features = config.features || [];
    const size = Math.max(2, Number(config.optionsPerQuestion) || 4);
    const questions = chunk(config.design || [], size);
    const allowNone = config.allowNone !== false;
    const showRunId = config.showRunId !== false;
    const answers = questions.map(() => 0);
    let current = 0; // how many questions this respondent has answered

    // Each respondent can get the questions, and the choices inside each one, in
    // their own random order. Answers are always saved against the original
    // question and run_id, so the order shown never affects the analysis.
    const questionOrder = questions.map((_, index) => index);
    const choiceOrder = questions.map((profiles) => profiles.map((_, index) => index));
    if (config.randomize) {
      shuffle(questionOrder);
      choiceOrder.forEach(shuffle);
    }

    container.textContent = "";
    container.classList.add("survey");

    const intro = h("div", { class: "card card-pad intro" }, [
      h("div", { class: "eyebrow", text: config.brand || DEFAULT_TEXT.brand }),
      h("h1", { text: config.title || DEFAULT_TEXT.title }),
      h("p", { text: config.intro || (allowNone ? DEFAULT_TEXT.intro : DEFAULT_TEXT.introNoNone) }),
    ]);
    const stage = h("div", { class: "question" });
    container.appendChild(intro);
    container.appendChild(stage);
    container.appendChild(privacyLine());

    function showMessage(title, body, extra) {
      stage.textContent = "";
      stage.appendChild(
        h("div", { class: "card card-pad stack", role: "status" }, [h("h2", { text: title }), h("p", { class: "muted", text: body }), extra])
      );
    }

    function finish() {
      const send = () => {
        showMessage("Saving your answers…", "Please keep this page open for a moment.");
        Promise.resolve(options.onComplete ? options.onComplete(answers.slice()) : null).then(
          () => {
            showMessage(
              "Thank you!",
              options.preview
                ? "That is the end of the preview. Nothing was saved."
                : "Your answers have been recorded. You can close this page now."
            );
          },
          (error) => {
            showMessage(
              "Your answers could not be saved",
              (error && error.message) || "Please check your connection and try again.",
              h("div", null, h("button", { class: "btn primary", type: "button", onclick: send, text: "Try again" }))
            );
          }
        );
      };
      send();
    }

    function render() {
      const questionIndex = questionOrder[current];
      const profiles = choiceOrder[questionIndex].map((index) => questions[questionIndex][index]);
      let selected = null; // run_id, or 0 for none
      const name = "cbc-choice-" + current;

      const submit = h("button", { class: "btn primary", type: "button", disabled: true, text: current === questions.length - 1 ? "Submit Choice and Finish" : "Submit Choice" });
      const columnCells = profiles.map(() => []);
      const radios = [];
      const cards = [];
      const cardRadios = [];
      let noneRow = null;
      let noneRadio = null;

      function select(value) {
        selected = value;
        profiles.forEach((profile, index) => {
          const on = profile.run_id === value;
          radios[index].checked = on;
          cardRadios[index].checked = on;
          cards[index].classList.toggle("selected", on);
          columnCells[index].forEach((cell) => cell.classList.toggle("selected", on));
        });
        if (noneRow) {
          noneRadio.checked = value === 0;
          noneRow.classList.toggle("selected", value === 0);
        }
        submit.disabled = false;
      }

      const headRow = h("tr", null, [h("th", { class: "feature", scope: "col", text: "Features" })]);
      profiles.forEach((profile, index) => {
        const cell = h("th", { scope: "col", class: "choice-cell", onclick: () => select(profile.run_id) }, [
          h("span", { class: "letter", text: "Choice " + letter(index) }),
          showRunId ? h("span", { class: "run", text: "Run ID " + profile.run_id }) : null,
        ]);
        columnCells[index].push(cell);
        headRow.appendChild(cell);
      });

      const body = h("tbody");
      features.forEach((feature, f) => {
        const row = h("tr", null, [h("th", { class: "feature", scope: "row", text: feature.label || feature.name })]);
        profiles.forEach((profile, index) => {
          const text = formatLevel(feature, profile.levels[f]);
          const cell = h("td", { class: "choice-cell", text, onclick: () => select(profile.run_id) });
          columnCells[index].push(cell);
          row.appendChild(cell);
        });
        body.appendChild(row);
      });
      const pickRow = h("tr", { class: "pick" }, [h("th", { class: "feature", scope: "row", text: "Your choice" })]);
      profiles.forEach((profile, index) => {
        const radio = h("input", {
          type: "radio",
          name,
          value: String(profile.run_id),
          "aria-label": "Choice " + letter(index),
          onchange: () => select(profile.run_id),
        });
        radios.push(radio);
        const cell = h("td", { class: "choice-cell", onclick: (event) => { if (event.target !== radio) select(profile.run_id); } }, radio);
        columnCells[index].push(cell);
        pickRow.appendChild(cell);
      });
      body.appendChild(pickRow);

      // Small screens: the same choices as a stack of cards, so none is hidden off-screen.
      const cardList = h("div", { class: "choice-cards" }, profiles.map((profile, index) => {
        const radio = h("input", {
          type: "radio",
          name: name + "-cards",
          value: String(profile.run_id),
          onchange: () => select(profile.run_id),
        });
        cardRadios.push(radio);
        const card = h("label", { class: "choice-card" }, [
          h("span", { class: "choice-card-head" }, [
            h("span", null, [
              h("span", { class: "letter", text: "Choice " + letter(index) }),
              showRunId ? h("span", { class: "run", text: "Run ID " + profile.run_id }) : null,
            ]),
            radio,
          ]),
          h("span", { class: "choice-card-body" }, features.map((feature, f) =>
            h("span", { class: "pair" }, [
              h("span", { class: "k", text: feature.label || feature.name }),
              h("span", { class: "v", text: formatLevel(feature, profile.levels[f]) }),
            ])
          )),
        ]);
        cards.push(card);
        return card;
      }));

      if (allowNone) {
        noneRadio = h("input", { type: "radio", name, value: "0", "aria-label": "None of these", onchange: () => select(0) });
        noneRow = h("label", { class: "none-row" }, [
          h("span", null, [
            h("strong", { text: "None of these" }),
            h("span", { text: "I would not choose any of the options shown above." }),
          ]),
          noneRadio,
        ]);
      }

      submit.addEventListener("click", () => {
        if (selected === null) return;
        answers[questionIndex] = selected;
        current += 1;
        if (current >= questions.length) finish();
        else {
          render();
          if (stage.scrollIntoView && !options.preview) stage.scrollIntoView({ block: "start" });
        }
      });

      stage.textContent = "";
      stage.appendChild(
        h("div", { class: "card" }, [
          h("div", { class: "card-head" }, [
            h("div", { class: "kicker", text: "Question " + (current + 1) + " of " + questions.length }),
            h("h2", { text: config.question || DEFAULT_TEXT.question }),
            h("div", { class: "progress", role: "progressbar", "aria-valuemin": "0", "aria-valuemax": String(questions.length), "aria-valuenow": String(current) },
              h("i", { style: "width:" + Math.round((current / questions.length) * 100) + "%" })),
          ]),
          h("div", { class: "question-body" }, [
            h("div", { class: "table-scroll choice-table-wrap" }, h("table", { class: "choice-table" }, [h("thead", null, headRow), body])),
            cardList,
            noneRow,
            h("div", { class: "actions" }, [submit, h("span", { class: "small muted", text: "Select one option only." })]),
          ]),
        ])
      );
    }

    if (!questions.length || !features.length) {
      showMessage("This questionnaire is empty", "The experiment has no profiles to show.");
      return;
    }
    render();
  }

  root.CBCSurvey = { mount, h, formatLevel, DEFAULT_TEXT };
})(typeof self !== "undefined" ? self : this);
