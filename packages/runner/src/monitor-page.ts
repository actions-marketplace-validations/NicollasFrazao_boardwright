/**
 * The monitoring screen: one self-contained page (no CDN, no build step) that reads `/api/status`.
 *
 * @remarks
 * The page answers three questions, in this order: what needs a person, what is running, and what comes
 * next. The board's columns are already on GitHub, so the page does not repeat them. Every value from
 * GitHub is set with `textContent`, never as HTML, and a link is only made from a repository name that
 * looks like one or from a `https://github.com/` URL, so an issue title cannot inject markup or script.
 * The JavaScript avoids template literals and `${`, since the page itself lives in one.
 */
export const MONITOR_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>boardwright</title>
<style>
:root {
  color-scheme: light dark;
  --bg: #f4f6fb; --surface: #ffffff; --surface-2: #f8f9fc; --ink: #141a26; --muted: #5f6b7d; --faint: #8a94a6;
  --line: #e3e7ef; --accent: #4f46e5; --accent-soft: #eef0ff;
  --ok: #138a52; --ok-soft: #e3f6ec; --bad: #c4321c; --bad-soft: #fdecea; --warn: #a15c00; --warn-soft: #fff3df;
  --live: #7c3aed; --live-soft: #f1eafe; --idle: #64748b; --idle-soft: #eef1f5;
  --shadow: 0 1px 2px rgba(16, 24, 40, .05), 0 4px 16px rgba(16, 24, 40, .06);
  --radius: 14px;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #0d1117; --surface: #151b24; --surface-2: #1b2230; --ink: #e8ecf3; --muted: #9aa5b8; --faint: #6f7a8e;
    --line: #273042; --accent: #8b93ff; --accent-soft: #23264a;
    --ok: #4fd18b; --ok-soft: #14301f; --bad: #ff7a66; --bad-soft: #3a1914; --warn: #f3b552; --warn-soft: #3a2a10;
    --live: #b794ff; --live-soft: #2a1f47; --idle: #94a3b8; --idle-soft: #1f2734;
    --shadow: 0 1px 2px rgba(0, 0, 0, .4), 0 6px 20px rgba(0, 0, 0, .35);
  }
}
* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; }
body { margin: 0; background: var(--bg); color: var(--ink);
  font: 14.5px/1.5 ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", sans-serif; }
a { color: var(--accent); text-decoration: none; }
a:hover { text-decoration: underline; }
a:focus-visible, button:focus-visible, summary:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 6px; }
.topbar { position: sticky; top: 0; z-index: 10; background: color-mix(in srgb, var(--bg) 82%, transparent);
  backdrop-filter: saturate(1.4) blur(10px); -webkit-backdrop-filter: saturate(1.4) blur(10px); border-bottom: 1px solid var(--line); }
.topbar-inner, main { max-width: 1680px; margin: 0 auto; padding-left: 20px; padding-right: 20px; }
.topbar-inner { display: flex; align-items: center; gap: 12px; height: 60px; }
.brand { display: flex; align-items: center; gap: 10px; min-width: 0; }
.logo { width: 30px; height: 30px; border-radius: 9px; background: linear-gradient(135deg, var(--accent), var(--live));
  display: grid; place-items: center; flex: none; box-shadow: var(--shadow); }
.logo svg { width: 18px; height: 18px; }
.brand-name { font-weight: 700; letter-spacing: -.01em; }
.board-name { color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.board-name::before { content: "/"; margin: 0 8px 0 2px; color: var(--faint); }
.live { margin-left: auto; display: flex; align-items: center; gap: 8px; color: var(--muted); font-size: 13px; white-space: nowrap; }
.pulse { width: 8px; height: 8px; border-radius: 50%; background: var(--ok); animation: pulse 2s infinite; }
.pulse.is-stale { background: var(--bad); animation: none; }
@keyframes pulse { 0% { box-shadow: 0 0 0 0 color-mix(in srgb, var(--ok) 60%, transparent); } 70% { box-shadow: 0 0 0 7px transparent; } 100% { box-shadow: 0 0 0 0 transparent; } }
@media (prefers-reduced-motion: reduce) { .pulse, .spinner { animation: none !important; } }
main { padding-top: 24px; padding-bottom: 48px; }
.banner { display: none; padding: 12px 14px; border-radius: 12px; background: var(--bad-soft); color: var(--bad); margin-bottom: 16px; font-weight: 500; }
.headline { font-size: 22px; font-weight: 650; letter-spacing: -.02em; margin: 0 0 4px; }
.subline { color: var(--muted); margin: 0 0 20px; }
.kpis { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: 12px; margin-bottom: 18px; }
.kpi { background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius); padding: 14px 16px; box-shadow: var(--shadow);
  display: flex; flex-direction: column; gap: 6px; position: relative; overflow: hidden; }
.kpi::before { content: ""; position: absolute; inset: 0 auto 0 0; width: 4px; background: var(--tone, var(--idle)); }
.kpi .label { color: var(--muted); font-size: 12.5px; font-weight: 600; text-transform: uppercase; letter-spacing: .04em; }
.kpi .value { font-size: 28px; font-weight: 700; letter-spacing: -.02em; font-variant-numeric: tabular-nums; line-height: 1.1; }
.kpi .hint { color: var(--faint); font-size: 12.5px; }
.meter { height: 6px; border-radius: 99px; background: var(--idle-soft); overflow: hidden; }
.meter > span { display: block; height: 100%; background: var(--tone, var(--ok)); border-radius: 99px; }
.filters { display: flex; flex-wrap: wrap; gap: 8px; margin: 0 0 22px; }
.chip { border: 1px solid var(--line); background: var(--surface); color: var(--ink); border-radius: 99px; padding: 5px 12px;
  font: inherit; font-size: 13px; cursor: pointer; display: inline-flex; gap: 6px; align-items: center; }
.chip:hover { border-color: var(--accent); }
.chip .count { color: var(--faint); font-variant-numeric: tabular-nums; }
.chip[aria-pressed="true"] { background: var(--accent); border-color: var(--accent); color: #fff; }
.chip[aria-pressed="true"] .count { color: rgba(255, 255, 255, .8); }
.panel { background: var(--surface); border: 1px solid var(--line); border-radius: var(--radius); box-shadow: var(--shadow); margin-bottom: 18px; overflow: hidden; }
.panel-head { display: flex; align-items: center; gap: 10px; padding: 14px 18px; border-bottom: 1px solid var(--line); }
.panel-head h2 { font-size: 15px; margin: 0; font-weight: 650; }
.panel-head .tally { background: var(--idle-soft); color: var(--muted); border-radius: 99px; padding: 0 9px; font-size: 12.5px; font-weight: 600; font-variant-numeric: tabular-nums; }
.panel-head .aside { margin-left: auto; color: var(--faint); font-size: 12.5px; }
.panel.attention { border-color: color-mix(in srgb, var(--warn) 45%, var(--line)); }
.panel.attention .panel-head { background: var(--warn-soft); }
.panel.attention .panel-head h2 { color: var(--warn); }
.panel.attention .tally { background: var(--surface); color: var(--warn); }
.dot { width: 9px; height: 9px; border-radius: 50%; background: var(--tone, var(--idle)); flex: none; }
.rows { list-style: none; margin: 0; padding: 0; }
.row { display: grid; grid-template-columns: minmax(0, 2.4fr) minmax(0, 1.1fr) minmax(0, 1.3fr) auto; gap: 14px; align-items: center;
  padding: 12px 18px; border-top: 1px solid var(--line); }
.row:first-child { border-top: 0; }
.row:hover { background: var(--surface-2); }
.who { min-width: 0; }
.who .title { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.who .ref { font-size: 12.5px; color: var(--muted); display: flex; gap: 10px; flex-wrap: wrap; }
.mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12.5px; }
.cell-muted { color: var(--muted); font-size: 13px; min-width: 0; }
.cell-muted .sub { display: block; color: var(--faint); font-size: 12px; margin-top: 3px; }
.pill { display: inline-flex; align-items: center; gap: 6px; border-radius: 99px; padding: 2px 10px; font-size: 12.5px; font-weight: 600;
  background: var(--tone-soft, var(--idle-soft)); color: var(--tone, var(--idle)); white-space: nowrap; }
.pill::before { content: ""; width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.tone-ok { --tone: var(--ok); --tone-soft: var(--ok-soft); }
.tone-bad { --tone: var(--bad); --tone-soft: var(--bad-soft); }
.tone-warn { --tone: var(--warn); --tone-soft: var(--warn-soft); }
.tone-live { --tone: var(--live); --tone-soft: var(--live-soft); }
.tone-idle { --tone: var(--idle); --tone-soft: var(--idle-soft); }
.tone-accent { --tone: var(--accent); --tone-soft: var(--accent-soft); }
.steps { display: flex; align-items: center; gap: 4px; }
.steps span { height: 6px; flex: 1; min-width: 10px; max-width: 34px; border-radius: 99px; background: var(--idle-soft); }
.steps span.done { background: color-mix(in srgb, var(--accent) 45%, var(--idle-soft)); }
.steps span.here { background: var(--accent); }
.status-name { font-size: 12.5px; color: var(--muted); margin-top: 4px; display: block; }
.action { font-size: 13px; color: var(--muted); }
.progress { height: 6px; border-radius: 99px; background: var(--live-soft); overflow: hidden; margin-top: 6px; }
.progress > span { display: block; height: 100%; background: var(--live); }
.spinner { width: 16px; height: 16px; border-radius: 50%; border: 2px solid var(--live-soft); border-top-color: var(--live); animation: spin 1s linear infinite; flex: none; }
@keyframes spin { to { transform: rotate(360deg); } }
.empty { padding: 16px 18px; color: var(--muted); display: flex; gap: 10px; align-items: center; }
.empty .dot { --tone: var(--ok); }
details.panel > summary { list-style: none; cursor: pointer; }
details.panel > summary::-webkit-details-marker { display: none; }
details.panel > summary .chev { margin-left: auto; color: var(--faint); font-size: 18px; line-height: 1; transition: transform .15s; }
details.panel[open] > summary .chev { transform: rotate(90deg); }
details.panel:not([open]) > summary { border-bottom: 0; }
.timeline { list-style: none; margin: 0; padding: 0; }
.event { display: grid; grid-template-columns: 10px minmax(0, 1fr) auto; gap: 12px; align-items: start; padding: 10px 18px; border-top: 1px solid var(--line); }
.event:first-child { border-top: 0; }
.event:hover { background: var(--surface-2); }
.event > .dot { margin-top: 6px; }
.event .body { min-width: 0; }
.event .what { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.event .meta { color: var(--faint); font-size: 12.5px; margin-top: 2px; }
.more { display: block; width: 100%; border: 0; border-top: 1px solid var(--line); background: transparent; color: var(--accent);
  padding: 11px; font: inherit; font-weight: 600; cursor: pointer; }
.more:hover { background: var(--surface-2); }
.layout { display: grid; grid-template-columns: minmax(0, 1fr) minmax(340px, 420px); gap: 18px; align-items: start; }
.side { position: sticky; top: 84px; }
.side .panel { display: flex; flex-direction: column; max-height: calc(100vh - 108px); margin-bottom: 0; }
.side .timeline { overflow-y: auto; flex: 1; }
.side .panel-head { padding-top: 16px; padding-bottom: 16px; }
.side .event .what { white-space: normal; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
footer { color: var(--faint); font-size: 12.5px; text-align: center; margin-top: 8px; }
@media (max-width: 1100px) {
  .layout { grid-template-columns: minmax(0, 1fr); }
  .side { position: static; }
  .side .panel { max-height: none; }
}
@media (max-width: 980px) {
  .kpis { grid-template-columns: repeat(3, minmax(0, 1fr)); }
}
@media (max-width: 720px) {
  .topbar-inner, main { padding-left: 14px; padding-right: 14px; }
  main { padding-top: 18px; }
  .kpis { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; margin-bottom: 14px; }
  .kpi { padding: 10px 10px 10px 14px; gap: 2px; }
  .kpi .label { font-size: 11px; letter-spacing: .02em; }
  .kpi .value { font-size: 21px; }
  .kpi .hint { display: none; }
  .headline { font-size: 19px; }
  .subline { margin-bottom: 14px; }
  .filters { flex-wrap: nowrap; overflow-x: auto; margin: 0 -14px 16px; padding: 0 14px 2px; scrollbar-width: none; }
  .filters::-webkit-scrollbar { display: none; }
  .chip { flex: none; }
  .row { grid-template-columns: minmax(0, 1fr); gap: 6px; padding: 12px 14px; }
  .row .wide-only, .row .spinner { display: none; }
  .row .who .title { white-space: normal; }
  .row .cell-muted { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; }
  .row .cell-muted .sub { display: inline; margin-top: 0; }
  .event { padding: 10px 14px; }
  .board-name { display: none; }
  .panel-head .aside { display: none; }
}
</style>
</head>
<body>
<div class="topbar">
  <div class="topbar-inner">
    <div class="brand">
      <div class="logo" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.4" stroke-linecap="round"><path d="M4 7h7M4 12h11M4 17h16"/></svg></div>
      <span class="brand-name">boardwright</span>
      <span class="board-name" id="board">Loading…</span>
    </div>
    <div class="live"><span class="pulse" id="pulse"></span><span id="updated">Connecting…</span></div>
  </div>
</div>
<main>
  <div class="banner" id="banner" role="alert"></div>
  <div class="layout">
  <div class="primary">
  <h1 class="headline" id="headline">Reading the board…</h1>
  <p class="subline" id="subline"></p>
  <section class="kpis" id="kpis" aria-label="Key figures"></section>
  <nav class="filters" id="filters" aria-label="Filter by repository"></nav>
  <section class="panel attention" id="attention-panel" hidden>
    <div class="panel-head"><span class="dot tone-warn"></span><h2>Needs you</h2><span class="tally" id="attention-count"></span><span class="aside">Nothing moves until a person acts</span></div>
    <ul class="rows" id="attention"></ul>
  </section>
  <section class="panel">
    <div class="panel-head"><span class="dot tone-live"></span><h2>Running now</h2><span class="tally" id="running-count"></span></div>
    <ul class="rows" id="running"></ul>
  </section>
  <section class="panel">
    <div class="panel-head"><span class="dot tone-accent"></span><h2>Queue</h2><span class="tally" id="queue-count"></span><span class="aside">Released issues, furthest along first</span></div>
    <ul class="rows" id="queue"></ul>
  </section>
  <details class="panel" id="done-panel">
    <summary class="panel-head"><span class="dot tone-ok"></span><h2 id="done-title">Done</h2><span class="tally" id="done-count"></span><span class="chev" aria-hidden="true">›</span></summary>
    <ul class="rows" id="done"></ul>
  </details>
  </div>
  <aside class="side">
  <section class="panel">
    <div class="panel-head"><span class="dot tone-idle"></span><h2>Recent activity</h2><span class="tally" id="activity-count"></span></div>
    <ol class="timeline" id="activity"></ol>
    <button class="more" id="activity-more" type="button" hidden></button>
  </section>
  </aside>
  </div>
  <footer id="footer"></footer>
</main>
<script>
"use strict";
const REFRESH_MS = 60000;
const ACTIVITY_SHOWN = 10;
const REPOSITORY = /^[A-Za-z0-9_.-]+\\/[A-Za-z0-9_.-]+$/;
const EVENT_TONE = { started: "live", succeeded: "ok", failed: "bad", blocked: "warn", denied: "bad", paused: "warn", "gave-up": "bad", stale: "warn" };
const NEEDS = {
  "blocked": ["The agent asked a question", "Answer it on the issue, then add the trigger label again."],
  "denied": ["The change touched a denied path", "Check the paths on the issue, then add the trigger label again."],
  "gave-up": ["The pipeline gave up", "Read the last attempts; delete the give-up comment to try again."],
  "merge-held": ["Merge held", "Fix what the audit lists, or merge it by hand."],
};
const MERGE_CODES = {
  "denied-paths": "paths only a person merges", "too-large": "too large to merge on its own", "conflicts": "conflicts with the base",
  "checks-failing": "checks failing", "unresolved-threads": "unresolved review threads", "review-changes": "the review asks for changes",
  "verify-failed": "verify failed", "draft": "draft", "opted-out": "held by a label",
};

let latest = null;
let filter = decodeURIComponent((location.hash.match(/repo=([^&]+)/) || [])[1] || "");
let showAllActivity = false;
let dropOwner = false;
let fetchedAt = 0;
let failing = false;

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) { node.className = className; }
  if (text !== undefined) { node.textContent = String(text); }
  return node;
}

function link(text, href, className) {
  if (!href) { return element("span", className || "", text); }
  const anchor = element("a", className || "", text);
  anchor.href = href;
  anchor.target = "_blank";
  anchor.rel = "noopener noreferrer";
  return anchor;
}

function sharesOneOwner(status) {
  const owners = new Set(status.items.map((item) => item.issue.repository)
    .concat(status.recentRuns.map((run) => run.issue.repository))
    .map((repository) => REPOSITORY.test(repository) ? repository.split("/")[0] : ""));
  return owners.size === 1 && !owners.has("");
}

function shortName(repository) {
  return dropOwner && REPOSITORY.test(repository) ? repository.split("/")[1] : repository;
}

function issueUrl(issue) {
  return REPOSITORY.test(issue.repository) ? "https://github.com/" + issue.repository + "/issues/" + Number(issue.number) : "";
}

function pullUrl(url) {
  return typeof url === "string" && url.startsWith("https://github.com/") ? url : "";
}

function issueLink(issue) {
  const anchor = link(shortName(issue.repository) + "#" + Number(issue.number), issueUrl(issue), "mono");
  anchor.title = issue.repository + "#" + Number(issue.number);
  return anchor;
}

function ago(iso) {
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (minutes < 1) { return "just now"; }
  if (minutes < 60) { return minutes + " min ago"; }
  const hours = Math.round(minutes / 60);
  if (hours < 48) { return hours + " h ago"; }
  return Math.round(hours / 24) + " d ago";
}

function plural(count, noun) {
  return count + " " + noun + (count === 1 ? "" : "s");
}

function pill(text, tone) {
  return element("span", "pill tone-" + tone, text);
}

function eventOf(item) {
  // A started run that is no longer in flight died without an outcome; the next tick retries it.
  return item.lastRun.event === "started" && !item.isInFlight ? "stale" : item.lastRun.event;
}

function matches(issue) {
  return filter === "" || issue.repository === filter;
}

function who(item) {
  const node = element("div", "who");
  node.append(element("div", "title", item.title));
  const ref = element("div", "ref");
  ref.append(issueLink(item.issue));
  if (item.pullRequest) { ref.append(link("PR #" + Number(item.pullRequest.number), pullUrl(item.pullRequest.url), "mono")); }
  node.append(ref);
  return node;
}

function lastRunCell(item, className) {
  const cell = element("div", "cell-muted " + (className || ""));
  if (!item.lastRun) {
    cell.append(pill("not started", "idle"));
    return cell;
  }
  const event = eventOf(item);
  cell.append(pill(event, EVENT_TONE[event] || "idle"));
  cell.append(element("span", "sub", item.lastRun.stage + " · attempt " + item.lastRun.attempt + " · " + ago(item.lastRun.recordedAt)));
  return cell;
}

function steps(status, item) {
  const cell = element("div", "cell-muted wide-only");
  const bar = element("div", "steps");
  const position = status.statuses.indexOf(item.status);
  status.statuses.forEach((name, index) => {
    const step = element("span", index < position ? "done" : (index === position ? "here" : ""));
    step.title = name;
    bar.append(step);
  });
  cell.append(bar, element("span", "status-name", item.status === null ? "No status" : item.status));
  return cell;
}

function emptyRow(text) {
  const row = element("li", "empty");
  row.append(element("span", "dot"), element("span", "", text));
  return row;
}

function attentionRows(items) {
  return items.map((item) => {
    const reason = item.needsPerson.reason;
    const need = NEEDS[reason] || ["Waiting for a person", ""];
    const onPull = reason === "merge-held" && item.pullRequest;
    const row = element("li", "row");
    const cause = element("div", "cell-muted");
    cause.append(pill(need[0], reason === "merge-held" ? "warn" : "bad"));
    const codes = item.needsPerson.codes.map((code) => MERGE_CODES[code] || code);
    if (codes.length > 0) { cause.append(element("span", "sub", codes.join(" · "))); }
    row.append(who(item), cause, element("div", "action wide-only", need[1]),
      link(onPull ? "Open the PR" : "Open the issue", onPull ? pullUrl(item.pullRequest.url) : issueUrl(item.issue)));
    return row;
  });
}

function runningRows(items) {
  return items.map((item) => {
    const run = item.inFlight;
    const total = Math.max(1, new Date(run.timeoutAt).getTime() - new Date(run.startedAt).getTime());
    const spent = Date.now() - new Date(run.startedAt).getTime();
    const row = element("li", "row");
    const stage = element("div", "cell-muted");
    stage.append(pill(run.stage + " · attempt " + run.attempt, "live"));
    const time = element("div", "cell-muted wide-only", "Started " + ago(run.startedAt) + " · times out in "
      + Math.max(0, Math.round((total - spent) / 60000)) + " min");
    const bar = element("div", "progress");
    const fill = element("span");
    fill.style.width = Math.min(100, Math.max(2, Math.round(spent / total * 100))) + "%";
    bar.append(fill);
    time.append(bar);
    row.append(who(item), stage, time, element("span", "spinner"));
    return row;
  });
}

function queueRows(status, items) {
  return items.map((item) => {
    const row = element("li", "row");
    row.append(who(item), steps(status, item), lastRunCell(item), element("span"));
    return row;
  });
}

function doneRows(items) {
  return items.map((item) => {
    const row = element("li", "row");
    row.append(who(item), lastRunCell(item, "wide-only"), element("span", "wide-only"), pill("closed " + ago(item.lastRun.recordedAt), "ok"));
    return row;
  });
}

function activityRows(runs) {
  return runs.map((run) => {
    const tone = EVENT_TONE[run.event] || "idle";
    const row = element("li", "event");
    const body = element("div", "body");
    const what = element("div", "what");
    what.append(issueLink(run.issue), " " + run.title);
    body.append(what, element("div", "meta", run.stage + " · attempt " + run.attempt + " · " + ago(run.recordedAt)));
    row.append(element("span", "dot tone-" + tone), body, pill(run.event, tone));
    return row;
  });
}

function kpi(label, value, hint, tone, meter) {
  const node = element("div", "kpi tone-" + tone);
  node.append(element("span", "label", label), element("span", "value", value));
  if (meter !== undefined) {
    const bar = element("div", "meter");
    const fill = element("span");
    fill.style.width = meter + "%";
    bar.append(fill);
    node.append(bar);
  }
  node.append(element("span", "hint", hint));
  return node;
}

function recency(item) {
  return item.lastRun ? new Date(item.lastRun.recordedAt).getTime() : -Infinity;
}

function renderFilters(status) {
  const counts = new Map();
  for (const item of status.items) {
    if (item.isOpen) { counts.set(item.issue.repository, (counts.get(item.issue.repository) || 0) + 1); }
  }
  const names = Array.from(counts.keys()).sort();
  if (filter !== "" && !counts.has(filter)) { names.push(filter); }
  const chip = (name, text, count) => {
    const button = element("button", "chip", text);
    button.type = "button";
    button.setAttribute("aria-pressed", String(filter === name));
    button.append(element("span", "count", count));
    button.addEventListener("click", () => {
      filter = filter === name ? "" : name;
      history.replaceState(null, "", filter === "" ? location.pathname : "#repo=" + encodeURIComponent(filter));
      render(latest);
    });
    return button;
  };
  const open = status.items.filter((item) => item.isOpen).length;
  document.getElementById("filters").replaceChildren(chip("", "All repositories", open),
    ...names.map((name) => chip(name, shortName(name), counts.get(name) || 0)));
}

function headline(attention, running) {
  if (attention.length > 0) { return plural(attention.length, "item") + (attention.length === 1 ? " needs" : " need") + " you"; }
  if (running.length > 0) { return plural(running.length, "run") + " in progress"; }
  return "All quiet: nothing needs you";
}

function render(status) {
  latest = status;
  dropOwner = sharesOneOwner(status);
  const items = status.items.filter((item) => matches(item.issue));
  const open = items.filter((item) => item.isOpen);
  const attention = open.filter((item) => item.needsPerson);
  const running = open.filter((item) => item.inFlight);
  const order = (item) => {
    const index = status.statuses.indexOf(item.status);
    return index === -1 ? -1 : index;
  };
  const queue = open.filter((item) => !item.needsPerson && !item.inFlight)
    .sort((left, right) => order(right) - order(left) || recency(right) - recency(left));
  const done = items.filter((item) => item.isDoneInWindow).sort((left, right) => recency(right) - recency(left));
  const runs = status.recentRuns.filter((run) => matches(run.issue));
  const totals = status.counts.runsInWindow;
  const ended = totals.succeeded + totals.failed + totals.blocked + totals.denied;
  const rate = ended === 0 ? null : Math.round(totals.succeeded / ended * 100);

  document.getElementById("board").textContent = status.boardTitle;
  document.title = (attention.length > 0 ? "(" + attention.length + ") " : "") + "boardwright · " + status.boardTitle;
  document.getElementById("headline").textContent = headline(attention, running);
  document.getElementById("subline").textContent = (filter === "" ? "" : shortName(filter) + " · ")
    + plural(queue.length, "item") + " in the queue · "
    + (status.lastRunAt ? "last activity " + ago(status.lastRunAt) : "no activity yet");

  document.getElementById("kpis").replaceChildren(
    kpi("Running", running.length, running.length > 0 ? "agent sessions now" : "nothing running", "live"),
    kpi("Needs you", attention.length, attention.length > 0 ? "waiting for a person" : "nothing to do", attention.length > 0 ? "warn" : "ok"),
    kpi("Queue", queue.length, "released and open", "accent"),
    kpi("Done", done.length, "closed in " + status.windowDays + " days", "ok"),
    kpi("Success", rate === null ? "–" : rate + "%", plural(ended, "run") + " ended in " + status.windowDays + " days",
      rate !== null && rate < 70 ? "bad" : "ok", rate === null ? 0 : rate),
  );
  renderFilters(status);

  document.getElementById("attention-panel").hidden = attention.length === 0;
  document.getElementById("attention-count").textContent = attention.length;
  document.getElementById("attention").replaceChildren(...attentionRows(attention));

  document.getElementById("running-count").textContent = running.length;
  document.getElementById("running").replaceChildren(...(running.length > 0 ? runningRows(running) : [emptyRow("No agent session is running.")]));

  document.getElementById("queue-count").textContent = queue.length;
  document.getElementById("queue").replaceChildren(...(queue.length > 0 ? queueRows(status, queue) : [emptyRow("The queue is empty.")]));

  document.getElementById("done-title").textContent = "Done in the last " + status.windowDays + " days";
  document.getElementById("done-count").textContent = done.length;
  document.getElementById("done").replaceChildren(...(done.length > 0 ? doneRows(done) : [emptyRow("Nothing closed in this window.")]));

  const shown = showAllActivity ? runs : runs.slice(0, ACTIVITY_SHOWN);
  document.getElementById("activity-count").textContent = runs.length;
  document.getElementById("activity").replaceChildren(...(shown.length > 0 ? activityRows(shown) : [emptyRow("No run recorded yet.")]));
  const more = document.getElementById("activity-more");
  more.hidden = runs.length <= ACTIVITY_SHOWN;
  more.textContent = showAllActivity ? "Show the latest " + ACTIVITY_SHOWN : "Show all " + runs.length + " runs";

  document.getElementById("footer").textContent = plural(status.counts.waitingForTrigger, "issue") + " waiting for the trigger label · "
    + status.counts.outsideAllowlist + " outside the allowlist · refreshes every minute · read-only";
  stamp();
}

function stamp() {
  const seconds = Math.round((Date.now() - fetchedAt) / 1000);
  const text = fetchedAt === 0 ? "Connecting…" : "Live · updated " + (seconds < 5 ? "just now" : seconds + " s ago");
  document.getElementById("updated").textContent = failing ? "Offline, retrying" : text;
  document.getElementById("pulse").classList.toggle("is-stale", failing);
}

document.getElementById("activity-more").addEventListener("click", () => {
  showAllActivity = !showAllActivity;
  if (latest) { render(latest); }
});

async function refresh() {
  const banner = document.getElementById("banner");
  try {
    const response = await fetch("/api/status", { cache: "no-store" });
    const body = await response.json();
    if (!response.ok) { throw new Error(body.error || response.statusText); }
    fetchedAt = Date.now();
    failing = false;
    render(body);
    banner.style.display = "none";
  } catch (error) {
    failing = true;
    stamp();
    banner.textContent = "Could not read the status: " + (error instanceof Error ? error.message : String(error));
    banner.style.display = "block";
  }
}

refresh();
setInterval(refresh, REFRESH_MS);
setInterval(stamp, 5000);
</script>
</body>
</html>
`;
