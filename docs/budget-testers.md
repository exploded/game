# Budget Planner: friends and family round

The top half of this page is written to send to testers as it is. The bottom
half is for running the round.

---

## Please try our Budget Planner

Thanks for helping. Rob Goudie at Consortium Private Wealth asked us to build a
budget planner that works out how much to put aside each payday so your bills
are always covered, and still leaves you money to enjoy. Before anyone else
sees it, we'd like to know where it confuses people.

**It takes about 15 minutes.** You'll need a free account on The Investor
Project:

1. Go to **investorproject.au** and sign in with your email address (there's
   no password: you get a link and a code by email).
2. Open **Learn**, then **Calculators**, then **Budget Planner**, or go
   straight to **investorproject.au/tools/budget**.

**What to try**, in any order:

- **Rob's example household** first, to see what you end up with. Then go back
  to your own budget.
- **Your own figures.** Rough numbers are fine. Nothing you type is sent to us:
  your budget is saved in your browser, on that device only.
- **Going back and forth** between the steps, and closing the page and opening
  it again. It should carry on where you left off.
- **Download** your budget as an Excel file. Open it in Excel, Google Sheets
  or Numbers, change a figure or add a bill, save it, then use **Open a saved
  budget** in the planner to bring it back.
- **Print** it, or save it as a PDF (not in the phone app).
- Under **Options**, turn off **Save on this device**, then try **Clear my
  budget**.

**Then tell us how it went.** The last step has a **How was it?** box: a rating
from 1 to 5 and a comment. Please also reply to the email or message this came
in with:

- what you used it on (iPhone, Android phone, computer, or our phone app);
- a screenshot of anything that looked wrong, **with your figures covered or
  blurred**;
- your answers to these, as short as you like:
  1. Was it clear what to put where?
  2. Did the difference between **Bills** and **Everyday spending** make sense?
  3. Did the **head start** make sense, and would you actually put that much
     aside?
  4. Roughly how long did it take?
  5. Is there anything you expected to find and didn't?

The planner is general in nature only and isn't personal financial advice.

---

## Running the round

**Who to ask**: 6 to 10 people, between them:

- a couple with kids, a single renter, someone in their first job;
- someone on Centrelink payments, someone older or retired;
- someone who isn't confident with money (the planner is for them first);
- iPhone, Android, a computer and the phone app (once testers can get it).

**Before sending it**:

- Check the feedback card is on (`budgetFeedbackOpen` in
  `internal/handler/budget.go`). Ratings and comments arrive at
  `/admin/messages`, starting `[Budget Planner feedback]`.
- Each tester needs to be 18 or older to sign up (the site asks).

**For Rob to confirm**, ideally before the round:

- **Groceries and fuel as Everyday spending**, kept in the everyday account
  with Living money, rather than in Bills as his brief had it. One switch,
  `EVERYDAY_IN_BILLS` in `static/js/budget-calc.js`, changes it back.
- The example household (his brief's $4,000 a fortnight and $30,000 a year of
  bills, made up of rent, power, insurance, rego and the rest).
- The suggested bills, everyday spending and buckets (the chips).
- The wording of the step introductions, "Set it up once" and the head start's
  explanation.

**After the round**:

- Turn the feedback card off (`budgetFeedbackOpen = false`).
- Link Rob's budgeting course from the planner once it exists.
- `/admin/stats` counts plans made, downloads and saved budgets opened
  (totals only).
