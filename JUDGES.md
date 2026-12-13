# Rulebook: guide for judges

Rulebook turns a Confluence policy page into rules that Jira checks at a transition. Each rule cites its sentence, and each decision records the policy version behind it. Before you publish an edit to the policy, it shows what the edit would have blocked.

## What you need
- **A Jira and Confluence site with Rovo.** Use `forge site provision`, or a Cloud developer site with Rovo.
- **Rovo is needed only for Turn into rules.** Try your own and Draft without Rovo work without it.
- **You need to be a Jira admin** for Set up the sample. It creates a project, a workflow and a group.
- **Nothing else to turn on.** The sample attaches Rulebook's validator ("Rulebook policy check") to its own Pay refund transition automatically.

## Install
1. Open the installation link: `<INSTALL LINK>`.
2. Pick your site and install for both Jira and Confluence.
3. The first time you open Rulebook, Atlassian may ask you to allow access. Choose **Allow access**.

## The 2-minute path
Step 1 takes about 4 minutes. Everything after it takes about 2.

1. **Set up the sample (about 4 minutes).** In Jira, open **Apps → Rulebook** and choose **Set up the sample**. It creates:
   - the project **Refunds** (key `RFS`, or `RFS2` if `RFS` is taken), with 145 refund requests labelled `rulebook-sample`: 140 past and 5 open;
   - the group **Finance**, with you in it (**Finance 2** if your site already has a group called Finance);
   - the page **Refund & Payments Policy** in a new Confluence space, **Finance policies** (or in a space you can already write in, if you can't create spaces).

   All of it is sample data: the page's first line says so and names what to delete to remove it, and so does the project's description. Leave the tab open until it says **The sample is ready**.
2. **Open the sample page.** Choose **Open the policy page**.
3. **Turn it into rules.** Under the page title, choose **Rulebook** in the byline, then **Turn into rules**.
   - Rovo chat opens with the Rulebook agent. It reads the page and saves draft rules (confirm if it asks).
   - Without Rovo, the panel says "Rovo isn't available here". Choose **Draft without Rovo** instead.
4. **Approve in the editor.** In the byline, choose **Review 2 draft rules**.
   - Each rule sits beside its sentence (§4 and §5; §1 and §2 are the sample notice). The sentences Jira can't check are listed under "needs a human".
   - Choose **Approve 2 rules**. Version 1 of the policy is now in force.
5. **Try the refusal.** In Jira, open project RFS. Pick the open request still in **Requested** with an Amount over $1,000. It has no approval. Move it with **Pay refund**.
   - Jira refuses the move. The message names the policy, version and sentence: "Refund & Payments Policy v1 §4 requires 1 Finance approval before Pay refund…".
   - The **Rulebook** panel on the request shows the blocked decision and its evidence.
6. **Edit the policy, but don't publish.** On the policy page, choose Edit and change **$500** to **$300** in §4. Then close the editor **without publishing**. Confluence keeps the change as an unpublished draft.
7. **Preview impact.** In the byline, choose **Rulebook → Preview impact**. Rulebook replays the last 30 days of requests, and the open ones, under the edited sentence.
   - You see the sentence diff, a headline with the counts, the outcome strip, and tabs listing each request.
   - The **Open requests affected** tab lists the 3 open refunds between $300 and $500.
8. **Stage change, then publish.** Choose **Stage change**. Then publish the page with exactly that text.
   - Within about 3 minutes, the editor's status changes from **Staged** to **Active**. It reads "v2 active · 3 requests flagged".
   - Publishing other text leaves v1 in force.
9. **See the flagged requests and the audit.**
   - In RFS, the 3 affected open requests have the label `rulebook-needs-action` and one internal comment from Rulebook. Their Rulebook panel shows "Governed by … v2 §4" and "If moved to Pay refund now: would be blocked: no Finance approval yet".
   - In **Apps → Rulebook → Decisions**, the refusal from step 5 is listed with its rule, version, result and who moved it.
10. **Try your own.** In **Apps → Rulebook → Try your own**, paste any sentence from your own policy, for example "Refunds over $500 require Finance approval before Pay refund."
    - Pick a project you administer and its transition, then choose **Draft rule**. The rule is drafted from that project's own fields, groups and transitions.
    - **Create policy page** puts the sentence on a new Confluence page as a draft for you to approve.
    - For your own projects, Jira runs the check only where the workflow has the validator **Rulebook policy check**. To add it, go to the project's workflow, open the transition, choose Validators, then Add. The sample project has it already.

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
- **No Rulebook panel on a request:** open the request's full view. The **Rulebook** button sits with the other apps under the summary, and it opens the panel.
