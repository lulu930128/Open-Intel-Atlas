// A missing or ambiguous civil clock must not produce an effective instant.
const zone = "America/Los_Angeles";
const pacific = new Intl.DateTimeFormat("en-US", {
  timeZone: zone, month: "long", day: "numeric", year: "numeric",
  hour: "numeric", minute: "2-digit", hour12: true
});
const months = "January February March April May June July August September October November December".split(" ");
const clock = /([a-z]+) (\d{1,2})(?:,? (\d{4}))?(?: at|,)? (\d{1,2})(?::(\d{2}))?\s*(am|pm)\s+(P[DS]?T)\b/i;

function civil(date) {
  return Object.fromEntries(pacific.formatToParts(date).map(p => [p.type, p.value]));
}

function instant(text, defaultYear) {
  const m = text?.match(clock);
  if (!m) return null;
  const [, name, day, explicitYear, hour, minute = "00", period, abbr] = m;
  const month = months.findIndex(s => s.toLowerCase() === name.toLowerCase());
  const year = explicitYear || defaultYear;
  if (month < 0 || !year || +hour < 1 || +hour > 12 || +minute > 59) return null;
  const local = Date.UTC(+year, month, +day, +hour % 12 + (period.toLowerCase() === "pm" ? 12 : 0), +minute);
  const matches = [];
  for (const offset of [7, 8]) {
    if (abbr.toUpperCase() === (offset === 7 ? "PST" : "PDT")) continue;
    const date = new Date(local + offset * 3600000);
    const p = civil(date);
    if (p.month === months[month] && +p.day === +day && +p.year === +year &&
        +p.hour === +hour && p.minute === minute && p.dayPeriod === period.toUpperCase()) matches.push(date.toISOString());
  }
  return matches.length === 1 ? matches[0] : null;
}

function multiplier(text) {
  const value = text.match(/\b(\d+(?:\.\d+)?)\s*[x×]\s+(?:more\s+)?(?:usage|limits?|quota|allowance)\b/i)?.[1]
    || text.match(/\b(?:usage|limits?|quota|allowance)\s+(?:increases? to |is |goes )?(\d+(?:\.\d+)?)\s*[x×]/i)?.[1];
  if (value && +value > 0) return +value;
  if (/\b(?:usage goes twice as far|double (?:your )?(?:usage|limits?|quota)|twice the usage)\b/i.test(text)) return 2;
  if (/\b(?:triple (?:your )?(?:usage|limits?|quota)|usage goes three times as far)\b/i.test(text)) return 3;
  return null;
}

const blank = { field: "article", status: "announced", scope: [], conditions: [], manualActionRequired: null,
  effectiveFrom: null, effectiveTo: null };

export function offerTerms(body) {
  if (/\b(?:offer|promotion|reset) (?:has been |is |was )?(?:withdrawn|cancelled|canceled|revoked)\b/i.test(body)) {
    return [{ ...blank, type: "withdrawal", status: "withdrawn" }];
  }
  const claims = [];
  const sentences = body.split(/(?<=[.!?])\s+/);
  const promo = sentences.find(s => multiplier(s) && !/\b(?:never|not|no|example|if|could|may)\b/i.test(s));
  const period = body.match(/\b(?:from|starting|between) ([^.]{1,52} P[DS]?T) (?:to|through|until|and|–|-) ([^.]{1,52}? P[DS]?T)\b/i);
  const from = instant(period?.[1]);
  const year = period?.[1]?.match(/\b\d{4}\b/)?.[0];
  const to = instant(period?.[2], year);
  const dated = from && to && from < to;
  const common = { ...blank, originalTimeZone: dated ? zone : null, effectiveFrom: dated ? from : null };
  const tiers = sentence => [...new Set(sentence?.match(/\b(?:Pro|Max|Ultra|Team|seat-based Enterprise)\b/g) || [])];
  if (promo) {
    const conditions = ["usage_multiplier=" + multiplier(promo)];
    const account = instant(body.match(/account was created before ([^.]{1,50} PT)/i)?.[1], year);
    if (account) {
      conditions.push("personal_account_created_before=" + account);
      if (/organization was created before then/i.test(body)) conditions.push("organization_created_before=" + account);
    }
    if (/HIPAA-enabled Enterprise organizations/.test(body) && /aren't included/.test(body)) conditions.push("exclusions_apply_see_source");
    claims.push({ ...common, type: "promotion", effectiveTo: dated ? to : null, conditions, scope: tiers(promo),
      manualActionRequired: /applies by itself|applied automatically/i.test(body) ? false : null });
  }
  const deadlineText = body.match(/\b(?:use|redeem|claim|activate) (?:your |the )?(?:manual |limit |quota |usage )?reset (?:by|before) ([^.]{1,50}? P[DS]?T)\b/i)?.[1];
  const deadline = instant(deadlineText, year);
  const reset = sentences.find(s => !/\b(?:never|not|no|example|if|could|may)\b/i.test(s) &&
    /\b(?:get|receive|granted|giving|offering|granting|issued|eligible for) (?:you )?(?:one|a|an|1) (?:free |manual |extra |additional |one-time |usage |quota |limit |banked )*reset\b|\b(?:usage|limits?|quota) (?:will (?:be )?|has been |was |is being )(?:automatically )?reset\b|\bwe(?:'re| are| have| will)? (?:resetting|reset) (?:your |all |the )?(?:usage |quota |rate )?(?:limits?|quota)\b/i.test(s));
  if (reset || deadlineText) {
    const cutoff = instant(body.match(/plans that started, and seats added, before ([^.]{1,50} PT)/i)?.[1], year);
    const conditions = [];
    if (/\b(?:one|1|single|one-time) (?:limit |quota |usage |manual )?reset\b/i.test(reset || "")) conditions.push("single_use");
    if (cutoff) conditions.push("plan_started_or_seat_added_before=" + cutoff);
    if (deadline) conditions.push("deadline_precision=minute");
    const manual = deadlineText || /\bmanual(?:ly)?\b/i.test(reset || "");
    const scope = tiers(reset);
    claims.push({ ...common, type: "quota_reset", scope: scope.length ? scope : tiers(promo), conditions,
      originalTimeZone: deadline || dated ? zone : null, effectiveTo: deadline,
      manualActionRequired: manual ? true : /automatic(?:ally)?/i.test(reset || "") ? false : null });
  }
  return claims;
}

function tomorrowDeadline(postedAt, time) {
  if (!postedAt || !Number.isFinite(Date.parse(postedAt))) return null;
  const p = civil(new Date(postedAt));
  const next = new Date(Date.UTC(+p.year, months.indexOf(p.month), +p.day + 1));
  return instant(months[next.getUTCMonth()] + " " + next.getUTCDate() + ", " + next.getUTCFullYear() + " at " + time);
}

export function reportedResets(description, postedAt) {
  const base = { ...blank, type: "quota_reset", status: "reported", field: "feed" };
  const claims = [{ ...base, conditions: /mostly propagated/i.test(description) ? ["partial_rollout_reported"] : [] }];
  const next = description.match(/\b(?:second|another|next) reset\b[^.!?]{0,50}\btomorrow by (\d{1,2}(?::\d{2})?\s*(?:am|pm) P[DS]?T)\b/i);
  if (next) {
    const deadlineAt = tomorrowDeadline(postedAt, next[1]);
    const conditions = ["second_reset_expected", "relative_deadline=tomorrow " + next[1]];
    if (deadlineAt) conditions.push("deadline_at=" + deadlineAt);
    // "by" bounds a reported rollout, not an activation time or validity interval.
    claims.push({ ...base, originalTimeZone: zone, deadlineAt, conditions });
  }
  return claims;
}
