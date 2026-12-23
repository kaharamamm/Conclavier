// The Plan page beside a team lead's chat (H8, D371, D372): the run and its
// steps, the skills in it, where the build is, and what the lead may do. In a
// chat whose roles were set by hand, and in the sample, the team as a map.
// Also the parts around the brief on its page.
//
// The team map shows the roster as it is configured now. The handoff panel
// replays handoffs that are already in the ledger as sample rows: it lights
// up a seat and a line and reads out what the ledger says. It writes nothing,
// counts nothing and calls nobody, and it stops the moment it is paused.

import { $, $$, h, pageZoom, replace, svgElement, svgPath } from "./dom.js";
import { REPLAY_IDLE, flowPaths, replay, replayTexts, seatState, teamCount } from "./logic.js";
import { judgesRow } from "./judges.js";
import { isLeadChat, mayDoBlock, runBox, shownRun } from "./runs.js";
import { skillsRow } from "./skills.js";
import { briefSide } from "./brief.js";
import { decidedSide, hereSide, isBrainstorm } from "./brainstorm.js";
import { hasPlan, planTeam } from "./plan.js";

const STEP_MS = 1_450;
const toneClass = (tone) => (tone === "lead" ? " lead-avatar" : tone === "orch" ? " orch-avatar" : "");

// A seat says in words that it is configured and not connected, so that being
// on the map is never taken for being active.
const seatProps = (seat, className) => ({ class: className, role: "group", "aria-label": seatState(seat), title: `${seatState(seat)} ${seat.modelNote}`, dataset: { seat: seat.id, role: seat.role, connected: String(seat.connected === true) } });

function primaryNode(seat) {
  return h(
    "div",
    seatProps(seat, "node primary"),
    h(
      "div",
      { class: "node-row" },
      h("span", { class: `avatar${toneClass(seat.tone)}`, "aria-hidden": "true", text: seat.avatar }),
      h("div", {}, h("div", { class: "role", text: seat.roleLabel }), h("div", { class: "model", text: seat.model || "No model chosen" })),
    ),
    seat.duty && h("div", { class: "node-footer", text: seat.duty }),
  );
}

function workerNode(seat) {
  return h(
    "div",
    seatProps(seat, "node worker"),
    h("div", { class: "avatar", "aria-hidden": "true", text: seat.avatar }),
    h("div", { class: "model", text: seat.model || "No model" }),
    h("div", { class: "role", text: seat.roleLabel }),
  );
}

const columns = (count) => (count === 1 ? " one" : count === 2 || count === 4 ? " two" : "");

// Draws the lines between the seats from where the seats really are.
function drawLines(map) {
  const svg = $("svg.flow-lines", map);
  if (!svg) return;
  // In the lengths of a style, whatever the text size (D362).
  const zoom = pageZoom();
  const frame = map.getBoundingClientRect();
  const box = (node) => {
    const rect = node.getBoundingClientRect();
    return { x: (rect.left - frame.left) / zoom, y: (rect.top - frame.top) / zoom, w: rect.width / zoom, h: rect.height / zoom };
  };
  const lead = $('.node[data-role="lead"]', map);
  const orchestrator = $('.node[data-role="orchestrator"]', map);
  const workers = $$(".workers .node", map);
  svg.setAttribute("viewBox", `0 0 ${Math.max(1, Math.round(frame.width / zoom))} ${Math.max(1, Math.round(frame.height / zoom))}`);
  svg.style.height = `${Math.round(frame.height / zoom)}px`;
  const active = new Set($$("path.active", svg).map((path) => path.dataset.edge));
  svg.replaceChildren(
    ...flowPaths({ lead: lead ? box(lead) : null, orchestrator: orchestrator ? box(orchestrator) : null, workers: workers.map(box) }).map(({ edge, d }) => {
      const path = svgPath(d, edge);
      if (active.has(edge)) path.classList.add("active");
      return path;
    }),
  );
}

function renderTeam(app) {
  const { current } = app.state.view;
  const conversation = current?.conversation ?? null;
  const map = $("#teamMap");
  if (conversation?.mode !== "orchestra") {
    const run = conversation ? shownRun(app) : null;
    $("#teamCount").textContent = "";
    $("#teamNote").textContent = "";
    map.className = "team-map flat";
    replace(map, run && runBox(app, run));
    return;
  }
  if (isLeadChat(app) && current.team) {
    const run = shownRun(app);
    const lead = current.team.find((seat) => seat.lead);
    $("#teamCount").textContent = lead ? `${lead.roleLabel} leads` : "No lead yet";
    $("#teamNote").textContent = run ? "" : current.team.length > 0 ? "No plan yet. Your message starts it: the lead plans, hands out the steps and checks them." : "A team lead needs at least one AI. Add one with the plus beside the names.";
    map.className = "team-map flat";
    replace(map, run && runBox(app, run));
    return;
  }
  const roster = current.rosters[conversation.mode];
  $("#teamCount").textContent = teamCount(roster, roster.length > 0 && roster.every((seat) => seat.sample));
  $("#teamNote").textContent = "Roles and models are yours to change.";
  const lead = roster.find((seat) => seat.role === "lead");
  const orchestrator = roster.find((seat) => seat.role === "orchestrator");
  const workers = roster.filter((seat) => seat.role === "worker" || seat.role === "specialist");
  map.className = "team-map";
  replace(map, svgElement("flow-lines"), lead && primaryNode(lead), orchestrator && primaryNode(orchestrator), workers.length > 0 && h("div", { class: `workers${columns(workers.length)}` }, workers.map(workerNode)));
  drawLines(map);
}

// ---- the replay -------------------------------------------------------------------
let timer = null;
const stopTimer = () => {
  if (timer !== null) clearInterval(timer);
  timer = null;
};

function renderReplay(app) {
  const { view } = app.state;
  const conversation = view.current?.conversation ?? null;
  const run = view.current?.run ?? null;
  const texts = replayTexts(app.state.replay, run, conversation?.mode ?? null);
  $("#runLabel").textContent = texts.label;
  $("#eventTitle").textContent = texts.title;
  $("#eventDetail").textContent = texts.detail;
  $("#runControls").hidden = !texts.controls;
  $("#play").textContent = texts.play;
  $("#pause").textContent = texts.pause;
  $("#pause").setAttribute("aria-label", app.state.replay.phase === "paused" ? "Resume preview" : "Pause preview");

  const map = $("#teamMap");
  for (const node of $$(".node", map)) node.classList.toggle("active", texts.step !== null && node.dataset.seat === texts.step.node);
  for (const path of $$(".flow-lines path", map)) path.classList.toggle("active", texts.step !== null && path.dataset.edge === texts.step.edge);
}

function step(app, action) {
  const total = app.state.view.current?.run?.steps.length ?? 0;
  app.state.replay = replay(app.state.replay, action, total);
  if (app.state.replay.phase !== "running") stopTimer();
  else if (timer === null) timer = setInterval(() => step(app, "tick"), STEP_MS);
  renderReplay(app);
}

export const replayControls = {
  play: (app) => step(app, "play"),
  pause: (app) => step(app, app.state.replay.phase === "paused" ? "play" : "pause"),
  stop: (app) => step(app, "stop"),
  // Leaving a conversation ends whatever was being replayed in it.
  reset(app) {
    stopTimer();
    app.state.replay = REPLAY_IDLE;
  },
};

// ---- under the plan, and around the brief -----------------------------------------------
export function renderInspector(app) {
  const { current } = app.state.view;
  const lead = isLeadChat(app);
  renderTeam(app);
  // The handoff preview belongs to a team set up by hand, and to the sample.
  $("#handoffBlock").hidden = current?.conversation?.mode !== "orchestra" || lead;
  // The team of a lead's chat is changed at the names in the top row.
  $("#teamBtn").hidden = current?.conversation?.mode !== "orchestra" || lead;
  renderReplay(app);
  const block = $("#sideBlock");
  const here = lead ? hereSide(app) : null;
  const run = lead ? shownRun(app) : null;
  replace(block, here && h("div", { class: "part" }, here), run && judgesRow(app, run), run && skillsRow(run), lead && mayDoBlock(app));
  block.hidden = !lead;

  // Around the brief: who builds it, what was decided, and what its lead may do.
  const builders = hasPlan(app.state.view) ? planTeam(app) : null;
  const more = $("#briefMore");
  const parts = [];
  if (builders) parts.push(h("div", { class: "part" }, h("h2", { text: "Who builds it" }), builders));
  if (isBrainstorm(app)) parts.push(h("div", { class: "part" }, decidedSide(app)));
  const side = briefSide(app);
  if (side) parts.push(side);
  if (builders) parts.push(mayDoBlock(app, current.plan.builders?.lead ?? null));
  // The same editor while nothing of it changed: an open list stays open.
  if (builders && more.contains(builders) && builders.contains(document.activeElement)) return;
  replace(more, parts);
}

// The lines follow the seats when the window changes size.
export function watchTeamMap() {
  const map = $("#teamMap");
  new ResizeObserver(() => drawLines(map)).observe(map);
}
