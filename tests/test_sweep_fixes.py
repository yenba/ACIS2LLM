"""Regression tests for the 2026-12 bug sweep fixes."""

from datetime import date
from unittest.mock import MagicMock

import pandas as pd
import pytest

from acis2llm import composites, geocoding
from acis2llm.composites import (
    _parse_month,
    _resolve_column,
    calendar_date_records,
    frequency_of_occurrence,
    monthly_totals_by_year,
    seasonal_summary,
)
from acis2llm.multi_station import FAILED_STATIONS_ATTR, fetch_stations


def _resp(meta):
    r = MagicMock()
    r.status_code = 200
    r.json.return_value = {"meta": meta}
    return r


def _stn(name, sid, ll, start, end=None, state="NY"):
    end = end or f"{date.today().year}-12-31"
    return {
        "name": name, "state": state, "sids": [f"{sid} 1"] if sid else [],
        "ll": ll, "valid_daterange": [[f"{start}-01-01", end]],
    }


# --------------------------------------------------------------------------
# geocoding
# --------------------------------------------------------------------------

class TestZipBeforeStationId:
    def test_known_zip_never_does_direct_lookup(self, mocker):
        mocker.patch.object(geocoding, "_geocode_zip", return_value={
            "lat": 40.78, "lon": -73.97, "display_name": "New York, NY 10024",
        })
        direct = mocker.patch.object(geocoding, "_try_direct_id")
        post = mocker.patch.object(geocoding.requests, "post", return_value=_resp([
            _stn("CENTRAL PARK", "KNYC", [-73.97, 40.78], 1869),
        ]))
        result = geocoding.find_best_station("10024")
        direct.assert_not_called()
        assert result["station_id"] == "KNYC"
        assert "bbox" in post.call_args.kwargs["json"]

    def test_unknown_zip_falls_back_to_wban(self, mocker):
        mocker.patch.object(geocoding, "_geocode_zip", return_value=None)
        mocker.patch.object(geocoding, "_try_direct_id", return_value={"station_id": "14732"})
        assert geocoding.find_best_station("14732")["station_id"] == "14732"

    def test_lowercase_airport_code_is_a_station(self, mocker):
        direct = mocker.patch.object(geocoding, "_try_direct_id", return_value={"station_id": "KNYC"})
        assert geocoding.find_best_station("knyc")["station_id"] == "KNYC"
        direct.assert_called_once_with("KNYC")


class TestBboxSearch:
    def test_station_without_ids_is_skipped(self, mocker):
        mocker.patch.object(geocoding.requests, "post", return_value=_resp([
            _stn("NO IDS", None, [-73.9, 40.7], 1800),
            _stn("CENTRAL PARK", "KNYC", [-73.97, 40.78], 1869),
        ]))
        scored = geocoding._bbox_search(40.78, -73.97, "NY", date.today().year)
        assert [s["id"] for s in scored] == ["KNYC"]

    def test_distance_is_in_miles(self):
        # One degree of latitude is about 69 miles.
        assert geocoding._distance_miles(40.0, -100.0, 41.0, -100.0) == pytest.approx(69.1, abs=0.2)

    def test_backfill_chains_older_colocated_stations(self, mocker):
        mocker.patch.object(geocoding, "geocode_census", return_value={
            "lat": 40.0, "lon": -100.0, "display_name": "Test, NY",
        })
        mocker.patch.object(geocoding.requests, "post", return_value=_resp([
            _stn("MAIN", "KMAN", [-100.0, 40.0], 1950),
            _stn("CO-OP A", "COOPA", [-100.02, 40.02], 1920, "1960-12-31"),
            _stn("CO-OP B", "COOPB", [-100.03, 40.01], 1890, "1925-12-31"),
            _stn("FAR AWAY", "FARX", [-100.45, 40.45], 1850, "1900-12-31"),
        ]))
        result = geocoding.find_best_station("Test, NY")
        assert result["station_id"] == "KMAN+COOPA+COOPB"
        assert result["data_start"] == 1890


class TestStationStartYear:
    def test_spec_takes_earliest_of_each_id(self, mocker):
        years = {"KNYC": "1869", "OLDER": "1820"}

        def post(url, json, timeout):
            return _resp([{"valid_daterange": [[f"{years[json['sids']]}-01-01", "2024-12-31"]]}])

        mocker.patch.object(geocoding.requests, "post", side_effect=post)
        assert geocoding.get_station_start_year("KNYC+OLDER") == 1820
        assert geocoding.get_station_start_year("KNYC") == 1869

    def test_failure_returns_none(self, mocker):
        mocker.patch.object(geocoding.requests, "post", side_effect=OSError("down"))
        assert geocoding.get_station_start_year("KNYC") is None

    def test_unknown_station_returns_none(self, mocker):
        mocker.patch.object(geocoding.requests, "post", return_value=_resp([]))
        assert geocoding.get_station_start_year("NOPE") is None


# --------------------------------------------------------------------------
# composites
# --------------------------------------------------------------------------

class TestResolveColumn:
    def test_short_code_any_case(self):
        assert _resolve_column("TMAX") == "Maximum Temperature"

    def test_full_name_any_case(self):
        assert _resolve_column("snowfall") == "Snowfall"

    def test_unknown_raises(self):
        with pytest.raises(ValueError, match="Unknown parameter"):
            _resolve_column("humidity")


class TestParseMonthEdges:
    def test_bool_rejected(self):
        with pytest.raises(ValueError):
            _parse_month(True)

    def test_integral_float(self):
        assert _parse_month(7.0) == 7


class TestInputChecks:
    def test_comma_station_list_rejected(self):
        with pytest.raises(ValueError, match="comma list"):
            monthly_totals_by_year("KNYC,KJFK", "prcp", 4, start_year=2000, end_year=2001)

    def test_unknown_aggregation_rejected(self):
        with pytest.raises(ValueError, match="aggregation"):
            seasonal_summary("KNYC", "prcp", "winter", 2000, 2001, aggregation="median")


class TestNoData:
    def test_failed_fetch_explains_why(self, mocker):
        empty = pd.DataFrame()
        empty.attrs[FAILED_STATIONS_ATTR] = [{"station": "BAD", "reason": "KeyError: 'data'"}]
        mocker.patch.object(composites, "fetch_stations", return_value=empty)
        result = frequency_of_occurrence("BAD", "tmax", 90, ">=", month=7,
                                         start_year=2000, end_year=2001)
        assert "error" in result and "BAD" in result["error"]

    def test_tables_return_empty_table(self, mocker):
        mocker.patch.object(composites, "fetch_stations", return_value=pd.DataFrame())
        result = monthly_totals_by_year("KNYC", "prcp", 4, start_year=2000, end_year=2001)
        assert result["table"] == []
        assert "No data" in result["summary"]

    def test_unknown_start_year_is_no_data(self, mocker):
        mocker.patch.object(composites, "get_station_start_year", return_value=None)
        fetch = mocker.patch.object(composites, "fetch_stations")
        result = seasonal_summary("NOPE", "snow", "winter")
        assert result["table"] == []
        fetch.assert_not_called()

    def test_end_date_clamped_to_today(self, mocker, nyc_df):
        fetch = mocker.patch.object(composites, "fetch_stations", return_value=nyc_df.copy())
        monthly_totals_by_year("KNYC", "prcp", 12, start_year=2000, end_year=date.today().year + 5)
        assert fetch.call_args.kwargs["end_date"] <= date.today().isoformat()


class TestFrequencyMonthPartial:
    def test_short_month_does_not_count_as_a_year(self, mocker, nyc_df):
        df = nyc_df.copy()
        # Keep only the first 5 days of July 2024, like an unfinished month.
        jul24 = (df["Date"].dt.year == 2024) & (df["Date"].dt.month == 7)
        df = df[~(jul24 & (df["Date"].dt.day > 5))]
        mocker.patch.object(composites, "fetch_stations", return_value=df)
        result = frequency_of_occurrence("KNYC", "tmax", 90, ">=", month=7,
                                         start_year=2020, end_year=2024)
        assert [r["year"] for r in result["table"]] == [2020, 2021, 2022, 2023]


class TestCalendarDateRecordsFixes:
    @pytest.fixture
    def tiny(self, mocker):
        df = pd.DataFrame({
            "Date": pd.to_datetime(["2020-07-04", "2021-07-04", "2022-07-04", "2023-07-04"]),
            "Maximum Temperature": [90, 95, 95, 80],
        })
        mocker.patch.object(composites, "fetch_stations", return_value=df)
        return df

    def test_ties_share_rank(self, tiny):
        result = calendar_date_records("KNYC", 7, 4, "tmax", start_year=2020, end_year=2023)
        assert [(e["year"], e["rank"]) for e in result["top_n"]] == [
            (2021, 1), (2022, 1), (2020, 3), (2023, 4),
        ]

    def test_ascending_ranks_lowest_first(self, tiny):
        result = calendar_date_records("KNYC", "July", 4, "tmax", start_year=2020,
                                       end_year=2023, ascending=True)
        assert result["top_n"][0] == {"rank": 1, "year": 2023, "value": 80.0}
        # end_year in the past: that year is the one compared.
        assert result["current_year"] == 2023
        assert result["is_record"] is True

    def test_year_window_is_applied(self, tiny):
        result = calendar_date_records("KNYC", 7, 4, "tmax", start_year=2022, end_year=2023)
        assert result["total_years"] == 2

    def test_bad_day_type(self, tiny):
        with pytest.raises(ValueError, match="integer"):
            calendar_date_records("KNYC", 7, "4", "tmax")

    def test_fetch_failure_has_error_key(self, mocker):
        mocker.patch.object(composites, "fetch_stations", return_value=pd.DataFrame())
        result = calendar_date_records("KNYC", 7, 4, "tmax", start_year=2020, end_year=2021)
        assert "error" in result
        assert result["top_n"] == []


# --------------------------------------------------------------------------
# multi_station
# --------------------------------------------------------------------------

class TestFetchFailures:
    def test_failures_are_recorded(self, mocker):
        def fake(station, **_):
            if station == "BAD":
                raise KeyError("data")
            return pd.DataFrame({"Date": ["2023-01-01"], "Maximum Temperature": [45]})

        mocker.patch("xmacis2py.get_single_station_acis_data", side_effect=fake)
        result = fetch_stations("KNYC,BAD", start_date="2023-01-01", end_date="2023-01-01")
        assert len(result) == 1
        assert [f["station"] for f in result.attrs[FAILED_STATIONS_ATTR]] == ["BAD"]

    def test_single_station_failure_is_recorded(self, mocker):
        mocker.patch("xmacis2py.get_single_station_acis_data", side_effect=KeyError("data"))
        result = fetch_stations("BAD")
        assert result.empty
        assert result.attrs[FAILED_STATIONS_ATTR][0]["station"] == "BAD"

    def test_type_error_is_raised(self, mocker):
        mocker.patch("xmacis2py.get_single_station_acis_data", side_effect=TypeError("bad kwarg"))
        with pytest.raises(TypeError):
            fetch_stations("KNYC")
