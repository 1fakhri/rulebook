# Manual smoke steps
1. `cd static/ui && npm run build`, then `forge lint` and `forge deploy -e production`.
2. Jira: open Apps > Rulebook (global page), an issue (Rulebook panel), Project/Apps admin (Rulebook settings).
3. Confluence: open a page (Rulebook byline) and Apps > Rulebook (editor).
4. Each shows a "Rulebook" heading in the current theme (check light and dark).

## Stage -> publish (Task 14)
Needs app v8+ (scope `read:confluence-content.summary` for page events; upgrade the installation after the deploy).
1. Confluence: open the sample policy page, Edit, change "$500" to "$300", and close the editor WITHOUT publishing (the change stays a draft).
2. Byline > Preview impact (or Rulebook editor > Preview impact): the page draft is previewed; wait for the result.
3. "Stage change": Flag "Staged v<n>. It goes live when you publish the page."; the bar reads "v<n> staged · goes live on publish".
4. Publish the page with exactly that text. Within about 3 minutes (page events can lag) the editor's status cross-fades
   Staged -> Active and reads "v<n> active · <k> requests flagged".
5. Jira RFS: each open request the preview listed under "Open requests affected" that is still open and still blocked has
   the label `rulebook-needs-action` and ONE internal comment from Rulebook:
   "§ Rulebook: A policy changed to v<n> (§<N> now over $300): this request needs <group> approval before Pay refund."
6. Negative: publish a different text instead (for example $350): v<n> stays staged, v<n-1> stays in force, and the
   byline says "Published text differs from what you previewed. Preview again."
