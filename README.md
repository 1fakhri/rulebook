# Rulebook

Rulebook is an Atlassian Forge app (Codegeist 2026). It turns a Confluence policy page into rules that Jira checks at the transitions the policy names. Every rule cites the sentences it comes from. Every decision records the policy version that made it.

**Demo video (1:18):** https://youtu.be/SMQnKrU4usI

- **Turn into rules:** the Rovo agent reads the page and drafts one rule per sentence it can check. It uses only the project's own fields, groups and transitions. Without Rovo, Rulebook drafts the rules with its own strict parser.
- **Approve:** a person reviews each draft beside its sentence in the rule editor. Nothing is enforced until then.
- **Enforce:** a Jira workflow validator checks the transition. It refuses with the policy, version and sentence ("Refund policy v1 §2 requires 1 Finance approval before Pay refund when Amount is over $500"). Approvals come from real JSM approval records and the transition history.
- **Preview impact:** before an edit is published, Rulebook replays the requests of the last 30 days, and the open ones, under the edited policy as it was then. It shows which would have been blocked.
- **Stage change:** the previewed version is staged. It becomes active only when the page is published with exactly that text. The open requests it now blocks get flagged.
- **Audit:** every decision is logged with its rule, version, evidence and actor. It shows in the Jira issue panel and in Rulebook → Decisions.
- **Try your own:** paste any sentence from your own policy and see the rule it becomes in your project. Rulebook can then put it on a new policy page as a draft.

![The impact preview: what changing $500 to $300 in the policy would have blocked over the last 30 days (sample data)](docs/editor-preview-draft-diff-1440.png)

![Apps → Rulebook → Policies: each policy page, its version, the rules in force and the decisions they made (sample data)](docs/home-policies-1440.png)

## Run it
1. Install Rulebook on a Jira + Confluence site from the installation link in the Codegeist submission (both products; Rovo is used only for Turn into rules).
2. In Jira, open **Apps → Rulebook** and choose **Set up the sample** (about 4 minutes). It creates the sample project Refunds, the group Finance and the page Refund & Payments Policy, each labelled as sample data.
3. Follow [JUDGES.md](JUDGES.md): turn the page into rules, see Jira refuse a payment, preview a policy edit, stage and publish it, and try your own sentence.

## Architecture

### Forge modules (`manifest.yml`)
| Module | Key | What it does |
|---|---|---|
| `confluence:contentBylineItem` | `rulebook-byline` | Rulebook on a page: its rules and coverage, then Turn into rules, Review drafts, or Preview impact |
| `confluence:globalPage` | `rulebook-editor` | The rule editor (sentences beside rules, approve, edit, remove), the impact preview, Stage change |
| `jira:globalPage` | `rulebook-home` | Apps → Rulebook: Policies, Decisions (audit), Try your own, Settings; first-run onboarding and Set up the sample |
| `jira:issuePanel` | `rulebook-issue-panel` | On a request: the policy version and sentences that govern it, a pre-check ("If moved to Pay refund now: would be blocked: no Finance approval yet"), the last decision with evidence, Request approval, history |
| `jira:adminPage` | `rulebook-settings` | Read-only status (rules in force, sample, app version) |
| `jira:workflowValidator` | `rulebook-validator` | "Rulebook policy check": the enforcement point on a transition |
| `rovo:agent` + 3 `action`s | `rulebook-agent` | `read-policy-page`, `save-draft-rules` (drafts only), `check-policy` ("is RFS-12 allowed under policy, and why?") |
| `rovo:mcp` (Preview) | `rulebook-mcp` | Exposes `check-policy` (read-only, as the invoking user) to outside AI agents through the Atlassian MCP server at `https://mcp.atlassian.com/forge/35c913d0-fae3-4e8c-a7f0-4f8bd57251ae`; `app.rovo` tag `rulebk` |
| `trigger` | `rulebook-page-updated` | `avi:confluence:updated:page`: a publish with exactly the staged text activates the staged version |
| `consumer` ×2 | `rulebook-replay-consumer`, `rulebook-flag-consumer` | The as-of replay (up to 1,000 requests per run) and the flagging of open requests after an activation |
| `scheduledTrigger` | `rulebook-daily-purge` | Removes replays older than 14 days and stale limiter counters |
| `sql` | `main` | Forge SQL (MySQL) storage |

One Custom UI bundle (`static/ui`, React and `@atlaskit` components, ADS tokens bundled as CSS) serves every surface. One resolver function serves every Custom UI call.

### Data flow
```mermaid
flowchart LR
  page[Confluence policy page] -->|read as the user| rovo[Rovo agent: read-policy-page]
  rovo -->|save-draft-rules| drafts[(Draft rules + page version, Forge SQL)]
  page -->|Draft without Rovo: strict parser| drafts
  drafts -->|a person approves in the editor| active[(Active rules vN)]
  edit[Unpublished page edit] -->|Preview impact| replay[Replay consumer: past + open requests, as of each request's transition]
  active --> replay
  replay -->|Stage change| staged[(Staged vN+1)]
  staged -->|page published with exactly that text| trigger[Page trigger] --> active
  trigger --> flags[Flag consumer: label + internal comment on newly blocked open requests]
  jira[Jira transition] -->|Rulebook policy check| validator[Validator]
  active --> validator
  validator -->|allow or refuse with policy, version, sentence| jira
  validator --> decisions[(Decisions: rule, version, evidence, actor)]
  decisions --> panel[Issue panel] & home[Home: Decisions]
```

### Storage (Forge SQL)
`policies`, `policy_versions` (the page's sentences per version, so each rule cites the exact text), `rules` (draft, staged, active, retired), `decisions` (the audit), `replays` (preview runs, 14 days), `stagings`, `notices` (flagged requests), `sample_setups`, `feedback`, `limits`. Nothing leaves Atlassian: no outside servers, analytics or third-party calls.

## Security model
- **Identity comes from the Forge context only** (`req.context.accountId`). Nothing in a payload names the caller.
- **Access is checked as the caller, before any store read.**
  - Policy pages are read with `asUser`.
  - Editing rules needs edit access to the page and Administer projects on the Jira project.
  - Issue data goes only to people who can view the issue. Audit rows are filtered by one JQL search as the caller per page of 50.
  - A policy's title and sentences show only to people who can view its page. Everyone else sees "A Rulebook policy v2 §2".
- **The validator fails closed on what an attacker can influence:**
  - an empty or unreadable field;
  - truncated history or approvals;
  - Jira or Confluence errors and timeouts once rules for the transition are known.

  These refuse with "can't be checked right now". It fails open, letting the transition through, only on Rulebook's own errors and before any rule is known. Each of those is logged as a "Not checked" decision. Self-approvals and withdrawn approvals don't count.
- **Drafts are never enforced.** Rovo can only save drafts. A person approves them, and a staged change goes live only when the page is published with exactly the previewed text.
- **Limits** (per user per hour, plus per site):
  - previews: 6, and 20 per site;
  - drafting: 30;
  - reads: 60, and 600 per site;
  - check-policy (Rovo agent and MCP clients): 60, and 1,000 per site, apart from the read limit;
  - feedback: 5;
  - sample setup: once per 10 minutes per site.

  The issue panel's pre-check uses the read limit. Over the limit, the panel still shows the rules, without the pre-check.
- **Comments Rulebook posts** (Request approval, flags after a policy change) never name the policy. On JSM they are internal.
- Decision reasons store plain text. Error classes go only to the logs.

## How it meets the technical requirement
- **A Forge app on Jira and Confluence:** Confluence byline and global page, Jira global page, issue panel, admin page and workflow validator. Jira is required; Confluence is optional.
- **Rovo:** a Rovo agent with three Forge actions (read the page, save drafts, check an issue). Rovo is needed only for Turn into rules. Draft without Rovo and Try your own work without it.
- **Atlassian MCP:** a `rovo:mcp` module exposes `check-policy` as an MCP tool, so Claude, Cursor or any MCP client can ask "would moving RFS-144 to Pay refund be allowed?" and get the governing policy section back. The tool runs as the signed-in user and reads only with that user's permissions. Only the read-only check is exposed; drafting stays inside Rulebook. Setup: [JUDGES.md](JUDGES.md#ask-from-any-ai-agent-atlassian-mcp).
- **Jira Service Management:** approvals are read from JSM approval records (and from the transition history on non-JSM projects). JSM comments Rulebook posts are internal.
- **Forge platform features:** Forge SQL, async events (queues), a product trigger, a scheduled trigger, and Custom UI served under Forge's CSP.

## Privacy and support
- Privacy: https://github.com/1fakhri/rulebook-support/blob/main/PRIVACY.md
- Support: https://github.com/1fakhri/rulebook-support

Building or changing Rulebook: see [DEVELOPING.md](DEVELOPING.md).
