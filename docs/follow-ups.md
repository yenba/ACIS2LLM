# Follow-ups

Open issues that need a human decision, external evidence, or a larger design change.

## From the December 2026 security and bug review

- **IMP-05, fetch less data (partly done).** `calendar_date_records` now asks
  ACIS for one row per year (an element interval of one year) instead of every
  day: identical results, about half the time, and roughly 3 KB instead of
  900 KB for a long record. Month and season composites still fetch every day
  between the first and last month: ACIS `StnData` ignores `groupby`, and one
  request per year is slower and puts more load on ACIS than one large request.
- **BUG-18, older history images.** Answers from before the image copies were
  added have no copy, so they still show whatever file is at the path today.
