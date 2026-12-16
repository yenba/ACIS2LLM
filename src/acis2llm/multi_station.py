"""Multi-station fetch helpers for xmACIS2Py.

Adds two conveniences on top of `xmacis2py.get_single_station_acis_data`:

  * Comma-separated stations  →  fetch each in parallel and concatenate
    (e.g. ``"KNYC,KJFK,KLGA"``  →  one DataFrame with a ``station`` column)

  * Plus-separated stations   →  fetch each, then backfill missing dates from
    later stations in priority order (e.g. ``"KNYC+OLDER"`` extends KNYC's
    record back in time using OLDER for any dates KNYC doesn't cover)

The upstream multi-station function requires an explicit list of station IDs.
There is no supported region-wide ``"ALL"`` sentinel.
"""

import logging
from concurrent.futures import ThreadPoolExecutor

import pandas as pd
import xmacis2py

logger = logging.getLogger(__name__)

#: ``DataFrame.attrs`` key listing stations whose fetch failed or returned no rows.
FAILED_STATIONS_ATTR = "failed_stations"


def _fetcher(every_year):
    """The function that fetches one station.

    Looked up at call time so tests can patch ``xmacis2py``.
    """
    if every_year:
        from acis2llm.acis_direct import get_yearly_station_data
        return get_yearly_station_data
    return xmacis2py.get_single_station_acis_data


def _fetch_one(station, args, every_year=False):
    """Fetch one station. Returns ``(station, df_or_None, error_or_None)``.

    A TypeError means the caller passed a wrong argument, so it is raised
    instead of being reported as "no data". Other errors (unknown station,
    network failure, unexpected response) are returned as the reason.
    """
    a = args.copy()
    a["station"] = station
    try:
        df = _fetcher(every_year)(**a)
    except TypeError:
        raise
    except Exception as e:  # unknown station, network, bad response
        logger.warning("fetch failed for station %r: %s: %s", station, type(e).__name__, e)
        return station, None, f"{type(e).__name__}: {e}"
    if not isinstance(df, pd.DataFrame) or df.empty:
        return station, None, "no rows returned"
    return station, df, None


def _with_failures(df, failures):
    if failures:
        df.attrs[FAILED_STATIONS_ATTR] = failures
    return df


def _concat_aggregate(stations, args, every_year=False):
    with ThreadPoolExecutor() as ex:
        results = list(ex.map(lambda s: _fetch_one(s, args, every_year), stations))
    dfs = []
    failures = []
    for station, df, error in results:
        if df is None:
            failures.append({"station": station, "reason": error})
            continue
        if "station" not in df.columns:
            df.insert(0, "station", station)
        dfs.append(df)
    out = pd.concat(dfs, ignore_index=True) if dfs else pd.DataFrame()
    return _with_failures(out, failures)


def _backfill(stations, args, label, every_year=False):
    with ThreadPoolExecutor() as ex:
        results = {s: (df, err) for s, df, err in ex.map(lambda s: _fetch_one(s, args, every_year), stations)}

    failures = [{"station": s, "reason": err} for s, (df, err) in results.items() if df is None]
    if stations and results[stations[0]][0] is None:
        logger.warning(
            "primary station %r of %r returned no data; the result holds fallback stations only",
            stations[0], label,
        )

    base = None
    for s in stations:
        df = results[s][0]
        if df is None:
            continue

        if "Date" in df.columns:
            df = df.set_index("Date")
        elif "valid_date" in df.columns:
            df = df.set_index("valid_date")

        base = df if base is None else base.combine_first(df)

    if base is None:
        return _with_failures(pd.DataFrame(), failures)

    base = base.reset_index()
    base["station"] = label
    return _with_failures(base, failures)


def fetch_stations(spec, every_year=False, **kwargs) -> pd.DataFrame:
    """Fetch ACIS data for one or more stations.

    Parameters
    ----------
    spec : str
        Station spec. One of:

        - Single station ID (``"KNYC"``)
        - Comma-separated for aggregation (``"KNYC,KJFK"`` — concatenated rows)
        - Plus-separated for backfill (``"KNYC+OLDER"`` — primary + fallback in priority order)
        - ``"ALL"`` is not supported. xmACIS2Py 2.5.1 requires explicit station
        IDs; pass them as a comma-separated spec instead.
    every_year : bool
        Fetch only ``start_date``'s month and day, once a year up to
        ``end_date``, straight from ACIS (`acis2llm.acis_direct`). Far less
        data for one calendar date across many years. Only ``start_date``
        and ``end_date`` are accepted with it. In years without Feb 29, a
        Feb 29 series returns Feb 28; filter by date.
    **kwargs
        Forwarded to the underlying xmACIS2Py call. Common ones:
        ``start_date``, ``end_date``, ``from_when``, ``time_delta``,
        ``to_csv``, ``return_pandas_df``.

    Returns
    -------
    pandas.DataFrame
        Empty DataFrame on total failure (network down, unknown station, no
        rows). Stations that failed or returned nothing are listed in
        ``df.attrs["failed_stations"]`` as ``{"station", "reason"}`` dicts,
        so a partial result (for example a backfill spec whose primary
        station failed) can be told apart from a complete one.

    Raises
    ------
    TypeError
        For a wrong argument (for example a misspelled keyword), instead of
        returning an empty frame that looks like "no data".
    """
    if not isinstance(spec, str):
        raise TypeError(f"spec must be a string, got {type(spec).__name__}")
    if spec.strip().upper() == "ALL":
        raise ValueError(
            'The "ALL" station spec is not supported by xmACIS2Py 2.5.1. '
            "Pass explicit station IDs, for example 'KNYC,KJFK'."
        )

    args = {"station": spec, **kwargs}

    if "," in spec:
        stations = [s.strip() for s in spec.split(",") if s.strip()]
        return _concat_aggregate(stations, args, every_year)

    if "+" in spec:
        stations = [s.strip() for s in spec.split("+") if s.strip()]
        return _backfill(stations, args, label=spec, every_year=every_year)

    station, df, error = _fetch_one(spec.strip(), args, every_year)
    if df is None:
        return _with_failures(pd.DataFrame(), [{"station": station, "reason": error}])
    return df
