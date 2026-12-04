# Setup

How to put the Sales Forecasting Builder online so that anyone can create an
experiment, share its questionnaire link, collect responses, download them and
forecast product scenarios.

Live copy: https://aiinsightsuccess.github.io/End-to-End-New-Product-Sales-Forecasting-Conjoint-Builder/

If the New Product Development builder is already online, most of this is
done: the two apps can share one Supabase project. Skip to "Already running
the New Product Development builder?" below.

## Try it first (no setup)

Open `index.html` in a browser. With `assets/config.js` left empty the app
runs in **demo mode**: every step works, but experiments and responses are kept
in that browser only, so a questionnaire link will not open for anyone else.
Click **Use the sample smartphone example** to walk through it.

To see results with the sample data: in step 3 choose **Use an existing design
file instead** and pick `sample-data/fractional_factorial_design.csv`, then in
step 5 upload `sample-data/Survey_response.csv` and in step 6 upload
`sample-data/Forecasting_Model_Spec.csv`. The numbers match
`sample-data/outputs/`.

## Already running the New Product Development builder?

Then the database exists and has the right tables. For this app you only need
to:

1. Copy the same `supabaseUrl` and `supabaseKey` from that app's
   `assets/config.js` into this repository's `assets/config.js`. Do not run
   `supabase/schema.sql` again.
2. Create this repository on GitHub, upload the files, and turn on GitHub
   Pages (section 2 below).
3. Add the links to the Wix Sales Forecasting page (section 3 below).

Experiments from the two apps sit side by side in the same tables and never
mix: each one is only reachable through its own links. The other
repository's daily keep-alive job already keeps the shared database awake, so
the copy of that job in this repository is optional.

## Going live

Three parts: a database for responses, hosting for the pages, and a link from
the AI Insights for Success website.

### 1. Database (Supabase)

1. Create a project at <https://supabase.com> (the free plan is enough to start).
2. Open **SQL Editor**, paste the whole of `supabase/schema.sql`, and run it.
3. Open the project's API settings and copy the **Project URL** and the
   **publishable key** (`sb_publishable_...`; the older `anon` key also works).
4. Put both in `assets/config.js`:

   ```js
   window.CBC_CONFIG = {
     supabaseUrl: "https://YOUR-PROJECT.supabase.co",
     supabaseKey: "sb_publishable_...",
   };
   ```

The publishable key is meant to be public. **Never** put a `secret` or
`service_role` key in this file.

Things to know:

- Supabase pauses free-plan projects after about a week without activity. A
  paused project can be resumed from the dashboard and keeps its data, but
  questionnaire links fail while it is paused. The daily keep-alive job below
  is there to prevent that.
- The free plan has no automatic backups. Download the responses (step 5) when
  a study closes.

### Keeping the free database awake

`.github/workflows/keepalive.yml` runs `scripts/keepalive.js` once a day. It
reads the URL and key from `assets/config.js` and makes one small read-only
database call. There are no secrets to set up; it starts working as soon as
`config.js` is filled in and pushed.

- Check it once: on GitHub open **Actions -> Keep database awake -> Run
  workflow**. A green run that logs "Ping ok" means it is working.
- GitHub switches off scheduled workflows in a public repository after 60 days
  without repository activity, and emails you beforehand. When that email
  arrives, re-enable the workflow under **Actions**, or push any commit.
- If the job fails, GitHub emails the repository owner. The usual cause is a
  paused project: resume it in the Supabase dashboard.
- Moving to a paid Supabase plan removes pausing altogether; you can then
  delete the workflow.

### 2. Hosting (GitHub Pages)

1. Commit and push this repository (with your edited `config.js`).
2. In the repository on GitHub: **Settings -> Pages -> Build and deployment**,
   choose **Deploy from a branch**, branch `main`, folder `/ (root)`, and save.
3. After a minute GitHub shows the site address on that page, in the form
   `https://aiinsightsuccess.github.io/<repository-name>/`.

That address is the app. Questionnaire links are created under the same
address (`.../survey.html?e=...`).

Optional: to use your own address such as `app.aiinsightsuccess.com`, enter it
under **Settings -> Pages -> Custom domain** and add a CNAME record for `app`
pointing to `aiinsightsuccess.github.io` where the domain's DNS is managed.
Shared questionnaire links then carry your own name.

### 3. The Wix page

Recommended: add a button on the New Product Sales Forecasting page ("Launch
the forecasting builder") that links to the address from the step above. The app
then opens full-screen, works on phones, and downloads are never blocked.

Two more links are useful for showing visitors what the tool does before they
start. Both use built-in synthetic data, save nothing, and work even without
the database (replace `<app address>` with your GitHub Pages address, ending
in `/`):

| Button | Link |
|---|---|
| Launch the forecasting builder | `<app address>` |
| See example results and forecast | `<app address>#example` |
| Try the example questionnaire | `<app address>survey.html?e=example` |

To show the app inside the Wix page instead:

1. In the Wix editor open the New Product Sales Forecasting page.
2. **Add Elements -> Embed Code -> Popular Embeds -> Embed a site**
   (in Wix Studio: **Embed & Social**).
3. Enter the app's address.
4. Stretch the frame to the full page width and make it tall (about 1,600 px
   on desktop). A frame does not grow with its content, so a short one gets its
   own scrollbar.

The app shows an **Open in a new tab** button whenever it is running inside a
frame.

## Updating the app later

When you upload a new version of the files, leave `assets/config.js` out, or
check afterwards that it still holds your project URL and key. Files whose
names start with a dot (`.github`, `.gitignore`, `.nojekyll`) are hidden on
most computers and are skipped when you drag a folder into GitHub; on a Mac
press Cmd+Shift+. in Finder to show them, or create them on GitHub with
**Add file -> Create new file**.

## Privacy line

Every questionnaire ends with a short note: no name, email or contact details
are asked for, choices are stored without the respondent's identity, and they
are shared with the organiser of the study. It links to the address in
`privacyUrl` in `assets/config.js` (set to the AI Insights for Success privacy
policy). Make sure that policy mentions this tool: what is stored (chosen
options and a timestamp), where (your Supabase project's region), and how to
ask for deletion. The hosting providers (GitHub, Supabase) keep their own
technical logs, as any web host does.

## How the data is protected

- The browser cannot read or write the database tables. It can only call five
  functions defined in `supabase/schema.sql`.
- An experiment's link contains a long random id. Anyone with the link can load
  the questionnaire and add a response; nobody can list experiments.
- Reading responses or deleting an experiment needs the **private results
  link**, which is shown once when the experiment is created. Only a hash of
  its key is stored, so a lost results link cannot be recovered.
- The app has no user accounts. Whoever holds the results link controls that
  experiment.
- No names, emails or IP addresses are collected by the app. Each response is
  a list of chosen run ids plus a timestamp. If you add questions of your own
  or recruit respondents by email, update your privacy notice accordingly.
- "Each person answers once" is enforced per browser only. Someone determined
  can answer again from another browser or device.

## How the questionnaire maps to the analysis

The design's profiles are shown in `run_id` order, a few per question (four by
default). The respondent picks one, or "None of these". That is stored as one
row per respondent with `run_id_1 ... run_id_N` set to 1 for chosen profiles and
0 otherwise: the same `Survey_response.csv` layout the Python notebook uses, so
the **Download responses (CSV)** file can be analysed there too. The analysis
is the same binary logistic regression as the notebook, with standard errors
clustered by respondent.

With **random order** switched on (the default), each respondent gets the
questions, and the choices inside each question, in their own order. Answers
are always saved against the original question and `run_id`, so the order shown
never changes the data.

The forecast step uses the fitted model to predict the purchase probability
of any product scenario you type in or upload as a
`Forecasting_Model_Spec.csv` (one row per scenario, one column per feature,
optional `Scenario` name column). Numbers between tested levels are
interpolated, numbers outside the tested range use the nearest tested level,
and categories must be ones that were tested.

Results are held back until there are at least 10 respondents, or two more
than the number of model terms if that is larger (22 for the smartphone
sample).
Below that the clustered standard errors are not meaningful. Responses can be
downloaded from the first one.

## Tests

```bash
node --test tests/engine.test.js
```

The tests check the JavaScript engine against the Python notebook's outputs in
`sample-data/outputs/`. Node 18 or newer, no packages to install.

## Troubleshooting

- **"Could not reach the database"**: check the URL in `config.js`, and that
  the Supabase project is not paused.
- **A permission or "function not found" error right after setup**: run
  `supabase/schema.sql` again; it also tells the API to reload its list of
  functions.
- **Downloads do nothing inside the Wix page**: use **Open in a new tab**;
  some embedded frames block file downloads.
