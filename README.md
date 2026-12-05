# Family events server (Step 1: free feeds only)

Once a day this collects free family events from library, county and town calendars
and saves them as one list the app can read: `docs/events.json`.

No AI and no paid accounts are needed for this step.

| File | What it does |
| --- | --- |
| `sources.json` | The list of places to collect events from |
| `find-feeds.js` | Finds each place's calendar feed link (run once) |
| `fetch-events.js` | Reads every feed and writes `docs/events.json` |
| `ics.js` | Reads calendar files (used by fetch-events.js) |
| `docs/index.html` | A simple page to check the results in a browser |
| `.github/workflows/daily-events.yml` | Runs everything once a day on GitHub |
| `test/run-test.js` | Self-test with sample calendars |

Run on your PC first:

```
node test/run-test.js     # should say "All checks passed."
node find-feeds.js        # finds the calendar feeds and saves them into sources.json
node fetch-events.js      # writes docs/events.json and docs/report.json
```

To add a new place later: add an entry to `sources.json` with its calendar page in `"page"`
and `"urls": []`, then run `node find-feeds.js` again.
