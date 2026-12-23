// The workspace's tables, as a list of numbered steps.
//
// The number of the last step that was applied is kept in the database file
// itself (PRAGMA user_version). A step is never edited once it has shipped: a
// change to the tables is a new step with the next number. db.mjs applies the
// missing steps in order, each one whole or not at all.
//
// Three things run through every table:
//
//   origin      where a record came from. "local" is something the person did
//               in this app. "fixture" is sample data that came with the app.
//               "import" and "provider" have no writer yet; they are here so
//               that the tables need no rebuild when one arrives.
//   provenance  for a record that came from somewhere else: what it was in its
//               source, and what could not be carried over.
//   nothing is deleted by an ordinary action. Things are archived or removed
//   by a date in a column, so that the ledger and the history keep meaning
//   something. Sample data is the one exception: it can be taken out again.

const ORIGIN = "CHECK (origin IN ('local','fixture','import','provider'))";
const MODE = "CHECK (mode IN ('direct','group','orchestra'))";
const WORK_STATE =
  "CHECK (status IN ('sample','planned','running','waiting_for_user','completed','failed','cancelled','interrupted','unknown'))";

const V1 = `
CREATE TABLE settings (
  key         TEXT PRIMARY KEY,
  value_json  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
) STRICT;

-- One row for each attempt to bring history in from another app. No importer
-- exists yet. The table is here so that an imported record can say which
-- attempt it came from, and so that an import can be previewed, reported on
-- and taken out again.
CREATE TABLE import_batches (
  id                TEXT PRIMARY KEY,
  source_kind       TEXT NOT NULL,
  importer          TEXT NOT NULL,
  importer_version  TEXT NOT NULL,
  archive_path      TEXT,
  archive_sha256    TEXT,
  status            TEXT NOT NULL CHECK (status IN ('previewed','imported','failed','removed')),
  report_json       TEXT,
  started_at        TEXT NOT NULL,
  finished_at       TEXT
) STRICT;

-- What a record was where it came from. Unknown stays NULL: an author that
-- the source did not name is never guessed.
CREATE TABLE provenance (
  id                   TEXT PRIMARY KEY,
  kind                 TEXT NOT NULL CHECK (kind IN ('fixture','import','provider','bridge')),
  source_app           TEXT,
  source_ref           TEXT,
  import_batch_id      TEXT REFERENCES import_batches(id),
  original_id          TEXT,
  original_author      TEXT,
  original_created_at  TEXT,
  content_sha256       TEXT,
  fidelity             TEXT NOT NULL CHECK (fidelity IN ('complete','partial','unknown')),
  loss_notes           TEXT,
  created_at           TEXT NOT NULL
) STRICT;

CREATE TABLE projects (
  id             TEXT PRIMARY KEY,
  name           TEXT NOT NULL,
  instructions   TEXT NOT NULL DEFAULT '',
  origin         TEXT NOT NULL ${ORIGIN},
  provenance_id  TEXT REFERENCES provenance(id),
  position       INTEGER NOT NULL DEFAULT 0,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  archived_at    TEXT
) STRICT;

-- A conversation may belong to no project.
CREATE TABLE conversations (
  id              TEXT PRIMARY KEY,
  project_id      TEXT REFERENCES projects(id),
  title           TEXT NOT NULL,
  topic           TEXT NOT NULL DEFAULT '',
  mode            TEXT NOT NULL ${MODE},
  origin          TEXT NOT NULL ${ORIGIN},
  provenance_id   TEXT REFERENCES provenance(id),
  created_at      TEXT NOT NULL,
  updated_at      TEXT NOT NULL,
  last_opened_at  TEXT,
  archived_at     TEXT
) STRICT;
CREATE INDEX conversations_by_project ON conversations (project_id, archived_at);

-- A way to reach a provider, as the person described it. The columns from
-- discovered_at to capabilities_json are filled in by an adapter that has
-- actually done the thing they name, and by nothing else. This version has no
-- adapter, so they stay NULL and every connection reads "Not connected".
CREATE TABLE connections (
  id                 TEXT PRIMARY KEY,
  label              TEXT NOT NULL,
  provider           TEXT NOT NULL,
  route              TEXT NOT NULL CHECK (route IN ('subscription','api_key','local_runtime','bridge','unspecified')),
  adapter            TEXT,
  notes              TEXT NOT NULL DEFAULT '',
  discovered_at      TEXT,
  authenticated_at   TEXT,
  reachable_at       TEXT,
  verified_at        TEXT,
  last_checked_at    TEXT,
  last_error         TEXT,
  capabilities_json  TEXT,
  origin             TEXT NOT NULL ${ORIGIN},
  position           INTEGER NOT NULL DEFAULT 0,
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL,
  removed_at         TEXT
) STRICT;

-- The models of a connection. "adapter_catalog" rows are what the provider's
-- account really lists; "person_entered" rows are a name somebody typed.
CREATE TABLE connection_models (
  id                 TEXT PRIMARY KEY,
  connection_id      TEXT NOT NULL REFERENCES connections(id),
  model              TEXT NOT NULL,
  source             TEXT NOT NULL CHECK (source IN ('adapter_catalog','person_entered')),
  efforts_json       TEXT,
  capabilities_json  TEXT,
  verified_at        TEXT,
  created_at         TEXT NOT NULL,
  removed_at         TEXT,
  UNIQUE (connection_id, model)
) STRICT;

-- Who takes part in a conversation. Each mode keeps a roster of its own, so
-- changing the mode loses nothing.
CREATE TABLE participants (
  id               TEXT PRIMARY KEY,
  conversation_id  TEXT NOT NULL REFERENCES conversations(id),
  mode             TEXT NOT NULL ${MODE},
  role             TEXT NOT NULL CHECK (role IN ('assistant','member','lead','orchestrator','worker','specialist')),
  role_label       TEXT NOT NULL,
  duty             TEXT NOT NULL DEFAULT '',
  connection_id    TEXT REFERENCES connections(id),
  provider         TEXT NOT NULL DEFAULT '',
  model            TEXT NOT NULL DEFAULT '',
  model_source     TEXT NOT NULL CHECK (model_source IN ('person_entered','adapter_catalog','preset')),
  effort           TEXT,
  position         INTEGER NOT NULL,
  origin           TEXT NOT NULL ${ORIGIN},
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL,
  removed_at       TEXT
) STRICT;
CREATE INDEX participants_by_roster ON participants (conversation_id, mode, removed_at, position);

-- A roster that can be applied to a conversation. The ones that came with the
-- app are marked, and are as editable as any other.
CREATE TABLE presets (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  mode             TEXT NOT NULL ${MODE},
  definition_json  TEXT NOT NULL,
  seeded           INTEGER NOT NULL DEFAULT 0,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL,
  removed_at       TEXT
) STRICT;

CREATE TABLE messages (
  id               TEXT PRIMARY KEY,
  conversation_id  TEXT NOT NULL REFERENCES conversations(id),
  seq              INTEGER NOT NULL,
  parent_id        TEXT REFERENCES messages(id),
  author_kind      TEXT NOT NULL CHECK (author_kind IN ('person','participant','system','unknown')),
  participant_id   TEXT REFERENCES participants(id),
  author_label     TEXT NOT NULL,
  model_label      TEXT,
  body             TEXT NOT NULL,
  meta_json        TEXT,
  delivery         TEXT NOT NULL CHECK (delivery IN ('local_only','sent','failed','received','imported','sample')),
  origin           TEXT NOT NULL ${ORIGIN},
  provenance_id    TEXT REFERENCES provenance(id),
  created_at       TEXT NOT NULL,
  UNIQUE (conversation_id, seq)
) STRICT;

-- A file the workspace knows about: something attached to a message, or
-- something kept in a project's library. The file itself stays where it is
-- ("linked"); what is kept here is where it was, what it was, and whether it
-- is still there. "none" is a file that is only known by name, such as an
-- attachment an export mentions and does not contain.
CREATE TABLE assets (
  id                    TEXT PRIMARY KEY,
  project_id            TEXT REFERENCES projects(id),
  conversation_id       TEXT REFERENCES conversations(id),
  kind                  TEXT NOT NULL CHECK (kind IN ('attachment','artifact')),
  display_name          TEXT NOT NULL,
  description           TEXT NOT NULL DEFAULT '',
  storage               TEXT NOT NULL CHECK (storage IN ('linked','managed','none')),
  path                  TEXT,
  media_kind            TEXT NOT NULL CHECK (media_kind IN ('image','audio','video','document','other')),
  mime                  TEXT,
  size_bytes            INTEGER,
  sha256                TEXT,
  file_mtime_ms         INTEGER,
  status                TEXT NOT NULL CHECK (status IN ('available','missing','changed','unreadable','never_provided')),
  status_checked_at     TEXT,
  missing_since         TEXT,
  source_task_id        TEXT,
  source_connection_id  TEXT,
  source_model          TEXT,
  origin                TEXT NOT NULL ${ORIGIN},
  provenance_id         TEXT REFERENCES provenance(id),
  created_at            TEXT NOT NULL,
  updated_at            TEXT NOT NULL,
  CHECK ((storage = 'none') = (path IS NULL))
) STRICT;
CREATE INDEX assets_by_project ON assets (project_id);
CREATE INDEX assets_by_conversation ON assets (conversation_id);

CREATE TABLE message_assets (
  message_id  TEXT NOT NULL REFERENCES messages(id),
  asset_id    TEXT NOT NULL REFERENCES assets(id),
  position    INTEGER NOT NULL,
  PRIMARY KEY (message_id, asset_id)
) STRICT;

-- What has been typed and not yet saved as a message.
CREATE TABLE drafts (
  conversation_id  TEXT PRIMARY KEY REFERENCES conversations(id),
  body             TEXT NOT NULL,
  updated_at       TEXT NOT NULL
) STRICT;

CREATE TABLE draft_assets (
  conversation_id  TEXT NOT NULL REFERENCES conversations(id),
  asset_id         TEXT NOT NULL REFERENCES assets(id),
  position         INTEGER NOT NULL,
  PRIMARY KEY (conversation_id, asset_id)
) STRICT;

-- One piece of delegated work and the tasks inside it. Nothing in this
-- version starts one: the only rows are sample data, with status "sample".
CREATE TABLE runs (
  id               TEXT PRIMARY KEY,
  conversation_id  TEXT NOT NULL REFERENCES conversations(id),
  mode             TEXT NOT NULL ${MODE},
  title            TEXT NOT NULL DEFAULT '',
  status           TEXT NOT NULL ${WORK_STATE},
  origin           TEXT NOT NULL ${ORIGIN},
  created_at       TEXT NOT NULL,
  started_at       TEXT,
  ended_at         TEXT
) STRICT;

CREATE TABLE tasks (
  id                   TEXT PRIMARY KEY,
  run_id               TEXT NOT NULL REFERENCES runs(id),
  parent_task_id       TEXT REFERENCES tasks(id),
  message_id           TEXT REFERENCES messages(id),
  from_participant_id  TEXT REFERENCES participants(id),
  to_participant_id    TEXT REFERENCES participants(id),
  from_label           TEXT NOT NULL DEFAULT '',
  to_label             TEXT NOT NULL DEFAULT '',
  title                TEXT NOT NULL,
  brief                TEXT NOT NULL,
  context_json         TEXT,
  status               TEXT NOT NULL ${WORK_STATE},
  result_summary       TEXT,
  position             INTEGER NOT NULL,
  origin               TEXT NOT NULL ${ORIGIN},
  created_at           TEXT NOT NULL,
  dispatched_at        TEXT,
  acknowledged_at      TEXT,
  ended_at             TEXT
) STRICT;
CREATE INDEX tasks_by_run ON tasks (run_id, position);

-- The activity ledger. A row is written in the same step as the change it
-- describes, and is never changed afterwards. The ids it names are kept as
-- plain text, so a row still reads whatever becomes of the thing it names.
CREATE TABLE events (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  at               TEXT NOT NULL,
  origin           TEXT NOT NULL ${ORIGIN},
  actor            TEXT NOT NULL,
  type             TEXT NOT NULL,
  project_id       TEXT,
  conversation_id  TEXT,
  run_id           TEXT,
  task_id          TEXT,
  subject_id       TEXT,
  summary          TEXT NOT NULL,
  data_json        TEXT
) STRICT;
CREATE INDEX events_by_conversation ON events (conversation_id, id);
CREATE INDEX events_by_project ON events (project_id, id);

CREATE TRIGGER events_are_never_changed BEFORE UPDATE ON events
BEGIN
  SELECT RAISE(ABORT, 'the activity ledger is append-only');
END;

-- Only sample rows can be taken out again.
CREATE TRIGGER events_are_never_deleted BEFORE DELETE ON events
WHEN OLD.origin <> 'fixture'
BEGIN
  SELECT RAISE(ABORT, 'the activity ledger is append-only');
END;

-- One thing somebody measured or reported about usage. Five kinds that are
-- never added to one another: tokens a request or thread used, how full a
-- context is, a subscription's quota and its reset, money or credits billed,
-- and what a local runtime cost this computer.
--
-- origin says who is speaking. Only "provider_reported" is a provider's own
-- account of itself, and nothing in this version can write one.
CREATE TABLE usage_observations (
  id               TEXT PRIMARY KEY,
  kind             TEXT NOT NULL CHECK (kind IN ('tokens','context','quota','credits','local_resource')),
  origin           TEXT NOT NULL CHECK (origin IN ('provider_reported','app_measured','fixture','import')),
  certainty        TEXT NOT NULL CHECK (certainty IN ('reported','estimated','unavailable')),
  scope            TEXT NOT NULL CHECK (scope IN ('request','conversation','run','project','connection')),
  project_id       TEXT,
  conversation_id  TEXT,
  run_id           TEXT,
  task_id          TEXT,
  connection_id    TEXT,
  unit             TEXT NOT NULL,
  value            REAL,
  detail_json      TEXT,
  source_label     TEXT NOT NULL,
  observed_at      TEXT NOT NULL,
  recorded_at      TEXT NOT NULL,
  CHECK ((certainty = 'unavailable') = (value IS NULL))
) STRICT;
CREATE INDEX usage_by_conversation ON usage_observations (conversation_id, kind);
`;

// Step 2 (O2-A): one request to an adapter, from the moment it is made to the
// one way it ended.
//
// A request is the app's own record of something it handed, or meant to hand,
// to an adapter. It is not what a provider says happened: it is what this
// computer saw. The columns keep three things apart that are easily run
// together:
//
//   whether it was handed over   dispatched_at is set, or it is not
//   how the app saw it end       status, with a reason
//   whether a stop was confirmed stop_confirmed, where a stop was asked for
//
// The table holds what the tables of step 1 had no place for, and guards it
// in the file itself, so that it holds for any code that opens it:
//
//   - one conversation has at most one request that has not ended;
//   - a request that has ended is never changed again, and none is deleted;
//   - "completed" always has the reply it completed with;
//   - an outcome that is not known belongs only to something that was handed
//     over, and a request still waiting was not handed over.
//
// The text received so far is kept in partial_text while the request runs, so
// that a program that dies in the middle leaves what it had. When the request
// ends, what was received becomes a message, and reply_message_id names it.
const REQUEST_ENDED = "('completed','failed','cancelled','interrupted','unknown')";

const V2 = `
CREATE TABLE requests (
  id                 TEXT PRIMARY KEY,
  conversation_id    TEXT NOT NULL REFERENCES conversations(id),
  message_id         TEXT NOT NULL REFERENCES messages(id),
  reply_message_id   TEXT REFERENCES messages(id),
  retry_of           TEXT REFERENCES requests(id),
  participant_id     TEXT REFERENCES participants(id),
  connection_id      TEXT NOT NULL REFERENCES connections(id),
  adapter            TEXT NOT NULL,
  simulated          INTEGER NOT NULL CHECK (simulated IN (0, 1)),
  model              TEXT NOT NULL,
  effort_requested   TEXT,
  effort_applied     TEXT,
  owner_instance     TEXT NOT NULL,
  status             TEXT NOT NULL CHECK (status IN ('queued','dispatched','acknowledged','receiving','completed','failed','cancelled','interrupted','unknown')),
  reason             TEXT,
  detail             TEXT,
  error_code         TEXT,
  stop_requested_at  TEXT,
  stop_confirmed     INTEGER CHECK (stop_confirmed IN (0, 1)),
  input_json         TEXT NOT NULL,
  input_chars        INTEGER NOT NULL,
  limits_json        TEXT NOT NULL,
  received_chars     INTEGER NOT NULL DEFAULT 0,
  partial_text       TEXT,
  provider_ref       TEXT,
  created_at         TEXT NOT NULL,
  dispatched_at      TEXT,
  acknowledged_at    TEXT,
  first_content_at   TEXT,
  ended_at           TEXT,
  CHECK ((status IN ${REQUEST_ENDED}) = (ended_at IS NOT NULL)),
  CHECK (status <> 'queued' OR dispatched_at IS NULL),
  CHECK (status NOT IN ('dispatched','acknowledged','receiving','completed','unknown') OR dispatched_at IS NOT NULL),
  CHECK (status <> 'completed' OR reply_message_id IS NOT NULL),
  CHECK (status NOT IN ('acknowledged','receiving') OR acknowledged_at IS NOT NULL)
) STRICT;
CREATE INDEX requests_by_conversation ON requests (conversation_id, created_at);
CREATE INDEX requests_by_message ON requests (message_id);
CREATE INDEX requests_by_reply ON requests (reply_message_id);
CREATE INDEX requests_by_dispatch ON requests (dispatched_at);

-- At most one request of a conversation has not ended.
CREATE UNIQUE INDEX requests_one_open ON requests (conversation_id) WHERE ended_at IS NULL;

CREATE TRIGGER requests_end_once BEFORE UPDATE ON requests
WHEN OLD.ended_at IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'a request that has ended is not changed');
END;

CREATE TRIGGER requests_are_kept BEFORE DELETE ON requests
BEGIN
  SELECT RAISE(ABORT, 'a request is never deleted');
END;
`;

// Step 3 (the Codex session host): coding sessions, their turns, and the
// questions asked in them.
//
// A coding session is an agent working in one folder over many turns. It is
// not a conversation and none of its rows is a request: a session has a
// folder of its own, made for it by this app; a turn is one task given to it;
// an approval is a question it asked, and what the app answered.
//
// What the file itself guards, for any code that opens it:
//
//   - at most one coding session of a runtime is open at a time, and no two
//     sessions have the same folder;
//   - at most one turn of a session has not ended; an ended turn, a closed
//     session and a decided approval are never changed again; none is deleted;
//   - "completed" and "unknown" belong only to a turn that was given to Codex;
//   - an approval is "accepted" only by the person, and only with "accept" as
//     the answer that was given.
//
// No credential, no account and no token is kept here. Codex keeps its own
// sign-in, in its own folder; this app never reads it.
const TURN_ENDED = "('completed','failed','cancelled','interrupted','unknown')";

const V3 = `
CREATE TABLE coding_sessions (
  id                 TEXT PRIMARY KEY,
  connection_id      TEXT NOT NULL REFERENCES connections(id),
  runtime            TEXT NOT NULL,
  simulated          INTEGER NOT NULL CHECK (simulated IN (0, 1)),
  title              TEXT NOT NULL,
  workspace_path     TEXT NOT NULL UNIQUE,
  thread_id          TEXT,
  owner_instance     TEXT NOT NULL,
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL,
  closed_at          TEXT,
  close_reason       TEXT,
  CHECK ((closed_at IS NULL) = (close_reason IS NULL))
) STRICT;
CREATE UNIQUE INDEX coding_sessions_one_open ON coding_sessions (runtime) WHERE closed_at IS NULL;

CREATE TRIGGER coding_sessions_close_once BEFORE UPDATE ON coding_sessions
WHEN OLD.closed_at IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'a coding session that is closed is not changed');
END;

CREATE TRIGGER coding_sessions_are_kept BEFORE DELETE ON coding_sessions
BEGIN
  SELECT RAISE(ABORT, 'a coding session is never deleted');
END;

CREATE TABLE coding_turns (
  id                 TEXT PRIMARY KEY,
  session_id         TEXT NOT NULL REFERENCES coding_sessions(id),
  seq                INTEGER NOT NULL,
  input              TEXT NOT NULL,
  owner_instance     TEXT NOT NULL,
  status             TEXT NOT NULL CHECK (status IN ('queued','dispatched','running','completed','failed','cancelled','interrupted','unknown')),
  reason             TEXT,
  detail             TEXT,
  codex_turn_id      TEXT,
  output_text        TEXT NOT NULL DEFAULT '',
  items_json         TEXT NOT NULL DEFAULT '[]',
  stop_requested_at  TEXT,
  stop_confirmed     INTEGER CHECK (stop_confirmed IN (0, 1)),
  process_ended      INTEGER NOT NULL DEFAULT 0 CHECK (process_ended IN (0, 1)),
  created_at         TEXT NOT NULL,
  dispatched_at      TEXT,
  started_at         TEXT,
  ended_at           TEXT,
  UNIQUE (session_id, seq),
  CHECK ((status IN ${TURN_ENDED}) = (ended_at IS NOT NULL)),
  CHECK (status <> 'queued' OR dispatched_at IS NULL),
  CHECK (status NOT IN ('dispatched','running','completed','unknown') OR dispatched_at IS NOT NULL),
  CHECK (status <> 'running' OR started_at IS NOT NULL)
) STRICT;
CREATE UNIQUE INDEX coding_turns_one_open ON coding_turns (session_id) WHERE ended_at IS NULL;

CREATE TRIGGER coding_turns_end_once BEFORE UPDATE ON coding_turns
WHEN OLD.ended_at IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'a coding turn that has ended is not changed');
END;

CREATE TRIGGER coding_turns_are_kept BEFORE DELETE ON coding_turns
BEGIN
  SELECT RAISE(ABORT, 'a coding turn is never deleted');
END;

CREATE TABLE coding_approvals (
  id                 TEXT PRIMARY KEY,
  session_id         TEXT NOT NULL REFERENCES coding_sessions(id),
  turn_id            TEXT NOT NULL REFERENCES coding_turns(id),
  method             TEXT NOT NULL,
  kind               TEXT NOT NULL CHECK (kind IN ('command','file_change','network','permissions','user_input','elicitation','other')),
  item_id            TEXT,
  subject_json       TEXT NOT NULL,
  fingerprint        TEXT NOT NULL,
  status             TEXT NOT NULL CHECK (status IN ('pending','accepted','declined','refused','expired','cleared','abandoned')),
  reason             TEXT,
  decided_by         TEXT CHECK (decided_by IN ('person','app')),
  answer             TEXT CHECK (answer IN ('accept','decline','cancel','error')),
  created_at         TEXT NOT NULL,
  decided_at         TEXT,
  CHECK ((status = 'pending') = (decided_at IS NULL)),
  CHECK (status <> 'accepted' OR (decided_by = 'person' AND answer = 'accept')),
  CHECK (status <> 'declined' OR (decided_by = 'person' AND answer = 'decline')),
  CHECK (answer <> 'accept' OR status = 'accepted')
) STRICT;
CREATE INDEX coding_approvals_by_turn ON coding_approvals (turn_id, created_at);

CREATE TRIGGER coding_approvals_decide_once BEFORE UPDATE ON coding_approvals
WHEN OLD.decided_at IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'an approval that was decided is not changed');
END;

CREATE TRIGGER coding_approvals_are_kept BEFORE DELETE ON coding_approvals
BEGIN
  SELECT RAISE(ABORT, 'an approval is never deleted');
END;
`;

// Step 4 (H2, D176): a group chat asks several AIs at once, so a
// conversation may have one open request for each of its seats, and not
// only one in all.
const V4 = `
DROP INDEX requests_one_open;
CREATE UNIQUE INDEX requests_one_open_per_seat ON requests (conversation_id, ifnull(participant_id, '')) WHERE ended_at IS NULL;
`;

// Step 5 (H3, D180 to D186): what a project remembers, and what each AI's
// plan said was left of its limits.
//
// A note is the person's or an AI's. A rule is only ever the person's: no AI
// and no document writes one. A note is never deleted: forgotten, it stays on
// record and is never given to an AI again; replaced, it points at the note
// that replaced it. "About you" and the person's own rules may be kept for
// every project (scope 'person'); everything else belongs to one project, or
// to one chat that is in no project.
//
// A limit reading is what a provider reported for one window of one
// connection, with the time it was read here. Only a real adapter writes one.
const V5 = `
CREATE TABLE memory_items (
  id                      TEXT PRIMARY KEY,
  scope                   TEXT NOT NULL CHECK (scope IN ('person','project','conversation')),
  project_id              TEXT REFERENCES projects(id),
  conversation_id         TEXT REFERENCES conversations(id),
  kind                    TEXT NOT NULL CHECK (kind IN ('decided','tried','fact','about_you','rule')),
  body                    TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 600),
  written_by              TEXT NOT NULL CHECK (written_by IN ('person','ai')),
  writer_label            TEXT,
  source_message_id       TEXT REFERENCES messages(id),
  source_conversation_id  TEXT REFERENCES conversations(id),
  pinned                  INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
  state                   TEXT NOT NULL CHECK (state IN ('kept','replaced','forgotten')),
  replaced_by             TEXT REFERENCES memory_items(id),
  seen                    INTEGER NOT NULL DEFAULT 0 CHECK (seen IN (0, 1)),
  created_at              TEXT NOT NULL,
  updated_at              TEXT NOT NULL,
  CHECK (kind <> 'rule' OR written_by = 'person'),
  CHECK ((scope = 'project') = (project_id IS NOT NULL)),
  CHECK ((scope = 'conversation') = (conversation_id IS NOT NULL)),
  CHECK (scope <> 'person' OR kind IN ('about_you','rule')),
  CHECK ((state = 'replaced') = (replaced_by IS NOT NULL))
) STRICT;
CREATE INDEX memory_items_by_scope ON memory_items (scope, project_id, conversation_id, state);

CREATE TRIGGER memory_items_are_kept BEFORE DELETE ON memory_items
BEGIN
  SELECT RAISE(ABORT, 'a note is never deleted; it is forgotten');
END;

CREATE VIRTUAL TABLE memory_search USING fts5(body, content='memory_items', content_rowid='rowid');
CREATE TRIGGER memory_search_insert AFTER INSERT ON memory_items BEGIN
  INSERT INTO memory_search (rowid, body) VALUES (new.rowid, new.body);
END;
CREATE TRIGGER memory_search_update AFTER UPDATE OF body ON memory_items BEGIN
  INSERT INTO memory_search (memory_search, rowid, body) VALUES ('delete', old.rowid, old.body);
  INSERT INTO memory_search (rowid, body) VALUES (new.rowid, new.body);
END;

CREATE TABLE limit_readings (
  connection_id  TEXT NOT NULL REFERENCES connections(id),
  window         TEXT NOT NULL CHECK (length(window) BETWEEN 1 AND 40),
  label          TEXT NOT NULL,
  left_fraction  REAL CHECK (left_fraction IS NULL OR (left_fraction >= 0 AND left_fraction <= 1)),
  resets_at      TEXT,
  read_at        TEXT NOT NULL,
  adapter        TEXT NOT NULL,
  PRIMARY KEY (connection_id, window)
) STRICT;
`;

// Step 6 (H4, D188 to D196): the lead's runs. The tables of O1's sample
// runs are used for real runs too, with what a real run needs added. A run
// belongs to the person's message that started it; its steps are tasks; every
// request of a run (the lead's plan, checks and report, and each step) names
// the run, the task and what it was for. An ask is a question that is the
// person's to answer, never the lead's: it is decided once and kept.
const V6 = `
ALTER TABLE conversations ADD COLUMN lead_participant_id TEXT REFERENCES participants(id);

ALTER TABLE runs ADD COLUMN message_id TEXT REFERENCES messages(id);
ALTER TABLE runs ADD COLUMN lead_participant_id TEXT REFERENCES participants(id);
ALTER TABLE runs ADD COLUMN goal TEXT;
ALTER TABLE runs ADD COLUMN done_when TEXT;
ALTER TABLE runs ADD COLUMN folder TEXT;
ALTER TABLE runs ADD COLUMN limits_json TEXT;
ALTER TABLE runs ADD COLUMN answers_used INTEGER NOT NULL DEFAULT 0;
ALTER TABLE runs ADD COLUMN rounds_used INTEGER NOT NULL DEFAULT 0;
ALTER TABLE runs ADD COLUMN extra_answers INTEGER NOT NULL DEFAULT 0;
ALTER TABLE runs ADD COLUMN quiet_rounds INTEGER NOT NULL DEFAULT 0;
ALTER TABLE runs ADD COLUMN end_reason TEXT;
ALTER TABLE runs ADD COLUMN report_message_id TEXT REFERENCES messages(id);
ALTER TABLE runs ADD COLUMN paused_at TEXT;
ALTER TABLE runs ADD COLUMN owner_instance TEXT;

ALTER TABLE tasks ADD COLUMN tools_json TEXT;
ALTER TABLE tasks ADD COLUMN after_json TEXT;
ALTER TABLE tasks ADD COLUMN request_id TEXT REFERENCES requests(id);
ALTER TABLE tasks ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE tasks ADD COLUMN result_message_id TEXT REFERENCES messages(id);
ALTER TABLE tasks ADD COLUMN check_note TEXT;
ALTER TABLE tasks ADD COLUMN used_json TEXT;

ALTER TABLE requests ADD COLUMN run_id TEXT REFERENCES runs(id);
ALTER TABLE requests ADD COLUMN task_id TEXT REFERENCES tasks(id);
ALTER TABLE requests ADD COLUMN purpose TEXT CHECK (purpose IS NULL OR purpose IN ('lead_plan','lead_check','lead_report','step'));
CREATE INDEX requests_by_run ON requests (run_id) WHERE run_id IS NOT NULL;

CREATE TABLE run_asks (
  id              TEXT PRIMARY KEY,
  run_id          TEXT NOT NULL REFERENCES runs(id),
  task_id         TEXT REFERENCES tasks(id),
  request_id      TEXT REFERENCES requests(id),
  participant_id  TEXT REFERENCES participants(id),
  who             TEXT NOT NULL,
  kind            TEXT NOT NULL CHECK (kind IN ('outside_folder')),
  subject_json    TEXT NOT NULL,
  state           TEXT NOT NULL CHECK (state IN ('open','allowed','refused','withdrawn')),
  decided_by      TEXT CHECK (decided_by IN ('person','app')),
  reason          TEXT,
  created_at      TEXT NOT NULL,
  decided_at      TEXT,
  CHECK ((state = 'open') = (decided_at IS NULL)),
  CHECK (state <> 'allowed' OR decided_by = 'person')
) STRICT;
CREATE INDEX run_asks_by_run ON run_asks (run_id, created_at);

CREATE TRIGGER run_asks_decide_once BEFORE UPDATE ON run_asks
WHEN OLD.decided_at IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'an ask that was decided is not changed');
END;

CREATE TRIGGER run_asks_are_kept BEFORE DELETE ON run_asks
BEGIN
  SELECT RAISE(ABORT, 'an ask is never deleted');
END;
`;

// Step 7, H5: real projects. A project may have one folder of the person's,
// linked by the person, with how to get a copy ready and how to check it. A
// run in that project works in a copy of it, made by this app; the copy's
// changes are brought into the folder only on the person's press, and taken
// back out by a revert. Each check the app ran is kept.
const V7 = `
CREATE TABLE project_folders (
  project_id     TEXT PRIMARY KEY REFERENCES projects(id),
  path           TEXT NOT NULL,
  ready_command  TEXT NOT NULL DEFAULT '',
  ready_dir      TEXT NOT NULL DEFAULT '',
  check_command  TEXT NOT NULL DEFAULT '',
  check_dir      TEXT NOT NULL DEFAULT '',
  linked_at      TEXT NOT NULL,
  updated_at     TEXT NOT NULL
) STRICT;

CREATE TABLE copies (
  id              TEXT PRIMARY KEY,
  project_id      TEXT NOT NULL REFERENCES projects(id),
  run_id          TEXT NOT NULL REFERENCES runs(id),
  place           TEXT NOT NULL,
  source_path     TEXT NOT NULL,
  source_branch   TEXT,
  branch          TEXT NOT NULL,
  base_commit     TEXT,
  state           TEXT NOT NULL CHECK (state IN ('making','ready','failed','brought','undone','removed')),
  failure         TEXT,
  ready_output    TEXT,
  message         TEXT,
  files_json      TEXT,
  conflicts_json  TEXT,
  brought_commit  TEXT,
  undone_commit   TEXT,
  created_at      TEXT NOT NULL,
  ready_at        TEXT,
  brought_at      TEXT,
  undone_at       TEXT,
  removed_at      TEXT
) STRICT;
CREATE UNIQUE INDEX copies_by_run ON copies (run_id);
CREATE INDEX copies_by_project ON copies (project_id, created_at);

CREATE TABLE run_checks (
  id          TEXT PRIMARY KEY,
  run_id      TEXT NOT NULL REFERENCES runs(id),
  task_id     TEXT REFERENCES tasks(id),
  copy_id     TEXT NOT NULL REFERENCES copies(id),
  command     TEXT NOT NULL,
  dir         TEXT NOT NULL DEFAULT '',
  state       TEXT NOT NULL CHECK (state IN ('running','passed','failed','not_run')),
  exit_code   INTEGER,
  summary     TEXT,
  output      TEXT,
  started_at  TEXT NOT NULL,
  ended_at    TEXT
) STRICT;
CREATE INDEX run_checks_by_run ON run_checks (run_id, started_at);

ALTER TABLE runs ADD COLUMN copy_id TEXT;
ALTER TABLE tasks ADD COLUMN files_json TEXT;
ALTER TABLE tasks ADD COLUMN commit_id TEXT;
`;

const V8 = `
CREATE TABLE skills (
  id                TEXT PRIMARY KEY,
  name              TEXT NOT NULL,
  source            TEXT NOT NULL CHECK (source IN ('claude_code','anthropic','project','yours','suggested')),
  source_path       TEXT,
  source_project_id TEXT REFERENCES projects(id),
  source_print      TEXT,
  project_ids_json  TEXT,
  enabled           INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  version           INTEGER NOT NULL,
  uses              INTEGER NOT NULL DEFAULT 0,
  last_used_at      TEXT,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL,
  removed_at        TEXT
) STRICT;
CREATE UNIQUE INDEX skills_by_name ON skills (name) WHERE removed_at IS NULL;

CREATE TABLE skill_versions (
  skill_id     TEXT NOT NULL REFERENCES skills(id),
  version      INTEGER NOT NULL,
  description  TEXT NOT NULL,
  body         TEXT NOT NULL,
  files_json   TEXT NOT NULL DEFAULT '[]',
  made_by      TEXT NOT NULL CHECK (made_by IN ('brought_in','person','suggestion','source_update','restored')),
  note         TEXT,
  created_at   TEXT NOT NULL,
  PRIMARY KEY (skill_id, version)
) STRICT;

CREATE TABLE skill_suggestions (
  id               TEXT PRIMARY KEY,
  run_id           TEXT REFERENCES runs(id),
  conversation_id  TEXT REFERENCES conversations(id),
  skill_id         TEXT REFERENCES skills(id),
  base_version     INTEGER,
  name             TEXT NOT NULL,
  kind             TEXT NOT NULL CHECK (kind IN ('new','change')),
  why              TEXT NOT NULL,
  description      TEXT NOT NULL DEFAULT '',
  body             TEXT NOT NULL,
  by_label         TEXT NOT NULL,
  state            TEXT NOT NULL CHECK (state IN ('waiting','kept','dismissed','stale')),
  created_at       TEXT NOT NULL,
  decided_at       TEXT
) STRICT;
CREATE INDEX skill_suggestions_by_state ON skill_suggestions (state, created_at);

ALTER TABLE tasks ADD COLUMN skills_json TEXT;
`;

// Step 9 (H6, several accounts, D209 to D215): an AI's further accounts are
// further connections of its adapter, each with the name the person gave it
// and the folder of the program's own that holds its sign-in. A connection
// without a folder is the program's usual one. A project says which account
// of an AI it uses, and whether another AI may stand in for it.
const V9 = `
ALTER TABLE connections ADD COLUMN account_name TEXT;
ALTER TABLE connections ADD COLUMN account_dir TEXT;

CREATE TABLE project_accounts (
  project_id     TEXT NOT NULL REFERENCES projects(id),
  adapter        TEXT NOT NULL,
  connection_id  TEXT NOT NULL REFERENCES connections(id),
  stand_ins      INTEGER NOT NULL DEFAULT 0 CHECK (stand_ins IN (0, 1)),
  updated_at     TEXT NOT NULL,
  PRIMARY KEY (project_id, adapter)
) STRICT;
`;

// Step 10 (H6, your Claude Code chats, D216 to D223): a Claude Code session
// brought in is a conversation of a project, like any other. What was read of
// each of Claude Code's files is kept, so that a file that grew is read on
// from where it was left, and the copy of it this app keeps is named. A reply
// of Claude Code is one message; its parts (its words, Claude's thinking,
// each step with its result, the pictures, a helper's own work) are kept in
// the order they happened. A step's result and Claude's thinking are kept
// compressed, and read only when they are opened.
const V10 = `
CREATE TABLE import_sources (
  path             TEXT PRIMARY KEY,
  kind             TEXT NOT NULL CHECK (kind IN ('session','helper','file')),
  session_id       TEXT NOT NULL,
  batch_id         TEXT REFERENCES import_batches(id),
  conversation_id  TEXT REFERENCES conversations(id),
  helper_part_id   TEXT,
  size_read        INTEGER NOT NULL DEFAULT 0,
  tail_sha256      TEXT,
  copy_path        TEXT,
  copy_size        INTEGER NOT NULL DEFAULT 0,
  lines_read       INTEGER NOT NULL DEFAULT 0,
  lines_damaged    INTEGER NOT NULL DEFAULT 0,
  cwd              TEXT,
  title_from       TEXT CHECK (title_from IN ('custom','ai','first')),
  title_set        TEXT,
  state            TEXT NOT NULL CHECK (state IN ('in','changed','unreadable')),
  imported_at      TEXT NOT NULL,
  updated_at       TEXT NOT NULL
) STRICT;
CREATE INDEX import_sources_by_conversation ON import_sources (conversation_id);

CREATE TABLE import_parts (
  id            TEXT PRIMARY KEY,
  message_id    TEXT NOT NULL REFERENCES messages(id),
  helper_of     TEXT REFERENCES import_parts(id),
  position      INTEGER NOT NULL,
  kind          TEXT NOT NULL CHECK (kind IN ('text','thinking','step','picture','helper','asked','note')),
  tool_use_id   TEXT,
  line          TEXT NOT NULL DEFAULT '',
  body          BLOB,
  body_chars    INTEGER NOT NULL DEFAULT 0,
  ok            INTEGER CHECK (ok IN (0, 1)),
  asset_id      TEXT REFERENCES assets(id),
  hidden_lines  INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL
) STRICT;
CREATE INDEX import_parts_by_message ON import_parts (message_id, helper_of, position);
CREATE INDEX import_parts_by_tool ON import_parts (tool_use_id);
`;

// Step 11 (H6, every chat like the Claude desktop app, D226): what a part of
// an imported reply says beyond its line, as JSON: a helper's type and model,
// how long Claude thought.
const V11 = `
ALTER TABLE import_parts ADD COLUMN detail TEXT;
`;

// Step 12 (H6, running the app by talking to the lead, D229 to D235): the
// changes an AI asked for in its answer, each with what became of it and
// what undoing it needs, and what each kind of change does now: made by
// itself or asked, as the person's yeses and undos taught it.
const V12 = `
CREATE TABLE app_changes (
  id               TEXT PRIMARY KEY,
  message_id       TEXT NOT NULL REFERENCES messages(id),
  conversation_id  TEXT NOT NULL REFERENCES conversations(id),
  position         INTEGER NOT NULL,
  do               TEXT NOT NULL,
  kind             TEXT NOT NULL,
  args_json        TEXT NOT NULL,
  words            TEXT NOT NULL,
  detail_json      TEXT,
  state            TEXT NOT NULL CHECK (state IN ('asking','done','declined','refused','failed','undone')),
  why              TEXT,
  undo_json        TEXT,
  by_label         TEXT NOT NULL,
  how              TEXT CHECK (how IS NULL OR how IN ('trusted','yes','batch','no')),
  learnt           TEXT CHECK (learnt IS NULL OR learnt IN ('does','asks')),
  batch            INTEGER NOT NULL DEFAULT 0 CHECK (batch IN (0, 1)),
  created_at       TEXT NOT NULL,
  decided_at       TEXT,
  undone_at        TEXT
) STRICT;
CREATE INDEX app_changes_by_message ON app_changes (message_id, position);
CREATE TABLE lead_trust (
  kind        TEXT PRIMARY KEY,
  state       TEXT NOT NULL CHECK (state IN ('does','asks')),
  yeses       INTEGER NOT NULL DEFAULT 0,
  pin         TEXT NOT NULL DEFAULT 'learn' CHECK (pin IN ('learn','ask','do')),
  why         TEXT NOT NULL DEFAULT 'start',
  changed_at  TEXT
) STRICT;
`;

// H6, Services (D236 to come): websites in a project's tab and APIs added from
// a checked description. Keys are not kept here: each is a file of its own
// beside the workspace, encrypted by the system (src/services/vault.mjs). A
// change of the lead may now be making (a service at work) or not known (a
// service that did not say how it ended), so its table is made again with
// those two states; nothing else of it changes.
const V13 = `
CREATE TABLE app_changes_new (
  id               TEXT PRIMARY KEY,
  message_id       TEXT NOT NULL REFERENCES messages(id),
  conversation_id  TEXT NOT NULL REFERENCES conversations(id),
  position         INTEGER NOT NULL,
  do               TEXT NOT NULL,
  kind             TEXT NOT NULL,
  args_json        TEXT NOT NULL,
  words            TEXT NOT NULL,
  detail_json      TEXT,
  state            TEXT NOT NULL CHECK (state IN ('asking','making','done','declined','refused','failed','undone','unknown')),
  why              TEXT,
  undo_json        TEXT,
  by_label         TEXT NOT NULL,
  how              TEXT CHECK (how IS NULL OR how IN ('trusted','yes','batch','no')),
  learnt           TEXT CHECK (learnt IS NULL OR learnt IN ('does','asks')),
  batch            INTEGER NOT NULL DEFAULT 0 CHECK (batch IN (0, 1)),
  created_at       TEXT NOT NULL,
  decided_at       TEXT,
  undone_at        TEXT
) STRICT;
INSERT INTO app_changes_new SELECT * FROM app_changes;
DROP TABLE app_changes;
ALTER TABLE app_changes_new RENAME TO app_changes;
CREATE INDEX app_changes_by_message ON app_changes (message_id, position);
CREATE TABLE services (
  id                TEXT PRIMARY KEY,
  kind              TEXT NOT NULL CHECK (kind IN ('website','api')),
  name              TEXT NOT NULL,
  address           TEXT,
  host              TEXT NOT NULL,
  list_id           TEXT,
  description_json  TEXT,
  docs              TEXT,
  key_source        TEXT CHECK (key_source IS NULL OR key_source IN ('computer','pasted')),
  status_json       TEXT,
  rates_json        TEXT,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL,
  removed_at        TEXT,
  CHECK ((kind = 'website') = (address IS NOT NULL)),
  CHECK ((kind = 'api') = (description_json IS NOT NULL))
) STRICT;
CREATE TABLE service_tabs (
  service_id  TEXT NOT NULL REFERENCES services(id),
  project_id  TEXT NOT NULL REFERENCES projects(id),
  created_at  TEXT NOT NULL,
  PRIMARY KEY (service_id, project_id)
) STRICT;
`;

// Step 14, H6, What the AIs may use (D265): the website tabs the person
// turned on for a chat, which that chat's AIs may use; and the questions an
// AI of a chat puts to the person (a press on a website that may spend, a
// file outside the chat's folder), each decided once, by a press, and kept.
const V14 = `
CREATE TABLE chat_sites (
  conversation_id  TEXT NOT NULL REFERENCES conversations(id),
  service_id       TEXT NOT NULL REFERENCES services(id),
  created_at       TEXT NOT NULL,
  PRIMARY KEY (conversation_id, service_id)
) STRICT;

CREATE TABLE chat_asks (
  id               TEXT PRIMARY KEY,
  conversation_id  TEXT NOT NULL REFERENCES conversations(id),
  request_id       TEXT REFERENCES requests(id),
  who              TEXT NOT NULL,
  kind             TEXT NOT NULL CHECK (kind IN ('site_press','outside_folder')),
  subject_json     TEXT NOT NULL,
  state            TEXT NOT NULL CHECK (state IN ('open','allowed','refused','withdrawn')),
  decided_by       TEXT CHECK (decided_by IN ('person','app')),
  reason           TEXT,
  created_at       TEXT NOT NULL,
  decided_at       TEXT,
  CHECK ((state = 'open') = (decided_at IS NULL)),
  CHECK (state <> 'allowed' OR decided_by = 'person')
) STRICT;
CREATE INDEX chat_asks_by_conversation ON chat_asks (conversation_id, created_at);

CREATE TRIGGER chat_asks_decide_once BEFORE UPDATE ON chat_asks
WHEN OLD.decided_at IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'an ask that was decided is not changed');
END;

CREATE TRIGGER chat_asks_are_kept BEFORE DELETE ON chat_asks
BEGIN
  SELECT RAISE(ABORT, 'an ask is never deleted');
END;
`;

// Step 15, H6, What the AIs may use, programs (D266): programs that offer
// tools (MCP servers), added in Services by the person, each tool with the
// person's rule; and a chat's questions may now be about a program's tool.
const V15 = `
CREATE TABLE programs (
  id             TEXT PRIMARY KEY,
  key            TEXT NOT NULL UNIQUE,
  name           TEXT NOT NULL,
  transport      TEXT NOT NULL CHECK (transport IN ('stdio','http')),
  line           TEXT NOT NULL,
  command        TEXT,
  args_json      TEXT,
  cwd            TEXT,
  url            TEXT,
  key_var        TEXT,
  key_header     TEXT,
  key_source     TEXT,
  about_json     TEXT,
  checked_at     TEXT,
  check_ok       INTEGER,
  check_message  TEXT,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  removed_at     TEXT,
  CHECK ((transport = 'stdio') = (command IS NOT NULL)),
  CHECK ((transport = 'http') = (url IS NOT NULL))
) STRICT;

CREATE TABLE program_tools (
  program_id    TEXT NOT NULL REFERENCES programs(id),
  name          TEXT NOT NULL,
  title         TEXT NOT NULL,
  description   TEXT NOT NULL,
  schema_json   TEXT NOT NULL,
  read_only     INTEGER NOT NULL,
  destructive   INTEGER NOT NULL,
  fingerprint   TEXT NOT NULL,
  rule          TEXT NOT NULL CHECK (rule IN ('does','asks','off')),
  state         TEXT NOT NULL CHECK (state IN ('ok','new','changed','gone')),
  updated_at    TEXT NOT NULL,
  PRIMARY KEY (program_id, name)
) STRICT;

CREATE TABLE chat_asks_new (
  id               TEXT PRIMARY KEY,
  conversation_id  TEXT NOT NULL REFERENCES conversations(id),
  request_id       TEXT REFERENCES requests(id),
  who              TEXT NOT NULL,
  kind             TEXT NOT NULL CHECK (kind IN ('site_press','outside_folder','program_call')),
  subject_json     TEXT NOT NULL,
  state            TEXT NOT NULL CHECK (state IN ('open','allowed','refused','withdrawn')),
  decided_by       TEXT CHECK (decided_by IN ('person','app')),
  reason           TEXT,
  created_at       TEXT NOT NULL,
  decided_at       TEXT,
  CHECK ((state = 'open') = (decided_at IS NULL)),
  CHECK (state <> 'allowed' OR decided_by = 'person')
) STRICT;
INSERT INTO chat_asks_new SELECT * FROM chat_asks;
DROP TABLE chat_asks;
ALTER TABLE chat_asks_new RENAME TO chat_asks;
CREATE INDEX chat_asks_by_conversation ON chat_asks (conversation_id, created_at);

CREATE TRIGGER chat_asks_decide_once BEFORE UPDATE ON chat_asks
WHEN OLD.decided_at IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'an ask that was decided is not changed');
END;

CREATE TRIGGER chat_asks_are_kept BEFORE DELETE ON chat_asks
BEGIN
  SELECT RAISE(ABORT, 'an ask is never deleted');
END;
`;

// Step 16, H6, the lead adds programs (D271): a program's plain settings, such
// as DISABLE_TELEMETRY=true, carried over from how the person's Claude Code
// starts it; never a variable named like a secret.
const V16 = `
ALTER TABLE programs ADD COLUMN env_json TEXT;
`;

// Step 17, H7, parity (D276, D277): how the AIs work in a linked project
// (projects/rules.mjs); which commit of the copy a check was run on; who
// brought a copy's work in, and why it waits for the person when it does;
// and two more questions a run may put to the person: a command, and a change
// of files in the copy, where the project is set to ask.
const V17 = `
ALTER TABLE project_folders ADD COLUMN freedom TEXT NOT NULL DEFAULT 'free' CHECK (freedom IN ('free','edits','ask'));
ALTER TABLE project_folders ADD COLUMN internet INTEGER NOT NULL DEFAULT 1 CHECK (internet IN (0, 1));
ALTER TABLE project_folders ADD COLUMN bring TEXT NOT NULL DEFAULT 'lead' CHECK (bring IN ('lead','me'));
ALTER TABLE project_folders ADD COLUMN protected_json TEXT;

ALTER TABLE run_checks ADD COLUMN commit_id TEXT;
ALTER TABLE copies ADD COLUMN brought_by TEXT CHECK (brought_by IS NULL OR brought_by IN ('person','lead'));
ALTER TABLE copies ADD COLUMN waits_json TEXT;

DROP TRIGGER run_asks_decide_once;
DROP TRIGGER run_asks_are_kept;
CREATE TABLE run_asks_new (
  id              TEXT PRIMARY KEY,
  run_id          TEXT NOT NULL REFERENCES runs(id),
  task_id         TEXT REFERENCES tasks(id),
  request_id      TEXT REFERENCES requests(id),
  participant_id  TEXT REFERENCES participants(id),
  who             TEXT NOT NULL,
  kind            TEXT NOT NULL CHECK (kind IN ('outside_folder','command','change')),
  subject_json    TEXT NOT NULL,
  state           TEXT NOT NULL CHECK (state IN ('open','allowed','refused','withdrawn')),
  decided_by      TEXT CHECK (decided_by IN ('person','app')),
  reason          TEXT,
  created_at      TEXT NOT NULL,
  decided_at      TEXT,
  CHECK ((state = 'open') = (decided_at IS NULL)),
  CHECK (state <> 'allowed' OR decided_by = 'person')
) STRICT;
INSERT INTO run_asks_new SELECT * FROM run_asks;
DROP TABLE run_asks;
ALTER TABLE run_asks_new RENAME TO run_asks;
CREATE INDEX run_asks_by_run ON run_asks (run_id, created_at);

CREATE TRIGGER run_asks_decide_once BEFORE UPDATE ON run_asks
WHEN OLD.decided_at IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'an ask that was decided is not changed');
END;

CREATE TRIGGER run_asks_are_kept BEFORE DELETE ON run_asks
BEGIN
  SELECT RAISE(ABORT, 'an ask is never deleted');
END;
`;

// Long runs (H7, D279, D280): the time a run has gone (only while it goes),
// its milestones, the lead's notes to the person, a step that waits for its
// AI's reset, what the lead is told once, and the card that asks the person
// who leads when the lead reached its limit.
const V18 = `
ALTER TABLE runs ADD COLUMN clocked INTEGER NOT NULL DEFAULT 0 CHECK (clocked IN (0, 1));
ALTER TABLE runs ADD COLUMN time_used_ms INTEGER NOT NULL DEFAULT 0;
ALTER TABLE runs ADD COLUMN going_since TEXT;
ALTER TABLE runs ADD COLUMN milestones_json TEXT;
ALTER TABLE runs ADD COLUMN told_json TEXT;
ALTER TABLE runs ADD COLUMN waits_json TEXT;

ALTER TABLE tasks ADD COLUMN milestone INTEGER;
ALTER TABLE tasks ADD COLUMN wait_until TEXT;
ALTER TABLE tasks ADD COLUMN limit_json TEXT;

CREATE TABLE run_notes (
  id          TEXT PRIMARY KEY,
  run_id      TEXT NOT NULL REFERENCES runs(id),
  kind        TEXT NOT NULL CHECK (kind IN ('milestone','hourly')),
  milestone   INTEGER,
  by_label    TEXT NOT NULL,
  body        TEXT NOT NULL,
  created_at  TEXT NOT NULL
) STRICT;
CREATE INDEX run_notes_by_run ON run_notes (run_id, created_at);
CREATE TRIGGER run_notes_are_kept BEFORE DELETE ON run_notes
BEGIN
  SELECT RAISE(ABORT, 'a note of a run is never deleted');
END;
CREATE TRIGGER run_notes_are_not_changed BEFORE UPDATE ON run_notes
BEGIN
  SELECT RAISE(ABORT, 'a note of a run is never changed');
END;

DROP TRIGGER run_asks_decide_once;
DROP TRIGGER run_asks_are_kept;
CREATE TABLE run_asks_new (
  id              TEXT PRIMARY KEY,
  run_id          TEXT NOT NULL REFERENCES runs(id),
  task_id         TEXT REFERENCES tasks(id),
  request_id      TEXT REFERENCES requests(id),
  participant_id  TEXT REFERENCES participants(id),
  who             TEXT NOT NULL,
  kind            TEXT NOT NULL CHECK (kind IN ('outside_folder','command','change','lead')),
  subject_json    TEXT NOT NULL,
  state           TEXT NOT NULL CHECK (state IN ('open','allowed','refused','withdrawn')),
  decided_by      TEXT CHECK (decided_by IN ('person','app')),
  reason          TEXT,
  created_at      TEXT NOT NULL,
  decided_at      TEXT,
  answer          TEXT,
  CHECK ((state = 'open') = (decided_at IS NULL)),
  CHECK (state <> 'allowed' OR decided_by = 'person'),
  CHECK (kind <> 'lead' OR state <> 'allowed' OR answer IS NOT NULL)
) STRICT;
INSERT INTO run_asks_new (id, run_id, task_id, request_id, participant_id, who, kind, subject_json, state, decided_by, reason, created_at, decided_at) SELECT id, run_id, task_id, request_id, participant_id, who, kind, subject_json, state, decided_by, reason, created_at, decided_at FROM run_asks;
DROP TABLE run_asks;
ALTER TABLE run_asks_new RENAME TO run_asks;
CREATE INDEX run_asks_by_run ON run_asks (run_id, created_at);

CREATE TRIGGER run_asks_decide_once BEFORE UPDATE ON run_asks
WHEN OLD.decided_at IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'an ask that was decided is not changed');
END;

CREATE TRIGGER run_asks_are_kept BEFORE DELETE ON run_asks
BEGIN
  SELECT RAISE(ABORT, 'an ask is never deleted');
END;
`;

// What the person asked a run to keep to, as the lead listed it from a long
// first message (D282). A shorter message goes to the lead in its own words.
const V19 = `
ALTER TABLE runs ADD COLUMN asked_json TEXT;
`;

// Seeing the running app (H7, D284, D285): what a project's app is and how
// it starts, as the person set it (NULL: found from the project's own files),
// whether their Unity asks once per run, and that question in a run.
const V20 = `
ALTER TABLE project_folders ADD COLUMN app_kind TEXT CHECK (app_kind IS NULL OR app_kind IN ('web','electron','unity','none'));
ALTER TABLE project_folders ADD COLUMN app_start TEXT;
ALTER TABLE project_folders ADD COLUMN unity_ask INTEGER NOT NULL DEFAULT 1 CHECK (unity_ask IN (0, 1));

DROP TRIGGER run_asks_decide_once;
DROP TRIGGER run_asks_are_kept;
CREATE TABLE run_asks_new (
  id              TEXT PRIMARY KEY,
  run_id          TEXT NOT NULL REFERENCES runs(id),
  task_id         TEXT REFERENCES tasks(id),
  request_id      TEXT REFERENCES requests(id),
  participant_id  TEXT REFERENCES participants(id),
  who             TEXT NOT NULL,
  kind            TEXT NOT NULL CHECK (kind IN ('outside_folder','command','change','lead','unity')),
  subject_json    TEXT NOT NULL,
  state           TEXT NOT NULL CHECK (state IN ('open','allowed','refused','withdrawn')),
  decided_by      TEXT CHECK (decided_by IN ('person','app')),
  reason          TEXT,
  created_at      TEXT NOT NULL,
  decided_at      TEXT,
  answer          TEXT,
  CHECK ((state = 'open') = (decided_at IS NULL)),
  CHECK (state <> 'allowed' OR decided_by = 'person'),
  CHECK (kind <> 'lead' OR state <> 'allowed' OR answer IS NOT NULL)
) STRICT;
INSERT INTO run_asks_new SELECT * FROM run_asks;
DROP TABLE run_asks;
ALTER TABLE run_asks_new RENAME TO run_asks;
CREATE INDEX run_asks_by_run ON run_asks (run_id, created_at);

CREATE TRIGGER run_asks_decide_once BEFORE UPDATE ON run_asks
WHEN OLD.decided_at IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'an ask that was decided is not changed');
END;

CREATE TRIGGER run_asks_are_kept BEFORE DELETE ON run_asks
BEGIN
  SELECT RAISE(ABORT, 'an ask is never deleted');
END;
`;

// A brief for the lead (H7, D289, D290): each brief the person kept, as it
// went into their folder, with the commit it made there and its undo. A
// brief is never changed or deleted; a newer one is kept beside it.
const V21 = `
CREATE TABLE briefs (
  id               TEXT PRIMARY KEY,
  project_id       TEXT NOT NULL REFERENCES projects(id),
  conversation_id  TEXT NOT NULL REFERENCES conversations(id),
  message_id       TEXT NOT NULL REFERENCES messages(id),
  path             TEXT NOT NULL,
  text             TEXT NOT NULL,
  edited           INTEGER NOT NULL DEFAULT 0 CHECK (edited IN (0, 1)),
  folder           TEXT NOT NULL,
  branch           TEXT NOT NULL,
  commit_sha       TEXT NOT NULL,
  kept_at          TEXT NOT NULL,
  undone_at        TEXT,
  undo_commit      TEXT
) STRICT;
CREATE INDEX briefs_by_project ON briefs (project_id, kept_at);

CREATE TRIGGER briefs_text_kept BEFORE UPDATE OF id, project_id, conversation_id, message_id, path, text, edited, folder, branch, commit_sha, kept_at ON briefs
BEGIN
  SELECT RAISE(ABORT, 'a kept brief is not changed');
END;

CREATE TRIGGER briefs_are_kept BEFORE DELETE ON briefs
BEGIN
  SELECT RAISE(ABORT, 'a kept brief is never deleted');
END;
`;

// The lead picks a step's model and effort (H7, D294): what it chose, from
// the AI's own list. NULL: the model and effort of the AI's seat in the chat.
// A run until it is done (H7, D296, D297): the run's work time when a
// milestone was last finished (or when the person let it go on after the
// progress stop), the AIs whose kept share of the week this run may use on
// the person's press, and a card for the person when every AI of the team is
// down to the share they keep.
const V23 = `
ALTER TABLE runs ADD COLUMN progress_ms INTEGER NOT NULL DEFAULT 0;
ALTER TABLE runs ADD COLUMN kept_off_json TEXT;

DROP TRIGGER run_asks_decide_once;
DROP TRIGGER run_asks_are_kept;
CREATE TABLE run_asks_new (
  id              TEXT PRIMARY KEY,
  run_id          TEXT NOT NULL REFERENCES runs(id),
  task_id         TEXT REFERENCES tasks(id),
  request_id      TEXT REFERENCES requests(id),
  participant_id  TEXT REFERENCES participants(id),
  who             TEXT NOT NULL,
  kind            TEXT NOT NULL CHECK (kind IN ('outside_folder','command','change','lead','unity','kept')),
  subject_json    TEXT NOT NULL,
  state           TEXT NOT NULL CHECK (state IN ('open','allowed','refused','withdrawn')),
  decided_by      TEXT CHECK (decided_by IN ('person','app')),
  reason          TEXT,
  created_at      TEXT NOT NULL,
  decided_at      TEXT,
  answer          TEXT,
  CHECK ((state = 'open') = (decided_at IS NULL)),
  CHECK (state <> 'allowed' OR decided_by = 'person'),
  CHECK (kind NOT IN ('lead','kept') OR state <> 'allowed' OR answer IS NOT NULL)
) STRICT;
INSERT INTO run_asks_new SELECT * FROM run_asks;
DROP TABLE run_asks;
ALTER TABLE run_asks_new RENAME TO run_asks;
CREATE INDEX run_asks_by_run ON run_asks (run_id, created_at);

CREATE TRIGGER run_asks_decide_once BEFORE UPDATE ON run_asks
WHEN OLD.decided_at IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'an ask that was decided is not changed');
END;

CREATE TRIGGER run_asks_are_kept BEFORE DELETE ON run_asks
BEGIN
  SELECT RAISE(ABORT, 'an ask is never deleted');
END;
`;

const V22 = `
ALTER TABLE tasks ADD COLUMN model TEXT;
ALTER TABLE tasks ADD COLUMN effort TEXT;
`;

// Conclavier upgrading itself (H7, D300, D301): one row for each copy of
// Conclavier's own code that the person tried, approved, ran, threw away or
// took back. Where it stands is the person's presses and what the starter
// reported, never an AI's word.
const V24 = `
CREATE TABLE upgrades (
  id             TEXT PRIMARY KEY,
  project_id     TEXT NOT NULL REFERENCES projects(id),
  run_id         TEXT NOT NULL REFERENCES runs(id),
  copy_id        TEXT NOT NULL REFERENCES copies(id),
  title          TEXT NOT NULL,
  state          TEXT NOT NULL CHECK (state IN ('trying','tried','approved','running','went_back','not_undone','thrown','undone')),
  tries          INTEGER NOT NULL DEFAULT 0,
  files_json     TEXT,
  tried_commit   TEXT,
  tried_at       TEXT,
  try_ok         INTEGER CHECK (try_ok IS NULL OR try_ok IN (0, 1)),
  try_why        TEXT,
  message        TEXT,
  before_commit  TEXT,
  after_commit   TEXT,
  revert_commit  TEXT,
  why            TEXT,
  seen_at        TEXT,
  created_at     TEXT NOT NULL,
  approved_at    TEXT,
  ran_at         TEXT,
  ended_at       TEXT,
  CHECK (state NOT IN ('approved','running','went_back','not_undone') OR after_commit IS NOT NULL)
) STRICT;
CREATE UNIQUE INDEX upgrades_by_copy ON upgrades (copy_id);
`;

// H7, bringing in the person's own setup (D304, D305): each plugin and
// server of an AI's own program, and the person's yes or no to it.
const V25 = `
CREATE TABLE own_setup_items (
  id             TEXT PRIMARY KEY,
  kind           TEXT NOT NULL CHECK (kind IN ('plugin','server')),
  name           TEXT NOT NULL,
  label          TEXT NOT NULL,
  ais_json       TEXT NOT NULL,
  state          TEXT NOT NULL CHECK (state IN ('waiting','on','off')),
  first_seen_at  TEXT NOT NULL,
  last_seen_at   TEXT NOT NULL,
  decided_at     TEXT
) STRICT;
CREATE UNIQUE INDEX own_setup_by_name ON own_setup_items (kind, name);
`;

// Step 26 (H7, your own setup, D305): what the person's other apps remember,
// brought in. Each memory read is kept once by where it came from and what it
// said; it becomes a note only when it is neither the same as one already
// here nor in disagreement with one. A note keeps every memory it came from
// (memory_sources). Two that disagree wait for the person, side by side,
// with the words each side had when it was found.
const V26 = `
CREATE TABLE memory_import_batches (
  id           TEXT PRIMARY KEY,
  started_at   TEXT NOT NULL,
  ended_at     TEXT,
  state        TEXT NOT NULL CHECK (state IN ('sorting','done','not_sorted')),
  sorter       TEXT,
  counts_json  TEXT NOT NULL DEFAULT '{}',
  failure      TEXT
) STRICT;

CREATE TABLE memory_imports (
  id           TEXT PRIMARY KEY,
  batch_id     TEXT NOT NULL REFERENCES memory_import_batches(id),
  source       TEXT NOT NULL CHECK (source IN ('claude_code','codex','gemini','claude_export','chatgpt_export','gemini_export')),
  source_key   TEXT NOT NULL,
  label        TEXT NOT NULL,
  fingerprint  TEXT NOT NULL,
  folder       TEXT,
  person       INTEGER NOT NULL CHECK (person IN (0, 1)),
  kind         TEXT NOT NULL CHECK (kind IN ('tried','fact','about_you')),
  body         TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 600),
  full_text    TEXT,
  written_at   TEXT,
  state        TEXT NOT NULL CHECK (state IN ('waiting_project','to_sort','disagrees','same','brought','declined')),
  project_id   TEXT REFERENCES projects(id),
  note_id      TEXT REFERENCES memory_items(id),
  same_as      TEXT,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  CHECK (person = 1 OR folder IS NOT NULL)
) STRICT;
CREATE UNIQUE INDEX memory_imports_once ON memory_imports (source, source_key, fingerprint);
CREATE INDEX memory_imports_by_state ON memory_imports (state, project_id);

CREATE TABLE memory_sources (
  note_id    TEXT NOT NULL REFERENCES memory_items(id),
  import_id  TEXT NOT NULL REFERENCES memory_imports(id),
  PRIMARY KEY (note_id, import_id)
) STRICT;

CREATE TABLE memory_conflicts (
  id           TEXT PRIMARY KEY,
  batch_id     TEXT NOT NULL REFERENCES memory_import_batches(id),
  project_id   TEXT REFERENCES projects(id),
  left_type    TEXT NOT NULL CHECK (left_type IN ('note','import','rule')),
  left_ref     TEXT NOT NULL,
  left_text    TEXT NOT NULL,
  left_label   TEXT NOT NULL,
  left_at      TEXT,
  right_type   TEXT NOT NULL CHECK (right_type IN ('note','import','rule')),
  right_ref    TEXT NOT NULL,
  right_text   TEXT NOT NULL,
  right_label  TEXT NOT NULL,
  right_at     TEXT,
  pair_key     TEXT NOT NULL UNIQUE,
  state        TEXT NOT NULL CHECK (state IN ('open','decided')),
  decision     TEXT CHECK (decision IN ('left','right','both','own')),
  note_id      TEXT REFERENCES memory_items(id),
  created_at   TEXT NOT NULL,
  decided_at   TEXT,
  CHECK ((state = 'decided') = (decision IS NOT NULL))
) STRICT;
`;

// Judges for a Team Lead run (H7, D310, D311): who judges a run (Settings as
// they were at its start, or as the person changed them on its plan card),
// its judge rounds, each judge of each round with its verdict and findings,
// and the person's card after the last round. A judge's verdict is kept as
// it was read; the lead's answer to a finding is added to it.
const V27 = `
ALTER TABLE runs ADD COLUMN judges_json TEXT;
ALTER TABLE runs ADD COLUMN judge_rounds INTEGER NOT NULL DEFAULT 0;
ALTER TABLE runs ADD COLUMN judge_extra INTEGER NOT NULL DEFAULT 0;

CREATE TABLE run_judges (
  id              TEXT PRIMARY KEY,
  run_id          TEXT NOT NULL REFERENCES runs(id),
  round           INTEGER NOT NULL,
  position        INTEGER NOT NULL,
  adapter         TEXT NOT NULL,
  label           TEXT NOT NULL,
  model           TEXT,
  effort          TEXT,
  participant_id  TEXT REFERENCES participants(id),
  request_id      TEXT REFERENCES requests(id),
  state           TEXT NOT NULL CHECK (state IN ('judging','approved','findings','skipped','unreadable','failed','stopped')),
  why             TEXT,
  findings_json   TEXT,
  dropped         INTEGER NOT NULL DEFAULT 0,
  created_at      TEXT NOT NULL,
  ended_at        TEXT,
  UNIQUE (run_id, round, position)
) STRICT;
CREATE INDEX run_judges_by_run ON run_judges (run_id, round, position);

CREATE TRIGGER run_judges_are_kept BEFORE DELETE ON run_judges
BEGIN
  SELECT RAISE(ABORT, 'a judge of a run is never deleted');
END;

DROP TRIGGER run_asks_decide_once;
DROP TRIGGER run_asks_are_kept;
CREATE TABLE run_asks_new (
  id              TEXT PRIMARY KEY,
  run_id          TEXT NOT NULL REFERENCES runs(id),
  task_id         TEXT REFERENCES tasks(id),
  request_id      TEXT REFERENCES requests(id),
  participant_id  TEXT REFERENCES participants(id),
  who             TEXT NOT NULL,
  kind            TEXT NOT NULL CHECK (kind IN ('outside_folder','command','change','lead','unity','kept','judges')),
  subject_json    TEXT NOT NULL,
  state           TEXT NOT NULL CHECK (state IN ('open','allowed','refused','withdrawn')),
  decided_by      TEXT CHECK (decided_by IN ('person','app')),
  reason          TEXT,
  created_at      TEXT NOT NULL,
  decided_at      TEXT,
  answer          TEXT,
  CHECK ((state = 'open') = (decided_at IS NULL)),
  CHECK (state <> 'allowed' OR decided_by = 'person'),
  CHECK (kind NOT IN ('lead','kept','judges') OR state <> 'allowed' OR answer IS NOT NULL)
) STRICT;
INSERT INTO run_asks_new SELECT * FROM run_asks;
DROP TABLE run_asks;
ALTER TABLE run_asks_new RENAME TO run_asks;
CREATE INDEX run_asks_by_run ON run_asks (run_id, created_at);

CREATE TRIGGER run_asks_decide_once BEFORE UPDATE ON run_asks
WHEN OLD.decided_at IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'an ask that was decided is not changed');
END;

CREATE TRIGGER run_asks_are_kept BEFORE DELETE ON run_asks
BEGIN
  SELECT RAISE(ABORT, 'an ask is never deleted');
END;
`;

// Step 28 (H7, D313): a push of a linked project's branch, on the person's
// press. On record as sending before git is started, then how it ended.
const V28 = `
CREATE TABLE pushes (
  id              TEXT PRIMARY KEY,
  project_id      TEXT NOT NULL REFERENCES projects(id),
  remote          TEXT NOT NULL,
  url             TEXT NOT NULL,
  branch          TEXT NOT NULL,
  remote_branch   TEXT NOT NULL,
  from_commit     TEXT,
  to_commit       TEXT NOT NULL,
  commits_json    TEXT NOT NULL,
  state           TEXT NOT NULL CHECK (state IN ('sending','pushed','unconfirmed','not_sent','refused','not_known')),
  why             TEXT,
  created_at      TEXT NOT NULL,
  ended_at        TEXT
) STRICT;
CREATE INDEX pushes_by_project ON pushes (project_id, created_at);

CREATE TRIGGER pushes_are_kept BEFORE DELETE ON pushes
BEGIN
  SELECT RAISE(ABORT, 'a push is never deleted');
END;
`;

// Step 29 (H7, the lead makes skills and tools, D326): a suggestion of the
// lead's is kept by the person or, once the lead has learned it, by itself,
// and either can be undone; the lead suggests a program of tools, which is
// made in a run of the person's project Your tools and added on their press.
const V29 = `
CREATE TABLE skill_suggestions_new (
  id               TEXT PRIMARY KEY,
  run_id           TEXT REFERENCES runs(id),
  conversation_id  TEXT REFERENCES conversations(id),
  skill_id         TEXT REFERENCES skills(id),
  base_version     INTEGER,
  name             TEXT NOT NULL,
  kind             TEXT NOT NULL CHECK (kind IN ('new','change')),
  why              TEXT NOT NULL,
  description      TEXT NOT NULL DEFAULT '',
  body             TEXT NOT NULL,
  by_label         TEXT NOT NULL,
  state            TEXT NOT NULL CHECK (state IN ('waiting','kept','dismissed','stale','undone')),
  created_at       TEXT NOT NULL,
  decided_at       TEXT,
  how              TEXT CHECK (how IS NULL OR how IN ('person','itself')),
  kept_version     INTEGER,
  undone_at        TEXT
) STRICT;
INSERT INTO skill_suggestions_new (id, run_id, conversation_id, skill_id, base_version, name, kind, why, description, body, by_label, state, created_at, decided_at, how)
  SELECT id, run_id, conversation_id, skill_id, base_version, name, kind, why, description, body, by_label, state, created_at, decided_at, CASE WHEN state = 'kept' THEN 'person' ELSE NULL END FROM skill_suggestions;
DROP TABLE skill_suggestions;
ALTER TABLE skill_suggestions_new RENAME TO skill_suggestions;
CREATE INDEX skill_suggestions_by_state ON skill_suggestions (state, created_at);
CREATE INDEX skill_suggestions_by_run ON skill_suggestions (run_id, created_at);

CREATE TABLE tool_suggestions (
  id               TEXT PRIMARY KEY,
  run_id           TEXT NOT NULL REFERENCES runs(id),
  conversation_id  TEXT NOT NULL REFERENCES conversations(id),
  name             TEXT NOT NULL,
  does             TEXT NOT NULL,
  why              TEXT NOT NULL,
  by_label         TEXT NOT NULL,
  state            TEXT NOT NULL CHECK (state IN ('waiting','made','dismissed')),
  made_in          TEXT REFERENCES conversations(id),
  created_at       TEXT NOT NULL,
  decided_at       TEXT
) STRICT;
CREATE INDEX tool_suggestions_by_run ON tool_suggestions (run_id, created_at);

CREATE TABLE made_tools (
  name         TEXT PRIMARY KEY,
  program_id   TEXT REFERENCES programs(id),
  version      INTEGER NOT NULL,
  run_id       TEXT REFERENCES runs(id),
  commit_sha   TEXT,
  added_at     TEXT NOT NULL,
  updated_at   TEXT NOT NULL
) STRICT;
`;

// Step 30 (H8, D345): an AI paid for with the person's API key instead of
// their plan. Which of the two it is, is its connection's route. The key is
// not here: it is in the vault (services/vault.mjs), and this says only where
// it came from, whose key it is (`adapter`: it is given to that AI's program
// and no other), and the most it may cost in a day and a month, in dollars.
// `requests.cost_so_far` is what an open request has cost, about, so that a
// program that dies does not leave it uncounted.
const V30 = `
CREATE TABLE ai_keys (
  connection_id  TEXT PRIMARY KEY REFERENCES connections(id),
  adapter        TEXT NOT NULL,
  key_source     TEXT CHECK (key_source IN ('computer','pasted')),
  cap_day        REAL NOT NULL CHECK (cap_day >= 0),
  cap_month      REAL NOT NULL CHECK (cap_month >= 0),
  updated_at     TEXT NOT NULL
) STRICT;
CREATE INDEX usage_by_connection ON usage_observations (connection_id, kind, observed_at);
ALTER TABLE requests ADD COLUMN cost_so_far REAL;
`;

// Step 31 (H8, D349): one folder for every AI. A place is the folder of one
// project, or of one chat outside a project: under the person's one folder by
// `rel`, or a folder of their own at `own_path`. `dir_id` is the folder's own
// number on its disk, so that one the person renamed in Windows is found
// again. What each answer or step changed is a row of file_changes; the
// content from before is under this app's data by its SHA-256 (folder/store.mjs).
// file_versions holds a file several AIs wrote at once, until the person picks.
// folder_work is work that has not ended: what is left of it when the app
// closes is put on record at the next start.
const V31 = `
CREATE TABLE places (
  id               TEXT PRIMARY KEY,
  project_id       TEXT UNIQUE REFERENCES projects(id),
  conversation_id  TEXT UNIQUE REFERENCES conversations(id),
  rel              TEXT UNIQUE COLLATE NOCASE,
  own_path         TEXT,
  dir_id           TEXT,
  pending_json     TEXT,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL,
  CHECK ((project_id IS NULL) <> (conversation_id IS NULL)),
  CHECK ((rel IS NULL) <> (own_path IS NULL))
) STRICT;

CREATE TABLE place_files (
  place_id    TEXT NOT NULL REFERENCES places(id),
  path        TEXT NOT NULL COLLATE NOCASE,
  who         TEXT NOT NULL,
  ai          TEXT,
  size        INTEGER NOT NULL,
  mtime_ms    REAL NOT NULL,
  changed_at  TEXT NOT NULL,
  PRIMARY KEY (place_id, path)
) STRICT;
CREATE INDEX place_files_newest ON place_files (place_id, changed_at);

CREATE TABLE file_changes (
  id               TEXT PRIMARY KEY,
  place_id         TEXT NOT NULL REFERENCES places(id),
  conversation_id  TEXT NOT NULL REFERENCES conversations(id),
  request_id       TEXT REFERENCES requests(id),
  run_id           TEXT REFERENCES runs(id),
  task_id          TEXT REFERENCES tasks(id),
  round_key        TEXT,
  who              TEXT NOT NULL,
  ai               TEXT,
  files_json       TEXT NOT NULL,
  note             TEXT,
  state            TEXT NOT NULL CHECK (state IN ('kept','undone')),
  created_at       TEXT NOT NULL,
  undone_at        TEXT
) STRICT;
CREATE INDEX file_changes_by_request ON file_changes (request_id);
CREATE INDEX file_changes_by_run ON file_changes (run_id, created_at);
CREATE INDEX file_changes_by_place ON file_changes (place_id, created_at);

CREATE TABLE file_versions (
  id          TEXT PRIMARY KEY,
  place_id    TEXT NOT NULL REFERENCES places(id),
  change_id   TEXT NOT NULL REFERENCES file_changes(id),
  round_key   TEXT NOT NULL,
  path        TEXT NOT NULL,
  held_path   TEXT NOT NULL,
  who         TEXT NOT NULL,
  ai          TEXT,
  sha         TEXT NOT NULL,
  base_sha    TEXT,
  size        INTEGER NOT NULL,
  state       TEXT NOT NULL CHECK (state IN ('waiting','chosen','aside','undone')),
  created_at  TEXT NOT NULL,
  decided_at  TEXT
) STRICT;
CREATE INDEX file_versions_by_path ON file_versions (place_id, path, round_key);
CREATE INDEX file_versions_by_change ON file_versions (change_id);

CREATE TABLE folder_work (
  id               TEXT PRIMARY KEY,
  place_id         TEXT REFERENCES places(id),
  conversation_id  TEXT NOT NULL REFERENCES conversations(id),
  request_id       TEXT REFERENCES requests(id),
  run_id           TEXT REFERENCES runs(id),
  task_id          TEXT REFERENCES tasks(id),
  round_key        TEXT,
  mode             TEXT NOT NULL CHECK (mode IN ('there','copy')),
  folder           TEXT NOT NULL,
  who              TEXT NOT NULL,
  ai               TEXT,
  started_at       TEXT NOT NULL
) STRICT;
-- Files being put to other content together: 0 made ready, 1 under way, 2 done
-- and on record. One that is left when the app closes is gone through to its
-- end, or taken back whole, at the next start.
CREATE TABLE folder_swaps (
  id               TEXT PRIMARY KEY,
  place_id         TEXT NOT NULL,
  folder           TEXT NOT NULL,
  moves_json       TEXT NOT NULL,
  bin              INTEGER NOT NULL DEFAULT 0,
  state            INTEGER NOT NULL DEFAULT 0,
  created_at       TEXT NOT NULL
) STRICT;
`;

// Step 32 (H8, D356, D358): a brainstorm. Its AIs answer each other in
// rounds (a talk of the kind "discussion"), one writes down where they stand
// (result_json), and what the person decides there becomes a note of theirs.
// A brief is written and checked the same way (the kind "brief"). A talk
// that the app closed on is over; nothing takes it up again by itself. The
// lead keeps where the build is with the run.
const V32 = `
ALTER TABLE conversations ADD COLUMN brainstorm INTEGER NOT NULL DEFAULT 0 CHECK (brainstorm IN (0, 1));
ALTER TABLE conversations ADD COLUMN discuss INTEGER NOT NULL DEFAULT 1 CHECK (discuss IN (0, 1));
ALTER TABLE conversations ADD COLUMN team_json TEXT;

CREATE TABLE talks (
  id               TEXT PRIMARY KEY,
  conversation_id  TEXT NOT NULL REFERENCES conversations(id),
  message_id       TEXT NOT NULL UNIQUE REFERENCES messages(id),
  kind             TEXT NOT NULL CHECK (kind IN ('discussion','brief')),
  seats_json       TEXT NOT NULL,
  max_rounds       INTEGER NOT NULL,
  state            TEXT NOT NULL CHECK (state IN ('talking','summing','done')),
  outcome          TEXT CHECK (outcome IS NULL OR outcome IN ('settled','limit','stopped','failed','answered','app_closed')),
  reason           TEXT,
  result_json      TEXT,
  owner_instance   TEXT NOT NULL,
  created_at       TEXT NOT NULL,
  ended_at         TEXT,
  CHECK (state = 'talking' OR outcome IS NOT NULL)
) STRICT;
CREATE INDEX talks_by_conversation ON talks (conversation_id, created_at);

ALTER TABLE requests ADD COLUMN talk_id TEXT REFERENCES talks(id);
ALTER TABLE requests ADD COLUMN talk_round INTEGER;
ALTER TABLE requests ADD COLUMN talk_kind TEXT CHECK (talk_kind IS NULL OR talk_kind IN ('answer','stand','brief','brief_check','brief_fix'));
CREATE INDEX requests_by_talk ON requests (talk_id) WHERE talk_id IS NOT NULL;

CREATE TABLE decisions (
  id               TEXT PRIMARY KEY,
  conversation_id  TEXT NOT NULL REFERENCES conversations(id),
  message_id       TEXT NOT NULL REFERENCES messages(id),
  question         TEXT NOT NULL,
  choice           TEXT NOT NULL,
  typed            INTEGER NOT NULL DEFAULT 0 CHECK (typed IN (0, 1)),
  note_id          TEXT REFERENCES memory_items(id),
  told_run_id      TEXT REFERENCES runs(id),
  later            INTEGER NOT NULL DEFAULT 0 CHECK (later IN (0, 1)),
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL,
  UNIQUE (message_id, question)
) STRICT;
CREATE INDEX decisions_by_conversation ON decisions (conversation_id, created_at);

ALTER TABLE runs ADD COLUMN here_json TEXT;
ALTER TABLE runs ADD COLUMN here_at TEXT;
`;

export const MIGRATIONS = [
  { version: 1, name: "the first workspace tables", sql: V1 },
  { version: 2, name: "requests to an adapter", sql: V2 },
  { version: 3, name: "coding sessions", sql: V3 },
  { version: 4, name: "one open request for each seat of a group chat", sql: V4 },
  { version: 5, name: "memory and limits", sql: V5 },
  { version: 6, name: "the lead's runs", sql: V6 },
  { version: 7, name: "real projects, worked on in a copy", sql: V7 },
  { version: 8, name: "skills", sql: V8 },
  { version: 9, name: "several accounts", sql: V9 },
  { version: 10, name: "your Claude Code chats", sql: V10 },
  { version: 11, name: "imported replies in detail", sql: V11 },
  { version: 12, name: "the lead running the app", sql: V12 },
  { version: 13, name: "services", sql: V13 },
  { version: 14, name: "what the AIs may use: website tabs and questions in a chat", sql: V14 },
  { version: 15, name: "what the AIs may use: programs", sql: V15 },
  { version: 16, name: "a program's plain settings", sql: V16 },
  { version: 17, name: "how the AIs work in a project", sql: V17 },
  { version: 18, name: "long runs", sql: V18 },
  { version: 19, name: "the person's words in a run", sql: V19 },
  { version: 20, name: "seeing the running app", sql: V20 },
  { version: 21, name: "a brief for the lead", sql: V21 },
  { version: 22, name: "a model and an effort for each step", sql: V22 },
  { version: 23, name: "a run until it is done", sql: V23 },
  { version: 24, name: "Hermesona upgrading itself", sql: V24 },
  { version: 25, name: "your own setup", sql: V25 },
  { version: 26, name: "memories brought in from the person's other apps", sql: V26 },
  { version: 27, name: "judges for a Team Lead run", sql: V27 },
  { version: 28, name: "a push on the person's press", sql: V28 },
  { version: 29, name: "the lead makes skills and tools", sql: V29 },
  { version: 30, name: "an AI on an API key", sql: V30 },
  { version: 31, name: "one folder for every AI", sql: V31 },
  { version: 32, name: "a brainstorm", sql: V32 },
];

export const LATEST_VERSION = MIGRATIONS[MIGRATIONS.length - 1].version;

// "HRMS", so that a file can be told from some other program's database.
export const APPLICATION_ID = 0x48524d53;
