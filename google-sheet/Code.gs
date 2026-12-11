/*
  My Workout Week — reminder sign-up sheet + nightly clock.

  This runs inside a Google Sheet (Extensions → Apps Script).
  It does two jobs:
    1. Phones register themselves here when someone turns on reminders.
    2. Every evening it tells GitHub to send the reminder.

  ONE THING TO FILL IN: the GitHub token on the next line.
*/

const GITHUB_TOKEN = "PASTE_YOUR_GITHUB_TOKEN_HERE";

const GITHUB_REPO = "kingaswag/alexas-workout-week";
const WORKFLOW_FILE = "reminders.yml";
const REMINDER_HOUR = 18;            // 6pm. The reminder goes out sometime in the hour after.
const TIMEZONE = "America/Detroit";

/* ---------- Run this once from the editor ---------- */

function setup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();

  let phones = ss.getSheetByName("Phones");
  if (!phones) phones = ss.insertSheet("Phones");
  if (phones.getLastRow() === 0) {
    phones.appendRow(["Added", "Phone", "Last sent", "Status", "Endpoint", "Subscription"]);
    phones.setFrozenRows(1);
    phones.setColumnWidths(1, 4, 150);
    phones.hideColumns(5, 2);
  }

  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty("KEY")) {
    props.setProperty("KEY", Utilities.getUuid().replace(/-/g, ""));
  }

  ScriptApp.getProjectTriggers().forEach(t => {
    if (t.getHandlerFunction() === "nightly") ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger("nightly")
    .timeBased()
    .everyDays(1)
    .atHour(REMINDER_HOUR)
    .inTimezone(TIMEZONE)
    .create();

  let settings = ss.getSheetByName("Settings");
  if (!settings) settings = ss.insertSheet("Settings");
  settings.clear();
  settings.getRange(1, 1, 4, 2).setValues([
    ["Secret key → GitHub secret SHEET_KEY", props.getProperty("KEY")],
    ["Web app URL → GitHub secret SHEET_URL", "(Deploy → New deployment → Web app, then paste the URL here for reference)"],
    ["Reminder time", REMINDER_HOUR + ":00–" + (REMINDER_HOUR + 1) + ":00 " + TIMEZONE],
    ["GitHub token filled in?", GITHUB_TOKEN.startsWith("PASTE") ? "NO — open the script and paste it" : "Yes"]
  ]);
  settings.setColumnWidth(1, 300);
  settings.setColumnWidth(2, 420);

  Logger.log("Setup done. Secret key: " + props.getProperty("KEY"));
}

/* ---------- Test the whole chain right now ---------- */

function testNow() {
  nightly(true);
}

/* ---------- The nightly clock ---------- */

function nightly(isTest) {
  const phones = listPhones();

  if (phones.length === 0) {
    Logger.log("No phones registered yet. Nothing to send.");
    return;
  }

  if (GITHUB_TOKEN.startsWith("PASTE")) {
    notifyOwner("Workout Week reminders: GitHub token missing",
      "Open the reminder sheet → Extensions → Apps Script and paste your GitHub token into GITHUB_TOKEN.");
    return;
  }

  const url = "https://api.github.com/repos/" + GITHUB_REPO +
    "/actions/workflows/" + WORKFLOW_FILE + "/dispatches";

  const response = UrlFetchApp.fetch(url, {
    method: "post",
    contentType: "application/json",
    headers: {
      "Authorization": "Bearer " + GITHUB_TOKEN,
      "Accept": "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28"
    },
    payload: JSON.stringify({ ref: "main", inputs: { force: "true" } }),
    muteHttpExceptions: true
  });

  const code = response.getResponseCode();

  if (code === 204) {
    Logger.log("Asked GitHub to send tonight's reminder to " + phones.length + " phone(s).");
    return;
  }

  Logger.log("GitHub said " + code + ": " + response.getContentText());

  notifyOwner("Workout Week reminders stopped working",
    "Tonight's reminder didn't go out. GitHub answered " + code + ".\n\n" +
    (code === 401 ? "The GitHub token is wrong or expired. Make a new one and paste it into the script." :
     code === 404 ? "GitHub couldn't find the workflow. Check GITHUB_REPO and that reminders.yml still exists." :
     response.getContentText()));
}

function notifyOwner(subject, body) {
  try {
    MailApp.sendEmail(Session.getEffectiveUser().getEmail(), subject, body);
  } catch (error) {
    Logger.log("Could not email: " + error);
  }
}

/* ---------- Web app: phones talk to this ---------- */

function doPost(e) {
  let data = {};
  try {
    data = JSON.parse(e.postData.contents);
  } catch (error) {
    return json({ ok: false, error: "bad request" });
  }

  const action = data.action;

  if (action === "subscribe") {
    if (!data.subscription || !data.subscription.endpoint) return json({ ok: false, error: "no subscription" });
    addPhone(data.subscription, data.name || "");
    return json({ ok: true, count: listPhones().length });
  }

  if (action === "unsubscribe") {
    if (!data.endpoint) return json({ ok: false, error: "no endpoint" });
    removePhone(data.endpoint, "Turned off");
    return json({ ok: true });
  }

  /* The two below come from GitHub and need the secret key */

  if (data.key !== secretKey()) return json({ ok: false, error: "wrong key" });

  if (action === "remove") {
    removePhone(data.endpoint, "Expired");
    return json({ ok: true });
  }

  if (action === "sent") {
    markSent(data.endpoints || []);
    return json({ ok: true });
  }

  return json({ ok: false, error: "unknown action" });
}

function doGet(e) {
  const p = (e && e.parameter) || {};

  if (p.action === "list" && p.key === secretKey()) {
    return json(listPhones());
  }

  const count = listPhones().length;
  return HtmlService.createHtmlOutput(
    "<p style='font-family:sans-serif;padding:20px'>My Workout Week reminders: " +
    count + " phone" + (count === 1 ? "" : "s") + " registered. 🐱</p>"
  );
}

/* ---------- Sheet helpers ---------- */

function json(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function secretKey() {
  return PropertiesService.getScriptProperties().getProperty("KEY") || "";
}

function phonesSheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  return ss.getSheetByName("Phones") || (setup(), ss.getSheetByName("Phones"));
}

function listPhones() {
  const sheet = phonesSheet();
  const rows = sheet.getDataRange().getValues().slice(1);
  const out = [];
  rows.forEach(row => {
    const endpoint = row[4];
    const raw = row[5];
    if (!endpoint || !raw) return;
    if (String(row[3]).toLowerCase() === "off") return;
    try {
      out.push({ endpoint: endpoint, name: row[1], subscription: JSON.parse(raw) });
    } catch (error) {}
  });
  return out;
}

function addPhone(subscription, name) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sheet = phonesSheet();
    const rows = sheet.getDataRange().getValues();
    for (let i = 1; i < rows.length; i++) {
      if (rows[i][4] === subscription.endpoint) {
        sheet.getRange(i + 1, 4).setValue("Active");
        sheet.getRange(i + 1, 6).setValue(JSON.stringify(subscription));
        if (name) sheet.getRange(i + 1, 2).setValue(name);
        return;
      }
    }
    sheet.appendRow([new Date(), name || ("Phone " + rows.length), "", "Active", subscription.endpoint, JSON.stringify(subscription)]);
  } finally {
    lock.releaseLock();
  }
}

function removePhone(endpoint, why) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sheet = phonesSheet();
    const rows = sheet.getDataRange().getValues();
    for (let i = rows.length - 1; i >= 1; i--) {
      if (rows[i][4] === endpoint) sheet.deleteRow(i + 1);
    }
  } finally {
    lock.releaseLock();
  }
}

function markSent(endpoints) {
  const sheet = phonesSheet();
  const rows = sheet.getDataRange().getValues();
  const now = new Date();
  for (let i = 1; i < rows.length; i++) {
    if (endpoints.indexOf(rows[i][4]) >= 0) sheet.getRange(i + 1, 3).setValue(now);
  }
}
