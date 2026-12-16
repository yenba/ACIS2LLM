"""Direct ACIS requests for queries `xmacis2py` cannot narrow.

`xmacis2py.get_single_station_acis_data` always asks for every day between
two dates. To rank one calendar date across 150 years that is about 55,000
rows to use 150. ACIS can return the same day once a year instead (an
element ``interval`` of one year), which is what this module asks for.

The request elements, column names and cleanup are the same as
`xmacis2py`'s, so the DataFrame looks the same to the rest of the library.
"""

import pandas as pd
import requests
from xmacis2py.utils.xmacis2_cleanup import clean_pandas_dataframe

ACIS_STN_DATA_URL = "https://data.rcc-acis.org/StnData"

# Same elements and column names as xmacis2py 2.5.x's single-station request.
_ELEMS = ["maxt", "mint", "avgt", {"name": "avgt", "normal": "departure"},
          "hdd", "cdd", "pcpn", "snow", "snwd", "gdd"]
OUTPUT_COLUMNS = ["Date", "Maximum Temperature", "Minimum Temperature",
                  "Average Temperature", "Average Temperature Departure",
                  "Heating Degree Days", "Cooling Degree Days", "Precipitation",
                  "Snowfall", "Snow Depth", "Growing Degree Days"]

_YEARLY = {"interval": [1, 0, 0], "duration": 1}


class AcisError(RuntimeError):
    """ACIS answered with an error message (for example an unknown station)."""


def yearly_elems():
    """The request elements, each set to one day, once a year."""
    return [dict(e, **_YEARLY) if isinstance(e, dict) else {"name": e, **_YEARLY}
            for e in _ELEMS]


def get_yearly_station_data(station, start_date, end_date):
    """Daily values for one calendar date, once per year.

    ``start_date`` sets the month and day (``"1900-07-04"``); ACIS steps one
    year at a time up to ``end_date``. In years without Feb 29, a Feb 29
    series returns Feb 28: callers that want only Feb 29 must filter by date.

    Returns a DataFrame with the same columns and cleanup as
    `xmacis2py.get_single_station_acis_data`, or an empty one when ACIS has
    no rows. Raises `AcisError` when ACIS reports an error, and
    `requests.HTTPError` for a failed request.
    """
    body = {
        "sid": station.upper(),
        "sdate": str(start_date),
        "edate": str(end_date),
        "elems": yearly_elems(),
        "output": "json",
    }
    # No timeout, like xmacis2py's own request, so a slow ACIS is not cut short.
    response = requests.post(ACIS_STN_DATA_URL, json=body)  # noqa: S113
    response.raise_for_status()
    data = response.json()
    if "error" in data:
        raise AcisError(str(data["error"]))
    rows = data.get("data") or []
    if not rows:
        return pd.DataFrame()
    df = pd.DataFrame(rows, columns=OUTPUT_COLUMNS)
    df = clean_pandas_dataframe(df)
    df["Date"] = pd.to_datetime(df["Date"])
    return df
