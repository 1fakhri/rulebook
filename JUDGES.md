# Rulebook: guide for judges

Rulebook turns a Confluence policy page into rules that Jira checks at a transition. Each rule cites its sentence, and each decision records the policy version behind it. Before you publish an edit to the policy, it shows what the edit would have blocked.

## What you need
- **A Jira and Confluence site with Rovo.** Use `forge site provision`, or a Cloud developer site with Rovo.
- **Rovo is needed only for Turn into rules.** Try your own and Draft without Rovo work without it.
- **You need to be a Jira admin** for Set up the sample. It creates a project, a workflow and a group.
- **Nothing else to turn on.** The sample attaches Rulebook's validator ("Rulebook policy check") to its own Pay refund transition automatically.

## Install
1. Open the installation link: [the installation link](https://developer.atlassian.com/console/install/35c913d0-fae3-4e8c-a7f0-4f8bd57251ae?signature=AYABePfS5iY0RqNlCrjndkOBnNEAAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucBjORiA6hi%2FPv18bi025Gn2AAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDJb%2BPxAAOJV%2FeSgcewIBEIA7vjU1u8QPaPEh1z1LIN0AtMYfvx4VNcr8x0YrgOjSWN9rbDi%2BEjqB1Lw5SGHfWx2BWn%2FpvwoA1MkVskMAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgEup%2BoF15L%2FnhQSGhy3MeVAAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMziN743kw18R6QydcAgEQgDssxdlRyD856PbFJs4rE05zl%2F65oZ5rItCcPlK3aw6Z6LYEuvpRwMjGOp785BU%2F69uJt9gWnLAZqLC%2BTgAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAXZ2Nbw%2BOTVbXHmBvsV8YSsAAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAz7cAW0BTdVn8bdf%2F4CARCAOyOf6HlFXU6skJ%2FZHkIHv2QXD%2BBPzXqwmpCGhaMRxJF4M1H%2FtoF3YJ%2FGJexYmLWdIlwTtT%2F4ADr69BYMAgAAAAAMAAAQAAAAAAAAAAAAAAAAALrF32PvCvSztXFz2Ienu7D%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADIC4SKxqs65qizoDtOZEuba0sqDSdVxXax2t30OmTtDJyN%2BdsB11xmbRqHHGWLjmaR6wfZroPuKR1d150iTEIl83qk%3D&product=jira&product=confluence).
2. Pick your site and install for both Jira and Confluence.
3. The first time you open Rulebook, Atlassian may ask you to allow access. Choose **Allow access**.

## The 2-minute path
Step 1 takes about 4 minutes. Everything after it takes about 2.

1. **Set up the sample (about 4 minutes).** In Jira, open **Apps → Rulebook** and choose **Set up the sample**. It creates:
   - the project **Refunds** (key `RFS`, or `RFS2` if `RFS` is taken), with 145 refund requests labelled `rulebook-sample`: 140 past and 5 open;
   - the group **Finance**, with you in it (**Finance 2** if your site already has a group called Finance);
   - the page **Refund & Payments Policy** in a new Confluence space, **Finance policies** (or in a space you can already write in, if you can't create spaces).

   All of it is sample data: the page's last paragraph says so and names what to delete to remove it, and so does the project's description. Leave the tab open until it says **The sample is ready**.
2. **Open the sample page.** Choose **Open the policy page**.
3. **Turn it into rules.** Under the page title, choose **Rulebook** in the byline, then **Turn into rules**.
   - Rovo chat opens with the Rulebook agent. It reads the page and saves draft rules (confirm if it asks).
   - Without Rovo, the panel says "Rovo isn't available here". Choose **Draft without Rovo** instead.
4. **Approve in the editor.** In the byline, choose **Review 2 draft rules**.
   - Each rule sits beside its sentence (§2 and §3). The sentences Jira can't check are listed under "needs a human".
   - Choose **Approve 2 rules**. Version 1 of the policy is now in force.
5. **Try the refusal.** In Jira, open project RFS. Pick the open request still in **Requested** with an Amount over $1,000. It has no approval. Move it with **Pay refund**.
   - Jira refuses the move. The message names the policy, version and sentence: "Refund & Payments Policy v1 §2 requires 1 Finance approval before Pay refund…".
   - The **Rulebook** panel on the request shows the blocked decision and its evidence.
6. **Edit the policy, but don't publish.** On the policy page, choose Edit and change **$500** to **$300** in §2. Then close the editor **without publishing**. Confluence keeps the change as an unpublished draft.
7. **Preview impact.** In the byline, choose **Rulebook → Preview impact**. Rulebook replays the last 30 days of requests, and the open ones, under the edited sentence.
   - You see the sentence diff, a headline with the counts, the outcome strip, and tabs listing each request.
   - The **Open requests affected** tab lists the 3 open refunds between $300 and $500.
8. **Stage change, then publish.** Choose **Stage change**. Then publish the page with exactly that text.
   - Within about 3 minutes, the editor's status changes from **Staged** to **Active**. It reads "v2 active · 3 requests flagged".
   - Publishing other text leaves v1 in force.
9. **See the flagged requests and the audit.**
   - In RFS, the 3 affected open requests have the label `rulebook-needs-action` and one internal comment from Rulebook. Their Rulebook panel shows "Governed by … v2 §2" and "If moved to Pay refund now: would be blocked: no Finance approval yet".
   - In **Apps → Rulebook → Decisions**, the refusal from step 5 is listed with its rule, version, result and who moved it.
10. **Try your own.** In **Apps → Rulebook → Try your own**, paste any sentence from your own policy, for example "Refunds over $500 require Finance approval before Pay refund."
    - Pick a project you administer and its transition, then choose **Draft rule**. The rule is drafted from that project's own fields, groups and transitions.
    - **Create policy page** puts the sentence on a new Confluence page as a draft for you to approve.
    - For your own projects, Jira runs the check only where the workflow has the validator **Rulebook policy check**. To add it, go to the project's workflow, open the transition, choose Validators, then Add. The sample project has it already.

## Ask from any AI agent (Atlassian MCP)
Rulebook's `check-policy` is also an MCP tool, so an outside agent (Claude Code, Claude, Cursor, any MCP client) can ask whether an issue is allowed under policy. It runs as you: it reads Jira and Confluence with your permissions. For a policy whose page you can't view, it says only whether that policy would refuse the move: no title, section, group, transition or field. When your permissions hide something the check needs (a request's approvals, a field a rule checks, or the request type), it says it couldn't confirm rather than "yes". This feature is in Preview on Atlassian's side.

1. **Switch the tool on (site or org admin, once per site).**
   - Go to **admin.atlassian.com → Apps → Sites →** your site **→ Connected apps → rulebook**.
   - On the **Details** tab, scroll to **Tools**. Under **Expose tools to MCP-compatible apps** (it reads *Disabled* by default), choose **Enable tools**, then confirm. Until this is on, the sign-in screen shows no site to pick.
2. **Open Rulebook in Jira once and choose Allow access** if it asks. The setup in step 1 of the 2-minute path already does this. The tool acts as you, and Atlassian needs that consent first.
3. **Connect your MCP client.** The endpoint is `https://mcp.atlassian.com/forge/35c913d0-fae3-4e8c-a7f0-4f8bd57251ae`. In Claude Code:
   ```
   claude mcp add --transport http rulebook https://mcp.atlassian.com/forge/35c913d0-fae3-4e8c-a7f0-4f8bd57251ae
   ```
   Then run `/mcp` in Claude Code and choose **rulebook** to sign in.
4. **Sign in.** A browser window opens Atlassian's OAuth consent. Sign in, pick the site where Rulebook is installed, and approve.
5. **Ask.** For example: "Using Rulebook, would moving RFS-141 to Pay refund be allowed?" Use the key of the request from step 5 of the 2-minute path.
   - The tool answers in one line, for example: "Would moving RFS-141 to Pay refund be allowed now? No: §2 of "Refund & Payments Policy" v1 applies. When Amount is over $500, 1 Finance approval before Pay refund is required, but no valid approval was found."
   - If you can't view the policy page, the answer says only "No: a Rulebook policy whose page you can't view would refuse this move."
   - Checks from MCP clients and the Rovo agent share one limit: 60 per person per hour (1,000 per site), apart from Rulebook's other limits.

## If something stops
- **Check that Rulebook is connected to both products.** In admin.atlassian.com → **Apps** → **Sites** → your site → **Connected apps**, Rulebook must be listed for **Jira and Confluence**.
  - If Confluence is missing, open **rulebook** → **Connections** and connect Confluence.
  - Then go back to **Apps → Rulebook** and choose **Continue setup** (or **Set up the sample** if the setup hadn't started). The setup tells you this itself when it can't reach Confluence.
- **A paused setup resumes.** **Continue setup** is on **Apps → Rulebook** and under **Settings → Sample data**. It picks up at the step that stopped.
- **Try your own works on team-managed projects too.** If a draft fails, the message names the read that failed and Jira's answer, for example "Rulebook couldn't read KAN's workflow (Jira answered 403)". Your sentence is kept, so you can choose **Try again**.

## Troubleshooting
- **"Allow Rulebook to work as you":**
  - Atlassian is asking for consent. Choose **Allow access** in the prompt, then **Try again**.
  - On a new site, each product (Jira, Confluence) can ask once.
- **The status still says Staged after you published:**
  - Confluence page events can take up to about 3 minutes. Reload the editor.
  - If the byline says the published text differs, publish exactly the text you previewed, or preview again.
- **"Too many tries. Wait a moment and retry." on Preview impact:**
  - Previews are limited to 6 per person per hour (20 per site).
  - Switching the window back to one you already ran shows that run again and doesn't count.
- **Sample setup paused:**
  - The panel says why. Choose **Continue setup** and it picks up where it stopped.
  - Setup runs once per 10 minutes per site.
- **No Preview impact in the byline:** the page has no unpublished change. Edit the page and close it without publishing (step 6). Or open the editor, choose Preview impact, edit a sentence there, and choose **Preview this edit**.
- **The sign-in screen shows no site, or the MCP client lists no Rulebook tool:** a site admin has to choose **Enable tools** under Connected apps → rulebook → Details → Tools (see "Ask from any AI agent"), and you have to pick that site when you sign in.
- **The MCP tool says "Rulebook needs your permission first":** open **Apps → Rulebook** in Jira once, choose **Allow access**, then ask again.
- **No Rulebook panel on a request:** open the request's full view. The **Rulebook** button sits with the other apps under the summary, and it opens the panel.
