# KORLIX Sales Funnel

## Revised plan for Enterprise teams

The original Growth Hub plan connected offers, campaign links, inquiries and follow-ups. Funnel Studio now carries that same inquiry through the sale. An owner can discover where leads came from, choose the next action, delegate it and see which offers resulted in recorded wins.

| Goal | Where to work | What happens |
| --- | --- | --- |
| Turn an agreed offer into a page | Page → Meeting to funnel | Paste approved notes. KORLIX uses the draft brand and headline to help generate copy. Review the result, including public claims, before saving. |
| Offer an appointment | Page → Choose from 2MEETU | Pick one of your published calendars. This sets the draft's default next step. Conditional booking routes still take precedence. |
| Check the launch | Preview → Rehearsal | Check required fields, branching and consent without creating inquiries or contacts. Publish separately. |
| Track traffic | Campaign links and Ads workspace | Use a dedicated campaign link. Keep creative review, spending limits and provider approvals separate from publishing the page. |
| Work the pipeline | Sales desk | Start with overdue actions and new inquiries. Search by name, email, source or assignee. Track a current milestone from conversation through demo, discovery, proposal, pilot, recurring client or renewal. |
| Qualify an inquiry | Open deal → NOVA sales coach | Enter an approved business summary. Confirm before using one daily funnel draft. Review the question, suggested next step and reply before use. |
| Coordinate with the team | Open deal → Team handoff | Save your edits. Select a current member of your Workforce organization, review the shared instructions and confirm the task. Only one active task can be linked at a time. |
| Coordinate meetings and outreach | Open deal → 2MEETU booking and Follow-ups | Link a confirmed or completed booking that matches the inquiry email. Review any queued work separately in Follow-ups. |
| Record the outcome | Open deal → Won or Lost | Confirm a win, enter an agreed value in USD, or record a reason for a loss. Closing clears the deal reminder. Check active schedules and Workforce tasks separately. |
| Improve the offer | Results → A/B test | Review sources, campaign returns and weekly outcomes. Test one change, end the test and apply chosen copy to the draft for review. |

## The weekly review

1. Review overdue inquiries and new leads. Assign a next step and due date to each open opportunity.
2. Check deals with upcoming demos or pilots. Confirm that the correct booking is linked and the right teammate has the work.
3. Review recorded wins, missing amounts and loss reasons. Compare sources and campaign outcomes for the same UTC period.
4. Choose one improvement to the headline or call to action. Confirm a live test only when the wording is ready for customers. Compare inquiry rates and later wins before revising the offer.

## How to read Results

- The time filter selects inquiries received on the last 7, 30 or 90 UTC calendar days, including today, or all time. The totals cover the full cohort independently of search, stage filter and pagination. Weekly rows start on Mondays and show up to eight weeks with activity.
- The pipeline is the sum of amounts on open inquiries. The win rate among closed deals is won divided by won plus lost. Inquiry conversion uses wins divided by the entire inquiry cohort. Reopening a deal updates the totals.
- Values come from the owner. No payment, profit or bank deposit is verified. Missing amounts are excluded from sums. Repeat requests, bots and repeated inquiries can affect rates.
- A source is the URL source label. A campaign is credited through its recorded KORLIX link. The value-to-spend ratio uses attributed wins and reported spend in the selected window. Missing reports and sales delays can bias this comparison. Zero or missing spend shows no ratio.
- Experiments split eligible page requests at random. Repeated opens can see different versions. The form nonce associates the visitor's submission with its version for up to 30 minutes. New assignments stop on pause, republish or explicit stop. In-flight valid inquiries can still count. Results show the latest 12 tests. Choosing a version never publishes it automatically.

## Delivery and privacy

The existing inbox remains the authority for deal stages, notes and edit versions. Existing inquiries need no backfill. Activity starts with this release. Deleting an inquiry also removes its attached deal, activity and test attribution. Separate confirmed Workforce tasks follow Workforce retention. Reminder dates appear in Sales desk and do not schedule outbound messages.

The sales coach sends only the approved summary and current stage as business data. The meeting tool uses only the approved notes and draft brand and headline. Keep confidential data out of both inputs. Generated answers are suggestions. Direct access to sales tables and RPCs is restricted to the backend. Enterprise entitlement and ownership are checked on each private operation.

Roll out the additive migration before the server, verify backend health and anonymous denial, then release the web client. New controls appear when the server advertises the capability. To roll back, stop running experiments, restore the prior web and server versions and retain the additive sales data. A separate signed app release is required for installed mobile clients.

Provider account activation, external campaign creation, paid advertising, outbound calls and unattended email remain separate decisions. The owner’s deferred hands-on checks remain open. Automated coverage uses simulated traffic, local PostgreSQL, test actors and mock providers.

## Verification

Run `node --test --test-concurrency=3 test/funnel*.test.mjs` from the backend directory. For each Flutter client, set `KORLIX_FLUTTER_ROOT` to the Flutter SDK root so the responsive tests can load Roboto and Material Icons. Run `flutter test --no-pub test/funnel*.dart test/home_tool_catalog_test.dart` and build the web client with `flutter build web --release --base-href /app/`.
