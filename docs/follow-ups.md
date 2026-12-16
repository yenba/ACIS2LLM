# Follow-ups

Open issues that need a human decision, external evidence, or a larger design change.

## From the December 2026 security and bug review

- **IMP-05, fetch less data (partly done).** `calendar_date_records` now asks
  ACIS for one row per year (an element interval of one year) instead of every
  day: identical results, about half the time, and roughly 3 KB instead of
  900 KB for a long record. Month and season composites still fetch every day
  between the first and last month: ACIS `StnData` ignores `groupby`, and one
  request per year is slower and puts more load on ACIS than one large request.
- **BUG-18, history images.** Inline images now show an "Image not found" note
  with a retry button, and images load only after the message finishes streaming,
  so a chart written during the run is there. A message still shows
  whatever file is at its path today. Storing a copy or the file's modification
  time per message needs a storage design for conversation history.
- **IMP-04, split `App.tsx`.** Message rendering moved to `BotMessage.tsx`.
  The rest (preferences, conversation store, prompt templates) is still one
  component.
- **`omp` names.** Tauri commands (`ask_omp`, `stop_omp`) and log text still say
  `omp`. Renaming touches the Rust/TS interface and has no user-visible effect.
- **Skill requirements after release.** `skills/acis-weather/requirements.txt`
  pins acis2llm 0.3.0, the newest version on PyPI. After 0.4.0 is published,
  run `scripts/lock-skill-requirements.sh` and commit the result.
