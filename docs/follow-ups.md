# Follow-ups

Open issues that need a human decision, external evidence, or a larger design change.

## From the December 2026 security and bug review

- **IMP-05, fetch less data.** `calendar_date_records` and month composites still
  fetch every day in the year window. `xmacis2py` has no per-day or per-month
  query, so fixing this means calling ACIS directly or caching the full record
  per session. Not done: correctness first, and agents rarely ask more than a
  few questions per station.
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
