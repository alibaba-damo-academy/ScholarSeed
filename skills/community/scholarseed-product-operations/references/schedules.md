# Scheduled tasks

For current-project tasks, start with `scholarseed-cli schedule list` to get
task IDs and revisions. Use `schedule history` for the selected task and its
execution history. Use `schedule update`, `schedule enable` and
`schedule disable` only on an explicit user request with the observed revision.
After a revision conflict, read the latest task before deciding how to proceed.

`schedule delete` and `schedule run` wait for the user's Desktop confirmation.
Use a stable `request_id` for retries of the same manual run. A run receipt
means the scheduler accepted the run. Match its `run_id` to the run entry's
`id` in `schedule history` before reporting that the run succeeded.

Create schedules only when the user explicitly delegates future one-time or recurring work.
Do not execute the requested future work while setting up its schedule. Use the
current conversation's project; without a project, ask the user to select one.
Never write schedule databases, configuration, cron files or operating-system jobs.

Clarify missing task instructions, frequency, clock time and timezone. Reuse an
explicit timezone from current context; otherwise ask rather than guessing. For
weekly schedules confirm the weekdays. Monthly schedules support days 1–31;
months without the chosen day are skipped. Do not silently change dates. Preserve the user's exact scope and
permissions. Default to a concise task name if none is given.

Once these details are clear and the user has requested creation, call
`schedule/create` through `scholarseed-cli`. Do not publish a proposal or ask
for another confirmation. Clarify missing details with ordinary conversation,
without a card; do not create anything until they are complete.

```json
{
  "capability": "schedule",
  "operation": "create",
  "request": {
    "request_id": "research-digest",
    "schedule": {
      "name": "Research digest",
      "prompt": "Find new papers on the user's specified topic and summarize them.",
      "frequency": "weekly",
      "time": "09:00",
      "timezone": "Asia/Shanghai",
      "weekdays": [0, 1, 2, 3, 4],
      "month_day": 1
    }
  }
}
```

Reuse the same `request_id` when retrying the same creation in this conversation;
use a different ID only for a different requested task. Creation saves an enabled
plan with the current conversation model, without executing it now.

Replace the example with the agreed instructions and schedule. `frequency` is
`once`, `interval`, `hourly`, `daily`, `weekly`, `monthly` or `custom`; `time` is 24-hour `HH:MM`; `timezone` is an IANA
identifier. Weekdays use Monday=0 through Sunday=6. Include `weekdays` and
`month_day` even when they are not used by the chosen frequency. Name and prompt
must be nonempty, at most 200 and 20000 characters respectively.

Additional fields depend on the frequency:

- `once`: `once_date` is a future local `YYYY-MM-DD` combined with `time` and `timezone`.
- `interval`: `interval_minutes` is an integer from 1 to 525600, starting from save time; include `time: "00:00"` even though the clock is unused.
- `hourly`: use the minute in `time`, for example `00:15` means minute 15 of each hour.
- `custom`: `cron` is a numeric five-field expression (minute, hour, day, month, weekday), at most 128 characters; include `time: "00:00"` though it is unused. Supports lists, ranges, `*`, and steps on stars or ranges. Sunday is 0 or 7; when day and weekday are both restricted, either may match. No names, macros, seconds or commands. Example `0 9 * * 1-5` means weekdays at 09:00, not Monday through Friday indices used by `weekdays`.

Use only the agreed schedule. Do not convert a local date to UTC or guess a Cron expression if the intent is unclear. Calendar schedules skip nonexistent DST times and use only the first occurrence of repeated local times. An expression with no occurrence in the next eight years cannot be saved.

After creation succeeds, publish the success card with `display-card/publish`:
`{"type":"scheduled-task","content":{"data":{"task_id":"<returned task_id>"}}}`.
Use the returned identity exactly. Do not publish schedule fields or a draft card.
In the accompanying chat reply, state when the task is first scheduled to run.
Use the date, local time and UTC offset from the creation receipt's `first_run_at`.
For example, for `2026-11-30T09:00:00+08:00`, say “首次计划运行时间为 2026 年 11 月 30 日 09:00（UTC+08:00）” in a Chinese conversation.
If creation fails, explain the error and do not claim success or show a success
card. If only card publication fails, the task is already saved: retry publication,
not creation with a new ID. Do not supply `execution`; the host captures the
current model and reasoning effort. Files, folders and skills can be configured
later in the task's edit form.

The saved task belongs to this project. Each run uses the model and references
saved with the task, re-validating access at run time under the current
permission policy, not elevated permissions. If the saved model is unavailable
the run fails visibly instead of silently substituting another model. The app
must be running and the computer awake; runs missed by more than five minutes
are recorded as missed, not silently replayed. One-time tasks are disabled after
their automatic occurrence, including a missed occurrence. Manual runs do not
consume or shift the planned occurrence. Results and failures appear in
Scheduled tasks → Run history; actual run conversations can require user
approval. To edit, pause, delete or run a saved task now, direct the user to that
page; this card is only for creation, not a management API.
