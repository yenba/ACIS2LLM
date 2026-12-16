"""acis2llm — agent-friendly helpers around xmACIS2Py.

Adds three things on top of `xmacis2py`:

  * ``find_best_station`` — resolve "10001" (ZIP) / "KNYC" (station ID) /
    a street address → station ID (plain "City, State" does not resolve)
  * ``fetch_stations`` — multi-station aggregation (``"A,B"``) and backfill (``"A+B"``)
  * Composite analyses — ``seasonal_summary``, ``monthly_totals_by_year``,
    ``frequency_of_occurrence``, ``monthly_threshold_counts``

For raw daily fetches and per-period statistics (mean/sum/percentile/etc.), use
`xmacis2py` directly. The accompanying `acis-weather` skill in ``skills/`` is
the agent-facing playbook.
"""

from importlib.metadata import PackageNotFoundError
from importlib.metadata import version as _version

from acis2llm.composites import (
    VARIABLE_COLUMN_MAP,
    calendar_date_records,
    frequency_of_occurrence,
    monthly_threshold_counts,
    monthly_totals_by_year,
    seasonal_summary,
)
from acis2llm.geocoding import (
    find_best_station,
    geocode_census,
    is_zip_code,
)
from acis2llm.multi_station import fetch_stations

try:
    __version__ = _version("acis2llm")
except PackageNotFoundError:  # running from a source tree without installing
    __version__ = "0+unknown"

__all__ = [
    "VARIABLE_COLUMN_MAP",
    "calendar_date_records",
    "fetch_stations",
    "find_best_station",
    "frequency_of_occurrence",
    "geocode_census",
    "is_zip_code",
    "monthly_threshold_counts",
    "monthly_totals_by_year",
    "seasonal_summary",
]
