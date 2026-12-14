// Forge SQL schema. Each installation has its own database (Forge SQL is per-installation),
// so no table carries an installation column.
// Timestamps are ISO-8601 strings in VARCHAR(32): sortable lexicographically, no timezone surprises.
// Additions beyond the spec data model: decisions.policy_id (filter decisions by policy) and
// sample_setups (server-side record of what "Set up sample" created).
export const MIGRATIONS: { name: string; statement: string }[] = [
  {
    name: 'v001_policies',
    statement: `CREATE TABLE IF NOT EXISTS policies (
  id VARCHAR(64) NOT NULL PRIMARY KEY,
  page_id VARCHAR(64) NOT NULL,
  space_key VARCHAR(64) NOT NULL,
  title VARCHAR(512) NOT NULL,
  current_version INT NOT NULL DEFAULT 0,
  owner_account_id VARCHAR(128) NOT NULL,
  created_at VARCHAR(32) NOT NULL,
  UNIQUE KEY uq_policies_page (page_id)
)`,
  },
  {
    name: 'v002_policy_versions',
    statement: `CREATE TABLE IF NOT EXISTS policy_versions (
  id VARCHAR(64) NOT NULL PRIMARY KEY,
  policy_id VARCHAR(64) NOT NULL,
  version INT NOT NULL,
  page_version INT NOT NULL,
  sentences_json LONGTEXT NOT NULL,
  published_at VARCHAR(32) NOT NULL,
  UNIQUE KEY uq_policy_versions (policy_id, version),
  KEY ix_policy_versions_page (policy_id, page_version)
)`,
  },
  {
    name: 'v003_rules',
    statement: `CREATE TABLE IF NOT EXISTS rules (
  id VARCHAR(64) NOT NULL,
  version INT NOT NULL,
  policy_id VARCHAR(64) NOT NULL,
  status VARCHAR(16) NOT NULL,
  sentence_ids LONGTEXT NOT NULL,
  scope_json LONGTEXT NOT NULL,
  conditions_json LONGTEXT NOT NULL,
  exceptions_json LONGTEXT NOT NULL,
  requirement_json LONGTEXT NOT NULL,
  created_by VARCHAR(128) NULL,
  approved_by VARCHAR(128) NULL,
  approved_at VARCHAR(32) NULL,
  PRIMARY KEY (id, version),
  KEY ix_rules_policy_status (policy_id, status)
)`,
  },
  {
    name: 'v004_decisions',
    statement: `CREATE TABLE IF NOT EXISTS decisions (
  id VARCHAR(64) NOT NULL PRIMARY KEY,
  issue_key VARCHAR(64) NOT NULL,
  policy_id VARCHAR(64) NULL,
  rule_id VARCHAR(64) NULL,
  rule_version INT NULL,
  policy_version INT NULL,
  result VARCHAR(16) NOT NULL,
  reason TEXT NOT NULL,
  evidence_json LONGTEXT NOT NULL,
  actor_account_id VARCHAR(128) NULL,
  at VARCHAR(32) NOT NULL,
  KEY ix_decisions_issue (issue_key, at),
  KEY ix_decisions_policy_result (policy_id, result, at)
)`,
  },
  {
    name: 'v005_replays',
    statement: `CREATE TABLE IF NOT EXISTS replays (
  id VARCHAR(64) NOT NULL PRIMARY KEY,
  policy_id VARCHAR(64) NOT NULL,
  from_version INT NOT NULL,
  draft_hash VARCHAR(128) NOT NULL,
  window_start VARCHAR(32) NOT NULL,
  window_end VARCHAR(32) NOT NULL,
  status VARCHAR(16) NOT NULL,
  progress INT NOT NULL DEFAULT 0,
  result_json LONGTEXT NULL,
  created_at VARCHAR(32) NOT NULL,
  KEY ix_replays_created (created_at)
)`,
  },
  {
    name: 'v006_sample_setups',
    statement: `CREATE TABLE IF NOT EXISTS sample_setups (
  id VARCHAR(64) NOT NULL PRIMARY KEY,
  project_key VARCHAR(64) NOT NULL,
  page_id VARCHAR(64) NOT NULL,
  created_at VARCHAR(32) NOT NULL,
  details_json LONGTEXT NULL,
  UNIQUE KEY uq_sample_project (project_key)
)`,
  },
  {
    // Attempt limiter counters: fixed windows, one row per (bucket, window). See src/security/limits.ts.
    name: 'v007_limits',
    statement: `CREATE TABLE IF NOT EXISTS limits (
  bucket VARCHAR(255) NOT NULL,
  window_start VARCHAR(32) NOT NULL,
  \`count\` INT NOT NULL DEFAULT 0,
  PRIMARY KEY (bucket, window_start)
)`,
  },
  // Schema changes after v007 are NEW migrations only (ensureSchema has run live): never edit the ones above.
  {
    // The one Jira project a policy governs (Rovo save-draft-rules links it; a second project is refused).
    name: 'v008_policy_project',
    statement: 'ALTER TABLE policies ADD COLUMN project_key VARCHAR(16) NULL',
  },
  {
    // "Needs a human" items drafted with a policy version, for the rule editor.
    name: 'v009_version_needs_human',
    statement: 'ALTER TABLE policy_versions ADD COLUMN needs_human_json LONGTEXT NULL',
  },
  {
    // Who drafted a policy version: 'rovo' or 'fallback' (Rulebook's own parser, "Drafted without Rovo").
    name: 'v010_version_source',
    statement: 'ALTER TABLE policy_versions ADD COLUMN source VARCHAR(16) NULL',
  },
  {
    // Who started a replay: only they may read it (Task 12 ruling R3).
    name: 'v011_replay_created_by',
    statement: 'ALTER TABLE replays ADD COLUMN created_by VARCHAR(128) NULL',
  },
  {
    // What a replay evaluates (old and new rules, window JQL, fields), written by startReplay, read by the consumer.
    name: 'v012_replay_input',
    statement: 'ALTER TABLE replays ADD COLUMN input_json LONGTEXT NULL',
  },
  {
    // Last write to a replay (progress, status): stale runs are reported failed and may be claimed again.
    name: 'v013_replay_updated_at',
    statement: 'ALTER TABLE replays ADD COLUMN updated_at VARCHAR(32) NULL',
  },
  {
    // One answer per user to "Did this preview change what you'd publish?" (Task 13 traction prompt), or a dismissal.
    // The UNIQUE account_id makes "once per user" a property of the store, not of the client.
    name: 'v014_feedback',
    statement: `CREATE TABLE IF NOT EXISTS feedback (
  id VARCHAR(64) NOT NULL PRIMARY KEY,
  account_id VARCHAR(128) NOT NULL,
  answer VARCHAR(16) NOT NULL,
  comment TEXT NULL,
  may_quote BOOLEAN NOT NULL DEFAULT FALSE,
  created_at VARCHAR(32) NOT NULL,
  UNIQUE KEY uq_feedback_account (account_id)
)`,
  },
  {
    // What a replay previewed (page, text, rules in force, window), hashed: startReplay reuses a recent identical run.
    name: 'v015_replay_input_hash',
    statement: 'ALTER TABLE replays ADD COLUMN input_hash VARCHAR(64) NULL',
  },
  {
    // Stage -> publish (Task 14): one row per "Stage change". expected_json is the previewed text as its ordered
    // sentence ids; the rules go live only when the page is published with exactly that text. open_affected_json is
    // copied from the replay (replays are purged after 14 days; a staging may wait longer).
    name: 'v016_stagings',
    statement: `CREATE TABLE IF NOT EXISTS stagings (
  id VARCHAR(64) NOT NULL PRIMARY KEY,
  policy_id VARCHAR(64) NOT NULL,
  version INT NOT NULL,
  replay_id VARCHAR(64) NULL,
  staged_by VARCHAR(128) NOT NULL,
  staged_at VARCHAR(32) NOT NULL,
  base_page_version INT NOT NULL,
  expected_json LONGTEXT NOT NULL,
  open_affected_json LONGTEXT NOT NULL,
  changed_rule_ids_json LONGTEXT NOT NULL,
  not_previewed_json LONGTEXT NOT NULL,
  status VARCHAR(16) NOT NULL,
  published_differs INT NULL,
  activated_page_version INT NULL,
  activated_at VARCHAR(32) NULL,
  flagged INT NULL,
  KEY ix_stagings_policy (policy_id, staged_at)
)`,
  },
  {
    // One row per (policy version, issue) Rulebook flagged after an activation: the primary key makes "one comment
    // per issue and version" a property of the store, so a redelivered page event never comments twice.
    name: 'v017_notices',
    statement: `CREATE TABLE IF NOT EXISTS notices (
  policy_id VARCHAR(64) NOT NULL,
  version INT NOT NULL,
  issue_key VARCHAR(64) NOT NULL,
  created_at VARCHAR(32) NOT NULL,
  PRIMARY KEY (policy_id, version, issue_key)
)`,
  },
  {
    // When the notice's comment was posted: a claim with no comment for 10 minutes (a killed run) may be claimed again.
    name: 'v018_notice_commented_at',
    statement: 'ALTER TABLE notices ADD COLUMN commented_at VARCHAR(32) NULL',
  },
  {
    // Open requests the last flag pass couldn't check (time budget, read failures): "<u> not checked".
    name: 'v019_staging_unchecked',
    statement: 'ALTER TABLE stagings ADD COLUMN unchecked INT NULL',
  },
  {
    // 1 when the page was published with the staged text after someone unstaged it: the activation stands (the rules
    // were published with exactly that text), nobody is flagged, and the UI says "unstage came too late".
    name: 'v020_staging_unstaged_late',
    statement: 'ALTER TABLE stagings ADD COLUMN unstaged_late INT NULL',
  },
  {
    // The sample step's lease, claimed with one conditional UPDATE (security gate 2 L6: never check-then-write).
    name: 'v021_sample_lease',
    statement: 'ALTER TABLE sample_setups ADD COLUMN lease_until VARCHAR(32) NULL',
  },
  {
    // The workflow check state per project, kept 5 minutes (security gate 2 re-check 1, N2): only Rulebook's own
    // validators are stored, so this holds transition ids, names and destination statuses only.
    name: 'v022_workflow_cache',
    statement: `CREATE TABLE IF NOT EXISTS workflow_cache (
  project_key VARCHAR(32) NOT NULL PRIMARY KEY,
  transitions_json LONGTEXT NOT NULL,
  read_at VARCHAR(32) NOT NULL
)`,
  },
  {
    // When the flag pass was handed to the flag queue; NULL once a pass finished (task 16p). While it is set, the
    // open requests are "being flagged", never "not checked".
    name: 'v023_staging_flagging_since',
    statement: 'ALTER TABLE stagings ADD COLUMN flagging_since VARCHAR(32) NULL',
  },
];
