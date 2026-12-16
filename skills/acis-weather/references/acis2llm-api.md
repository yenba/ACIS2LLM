# acis2llm — API Reference

The `acis2llm` package adds three layers on top of `xmacis2py`:

1. **Station discovery** — resolve `"10001"` (ZIP) / `"KNYC"` (station ID) / a full street address → station ID. Plain `"City, State"` strings do **not** resolve — convert to a ZIP first.
2. **Multi-station fetch** — comma-aggregate and `+`-backfill helpers
3. **Composite analyses** — seasonal/monthly aggregates and threshold frequencies, computed across many years with one call

Everything is a normal Python function returning DataFrames or dicts. There is no MCP server, no JSON tool layer.

```python
import xmacis2py
import acis2llm
```

---

## Station discovery — `acis2llm.geocoding`

### `find_best_station(location, prioritize_distance=False)`

```python
acis2llm.find_best_station(location: str, prioritize_distance: bool = False) -> dict
```

Resolve a free-form location to the ACIS station with the longest, most-recent record nearby. `prioritize_distance=True` makes distance count 100× more, for "the closest station" questions. Tries, in order:

1. Direct ACIS StnMeta lookup if `location` is a 4-letter airport code (any case, e.g. `"KNYC"` or `"knyc"`).
2. A 5-digit string is treated as a **ZIP first** (Zippopotam). Only if Zippopotam does not know it is it tried as a 5-digit **WBAN** station number (WBAN, not COOP: COOP IDs are 6 digits). Some ZIPs equal a WBAN number elsewhere, so the ZIP reading wins.
3. Otherwise geocode via US Census (full street address). Plain `"City, State"` strings will **not** resolve — convert to a ZIP first.
4. ACIS bbox search (~0.5° around the geocoded point), scored by:
   - Active record (latest year ≥ current − 1): **+1000**
   - State match with geocoded address: **+2000**
   - Earlier start year: **−1 per year after 1800**
   - Distance: **−200 per 69 miles** (great-circle distance; about −200 per degree of latitude)
   - Stations with no ACIS ID are skipped.

   The single highest-scoring station wins. With these weights, distance can outweigh record length when stations are tightly clustered: e.g. for ZIP 85001 (Phoenix), KLUF (Luke AFB, dist 0.16°, 1951–) beats KPHX (Sky Harbor, dist 0.44°, 1933–) by ~40 points despite KPHX having an 18-year-longer record.
5. Backfill: co-located stations within 10 miles of the winner whose records start earlier are chained, newest first, into a `+`-joined spec like `"KLUF+025282"` or `"A+B+C"`. Pass that string straight to `acis2llm.fetch_stations` (or any composite) to get the combined record.

**Returns** — dict with:

```python
{
    "station_id":          str,        # may be plus-joined for backfill
    "name":                str,
    "coordinates":         [lon, lat],
    "data_start":          int,        # year
    "data_end":            int,
    "record_length_years": int,
    "all_ids":             list[str],
    "geocoded_location":   str,
    "nearby_stations":     list[str],  # up to 5 alternates
}
```

On failure, returns `{"error": "..."}`.

### `geocode_census(location)`

Lower-level geocoder — returns `{"lat", "lon", "display_name"}` or `None`. Tries Zippopotam first for 5-digit ZIPs, falls back to US Census Geocoder (street-address only). Plain `"City, State"` queries return `None` because the Census `onelineaddress` endpoint requires a street-level address.

### `is_zip_code(location) -> bool`

True for `"12345"` or `"12345-6789"`.

---

## Multi-station fetch — `acis2llm.multi_station`

### `fetch_stations(spec, **kwargs)`

```python
acis2llm.fetch_stations(spec: str, **kwargs) -> pandas.DataFrame
```

One DataFrame for one or many stations. `spec` is a station-spec string:

| Spec form | Behavior |
|---|---|
| `"KNYC"` | Single station — calls `xmacis2py.get_single_station_acis_data`. |
| `"KNYC,KJFK,KLGA"` | **Aggregate**: fetch each in parallel, concat with a `station` column. |
| `"KNYC+OLDER"` | **Backfill**: fetch each, then fill missing dates from later stations in priority order. The returned DataFrame has `station=spec`. |
| `"ALL"` | Not supported. xmACIS2Py 2.5.1 requires explicit station IDs; use a comma-separated spec. |

`**kwargs` are forwarded to the underlying xmACIS2Py call. Common ones:
`start_date`, `end_date`, `from_when`, `time_delta`, `to_csv`, `return_pandas_df`.

A failed station (unknown ID, network down, no rows) does not raise: it is left out and listed in `df.attrs["failed_stations"]` as `{"station", "reason"}` dicts, and a warning is logged. If every station fails, the DataFrame is empty and that list says why. A wrong keyword argument raises `TypeError`.

For a backfill spec, a failed primary station is logged as a warning: the result then holds the fallback stations only.

---

## Composites — `acis2llm.composites`

Each composite fetches its own data window and returns a structured dict:

```python
{
    "table":   list[dict],   # per-year rows
    "summary": str,          # one-line headline
}
```

`frequency_of_occurrence` and `monthly_threshold_counts` additionally include `count`, `total_years`, and `percentage` fields.

All composites take a `parameter` argument (matching the keyword used by `xmacis2py.analysis.*`; `variable=` works too). It accepts either a short code (`"tmax"`, `"prcp"`, `"snow"`, …) or a full xmACIS2Py column name (`"Maximum Temperature"`), in any case; short codes are translated via `acis2llm.VARIABLE_COLUMN_MAP`. An unknown name raises `ValueError`.

**Station specs:** composites take one station (`"KNYC"`) or a backfill spec (`"KNYC+OLDER"`). Comma lists (`"KNYC,KJFK"`) raise `ValueError`, because their rows would be added together as if they were one place; call the composite once per station instead.

**No data:** when the fetch fails or the station's start year cannot be looked up, `frequency_of_occurrence` and `monthly_threshold_counts` return `{"error": "..."}`; the table composites return `{"table": [], "summary": "<why>"}`. Requests past today are cut off at today.

### `seasonal_summary(station, parameter, season, ...)`

```python
acis2llm.seasonal_summary(
    station,                    # str — one station or a "+" backfill spec
    parameter,                  # short code or full xmACIS2Py column name
    season,                     # 'winter' | 'spring' | 'summer' | 'fall' | 'autumn'
    start_year=None,            # default: station's earliest year on record
    end_year=None,              # default: current year
    aggregation='sum',          # 'sum' | 'mean' | 'max' | 'min'
)
```

Aggregates `parameter` over a meteorological season, year by year. Winter is Dec–Feb and is labeled by the *ending* year (Dec 2023 → Winter 2024). Years with fewer than ~20 days/month are dropped as partial seasons.

### `monthly_totals_by_year(station, parameter, month, ...)`

```python
acis2llm.monthly_totals_by_year(
    station, parameter, month,  # month: int 1-12, name, or abbreviation
    start_year=None, end_year=None,
    aggregation='sum',          # 'sum' | 'mean' | 'max' | 'min'
)
```

Aggregates `parameter` for one calendar month across many years. e.g. April snowfall in NYC every year on record. Each row has a `partial` flag: `True` when that year has fewer observations than days in the month (for example the current, unfinished month).

### `frequency_of_occurrence(station, parameter, threshold, comparison, ...)`

```python
acis2llm.frequency_of_occurrence(
    station, parameter, threshold,
    comparison,                 # 'above'/'>', 'at_or_above'/'>=', 'below'/'<', 'at_or_below'/'<='
    month=None,                 # provide month OR season, not both
    season=None,
    start_year=None, end_year=None,
)
```

How often (across years) the daily value meets a threshold during a given month or season. Years with > 10% missing data in the target window, or fewer than 20 observed days per month (such as the current, unfinished month), are dropped.

Returned dict adds `count` (years where it happened at all), `total_years`, and `percentage`. Per-row keys: `year`, `days_met` (the count of days the threshold was met that year — sort by this to find the most-extreme year), `mean_value`, `extreme_value` (the most-extreme **observed value** that year, e.g. coldest temp; not a count), `met_condition`.

### `monthly_threshold_counts(...)`

Same signature and return shape as `frequency_of_occurrence` — a thin alias emphasizing the per-year `days_met` counts in `table`. **Despite the name it does not iterate every month**: you must still pass exactly one of `month` or `season`. To compare counts across all twelve months, call this once per month and assemble the results yourself.

### `calendar_date_records(station, month, day, parameter, ...)`

```python
acis2llm.calendar_date_records(
    station,                    # str — one station or a "+" backfill spec
    month,                      # int 1-12 or a name ("July", "jul")
    day,                        # int, must exist in that month (Feb 29 allowed)
    parameter,                  # short code or full xmACIS2Py column name
    n=5,                        # number of top entries to return
    start_year=None,            # default: station's earliest year on record
    end_year=None,              # default: current year
    ascending=False,            # True ranks lowest first (coldest, driest)
)
```

Rank a specific calendar date (e.g. June 9) across all years on record. Fetches the station's record, filters to the matching month+day within `start_year`–`end_year`, and ranks by the parameter value. Tied values share the best rank (two years tied for the record are both rank 1). An impossible date (Feb 30) raises `ValueError`.

Handles Feb 29 naturally — non-leap years simply have no matching rows.

`current_year` is `end_year` when that is in the past, else this year. Month names, `ascending` and tie ranks are new in 0.4.0.

Returns:

```python
{
    'current_year': int,
    'current_value': float | None,    # this year's value, or None if not yet observed
    'current_rank': int | None,       # 1 = most extreme; None if no current data
    'is_record': bool,                # True if current_rank == 1
    'top_n': [
        {'rank': 1, 'year': int, 'value': float},
        ...
    ],
    'total_years': int,               # years with non-null data for this date
    'summary': str,                   # one-line headline
    'error': str,                     # only when no data could be fetched
}
```

---

## Constants

### `acis2llm.VARIABLE_COLUMN_MAP`

```python
{
    "tmax":       "Maximum Temperature",
    "tmin":       "Minimum Temperature",
    "tavg":       "Average Temperature",
    "prcp":       "Precipitation",
    "snow":       "Snowfall",
    "snow_depth": "Snow Depth",
    "awdb":       "Average Daily Water Balance",
    "hdd":        "Heating Degree Days",
    "cdd":        "Cooling Degree Days",
    "gdd":        "Growing Degree Days",
    "tdpa":       "Average Temperature Departure",
}
```

All composite functions accept either short codes or full column names. The xmACIS2Py analysis functions only accept full column names.
