/*
  Sends the nightly "Did you get your workout in?" notification.

  The Google Sheet (google-sheet/Code.gs) kicks this off every
  evening. Phones come from that sheet; subscriptions.json is an
  older fallback list. Secrets: VAPID_PRIVATE_KEY, SHEET_URL, SHEET_KEY.
*/

const fs = require("fs");
const webpush = require("web-push");

const PUBLIC_KEY =
  "BBEej8DFrGEoYr8MJyGbkMDO9qAhjebGqNoW4N6y8eAygWy3ukak9LI-A1o83ORYH002fa63--d38maK6BRhYEk";

const PRIVATE_KEY = process.env.VAPID_PRIVATE_KEY;

const SHEET_URL = (process.env.SHEET_URL || "").trim();
const SHEET_KEY = (process.env.SHEET_KEY || "").trim();

const APP_URL = "https://kingaswag.github.io/alexas-workout-week/";

const TIMEZONE = "America/Detroit";

/* The reminder goes out sometime in this hour (local time). */
const REMINDER_HOUR = 18;

/* ---------- Messages ---------- */

const titles = [
  "Did you get your workout in?",
  "Workout check-in",
  "The cat is asking",
  "Evening reminder",
  "Psst",
  "Clock in, bestie",
  "Quick question",
  "Workout o'clock"
];

const anyDay = [
  "Did you get your workout in? The cat is asking. Politely. For now.",
  "Your dumbbells filed a missing persons report.",
  "Reminder: the glutes are not going to grow themselves.",
  "You could be halfway done by now. Just saying.",
  "Workout o'clock. Clock in, bestie.",
  "Ten minutes still counts. Go.",
  "Future you is watching. Make it awkward for them to complain.",
  "No thoughts. Just reps.",
  "Tiny workout. Big slay. Go log one.",
  "Consistency is hot. Be hot.",
  "If you already worked out, ignore me and go eat something.",
  "The streak doesn't protect itself.",
  "Character development opportunity: tonight.",
  "You said you wanted results. I have receipts.",
  "Did you move today, or just scroll? Be honest.",
  "One workout for the plot.",
  "Your ring is looking a little empty from here.",
  "Logging it counts. Doing it counts more. Do both.",
  "Hydrate, stretch, log. In whatever order.",
  "I'm a cat with one dumbbell and even I'm getting it in.",
  "Rest days are allowed. Two in a row is a cry for help.",
  "Reminder that the couch will still be there after.",
  "Small moves. Big results. Go.",
  "Checking in. Not judging. Okay, a little judging."
];

const byDay = {
  Monday: [
    "Monday workout = rest of the week is easier. Science, probably.",
    "Fresh week, fresh ring. Put something on it.",
    "Start the week like you mean it."
  ],
  Tuesday: [
    "Tuesday. Nobody's favorite day. Make it worth something.",
    "Day two. Momentum is a choice."
  ],
  Wednesday: [
    "Halfway through the week. Is the ring halfway too?",
    "Hump day. Climb it."
  ],
  Thursday: [
    "Thursday check-in. The weekend is close. So is the goal.",
    "Almost Friday. Don't leave it all for Sunday."
  ],
  Friday: [
    "It's Friday. Workout now, snacks later, no regrets.",
    "Friday workout secured? Weekend unlocks after."
  ],
  Saturday: [
    "Saturday check-in: have you moved today, or just scrolled?",
    "Weekend workout. Respect. Go earn it."
  ],
  Sunday: [
    "Sunday. Last call for the week's goals.",
    "The week ends tonight. Anything left on the ring?",
    "Sunday reset starts with one more workout."
  ]
};

function pick(list) {
  return list[Math.floor(Math.random() * list.length)];
}

function pickMessage(dayName) {
  const pool = anyDay.concat(byDay[dayName] || [], byDay[dayName] || []);
  return { title: pick(titles), body: pick(pool) };
}

/* ---------- Time helpers ---------- */

function localParts(date) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: TIMEZONE,
    hour: "numeric",
    hour12: false,
    weekday: "long"
  }).formatToParts(date);

  const get = type => parts.find(p => p.type === type).value;

  return { hour: Number(get("hour")) % 24, weekday: get("weekday") };
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/* ---------- Phone list (sheet first, file as fallback) ---------- */

async function loadPhones() {
  const phones = new Map();

  const add = (entry, source) => {
    const subscription = entry.subscription || entry;
    if (subscription && subscription.endpoint && !phones.has(subscription.endpoint)) {
      phones.set(subscription.endpoint, { subscription, source });
    }
  };

  if (SHEET_URL && SHEET_KEY) {
    try {
      const res = await fetch(`${SHEET_URL}?action=list&key=${encodeURIComponent(SHEET_KEY)}`);
      const list = await res.json();
      if (Array.isArray(list)) {
        list.forEach(entry => add(entry, "sheet"));
        console.log(`${list.length} phone(s) from the sheet.`);
      }
    } catch (error) {
      console.log("Couldn't read the sheet:", error.message);
    }
  } else {
    console.log("SHEET_URL / SHEET_KEY not set. Using subscriptions.json only.");
  }

  try {
    const list = JSON.parse(fs.readFileSync("subscriptions.json", "utf8"));
    if (Array.isArray(list)) list.forEach(entry => add(entry, "file"));
  } catch (error) {}

  return [...phones.values()];
}

async function tellSheet(body) {
  if (!SHEET_URL || !SHEET_KEY) return;
  try {
    await fetch(SHEET_URL, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(Object.assign({ key: SHEET_KEY }, body))
    });
  } catch (error) {}
}

/* ---------- Main ---------- */

async function main() {
  if (!PRIVATE_KEY) {
    console.error("Missing VAPID_PRIVATE_KEY secret.");
    process.exit(1);
  }

  const now = localParts(new Date());

  const forced = process.env.FORCE_SEND === "true";

  if (!forced && now.hour !== REMINDER_HOUR) {
    console.log(`Local hour is ${now.hour}, not ${REMINDER_HOUR}. Nothing to do.`);
    return;
  }

  if (!forced) {
    const waitMinutes = Math.floor(Math.random() * 56);
    console.log(`Waiting ${waitMinutes} minutes before sending.`);
    await sleep(waitMinutes * 60 * 1000);
  }

  const phones = await loadPhones();

  if (phones.length === 0) {
    console.log("No phones registered yet.");
    return;
  }

  webpush.setVapidDetails(APP_URL, PUBLIC_KEY, PRIVATE_KEY);

  const message = pickMessage(now.weekday);

  console.log(`Sending: "${message.title}" / "${message.body}"`);

  let sent = 0;
  const sentTo = [];

  for (const [index, phone] of phones.entries()) {
    try {
      await webpush.sendNotification(phone.subscription, JSON.stringify(message));
      sent++;
      sentTo.push(phone.subscription.endpoint);
      console.log(`Phone ${index + 1}: sent.`);
    } catch (error) {
      const code = error.statusCode || "?";
      const gone = code === 410 || code === 404;
      console.log(`Phone ${index + 1}: failed (${code}). ${gone ? "This phone's code is expired; removing it from the sheet." : error.message}`);
      if (gone && phone.source === "sheet") {
        await tellSheet({ action: "remove", endpoint: phone.subscription.endpoint });
      }
    }
  }

  if (sentTo.length) await tellSheet({ action: "sent", endpoints: sentTo });

  console.log(`Done. ${sent} of ${phones.length} sent.`);
}

main();
