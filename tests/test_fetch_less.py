"""IMP-05: one calendar date across years asks ACIS for one row per year."""

import pandas as pd
import pytest

from acis2llm import acis_direct, composites
from acis2llm.composites import _calendar_date_window, calendar_date_records
from acis2llm.multi_station import FAILED_STATIONS_ATTR, fetch_stations


class FakeResponse:
    def __init__(self, payload, status=200):
        self.payload = payload
        self.status_code = status

    def raise_for_status(self):
        if self.status_code >= 400:
            raise acis_direct.requests.HTTPError(f"HTTP {self.status_code}")

    def json(self):
        return self.payload


ROWS = [
    ["2023-07-04", "88", "72", "80.0", "1.5", "0", "15", "0.00", "0.0", "0", "30"],
    ["2024-07-04", "91", "75", "83.0", "4.2", "0", "18", "T", "0.0", "0", "33"],
    ["2025-07-04", "M", "70", "M", "M", "M", "M", "0.12", "0.0", "0", "M"],
]


@pytest.fixture
def posted(monkeypatch):
    calls = []

    def fake_post(url, json):
        calls.append((url, json))
        return FakeResponse({"data": ROWS})

    monkeypatch.setattr(acis_direct.requests, "post", fake_post)
    return calls


class TestYearlyRequest:
    def test_asks_for_one_day_a_year(self, posted):
        acis_direct.get_yearly_station_data("knyc", "2023-07-04", "2025-07-04")
        url, body = posted[0]
        assert url == "https://data.rcc-acis.org/StnData"
        assert body["sid"] == "KNYC"
        assert (body["sdate"], body["edate"]) == ("2023-07-04", "2025-07-04")
        assert all(e["interval"] == [1, 0, 0] and e["duration"] == 1 for e in body["elems"])
        # Same elements as xmacis2py, departure from normal included
        assert [e["name"] for e in body["elems"]] == [
            "maxt", "mint", "avgt", "avgt", "hdd", "cdd", "pcpn", "snow", "snwd", "gdd"]
        assert body["elems"][3]["normal"] == "departure"

    def test_returns_xmacis2py_shaped_frame(self, posted):
        df = acis_direct.get_yearly_station_data("KNYC", "2023-07-04", "2025-07-04")
        assert list(df.columns) == acis_direct.OUTPUT_COLUMNS
        assert pd.api.types.is_datetime64_any_dtype(df["Date"])
        assert df["Maximum Temperature"].tolist()[:2] == [88, 91]
        assert pd.isna(df["Maximum Temperature"].iloc[2])  # "M" is missing
        assert 0 < df["Precipitation"].iloc[1] < 0.01  # "T" is a trace, as in xmacis2py

    def test_acis_error_is_raised(self, monkeypatch):
        monkeypatch.setattr(acis_direct.requests, "post",
                            lambda url, json: FakeResponse({"error": "Unknown sId"}))
        with pytest.raises(acis_direct.AcisError, match="Unknown sId"):
            acis_direct.get_yearly_station_data("NOPE", "2023-07-04", "2025-07-04")

    def test_http_error_is_raised(self, monkeypatch):
        monkeypatch.setattr(acis_direct.requests, "post",
                            lambda url, json: FakeResponse({}, status=503))
        with pytest.raises(acis_direct.requests.HTTPError):
            acis_direct.get_yearly_station_data("KNYC", "2023-07-04", "2025-07-04")

    def test_no_rows_is_empty(self, monkeypatch):
        monkeypatch.setattr(acis_direct.requests, "post",
                            lambda url, json: FakeResponse({"meta": {}, "data": []}))
        assert acis_direct.get_yearly_station_data("KNYC", "2023-07-04", "2025-07-04").empty


class TestFetchStationsEveryYear:
    def test_uses_the_yearly_request(self, posted, mocker):
        xm = mocker.patch("xmacis2py.get_single_station_acis_data")
        df = fetch_stations("KNYC", every_year=True, start_date="2023-07-04", end_date="2025-07-04")
        assert len(df) == 3
        assert len(posted) == 1
        xm.assert_not_called()

    def test_backfill_spec_fetches_each_station_yearly(self, posted):
        df = fetch_stations("KNYC+KLGA", every_year=True,
                            start_date="2023-07-04", end_date="2025-07-04")
        assert sorted(body["sid"] for _, body in posted) == ["KLGA", "KNYC"]
        assert len(df) == 3 and (df["station"] == "KNYC+KLGA").all()

    def test_failure_is_reported_not_hidden(self, monkeypatch):
        monkeypatch.setattr(acis_direct.requests, "post",
                            lambda url, json: FakeResponse({"error": "Unknown sId"}))
        df = fetch_stations("NOPE", every_year=True, start_date="2023-07-04", end_date="2025-07-04")
        assert df.empty
        assert df.attrs[FAILED_STATIONS_ATTR][0]["reason"] == "AcisError: Unknown sId"

    def test_default_still_uses_xmacis2py(self, mocker):
        xm = mocker.patch("xmacis2py.get_single_station_acis_data", return_value=pd.DataFrame())
        fetch_stations("KNYC", start_date="2023-01-01", end_date="2023-12-31")
        xm.assert_called_once()


class TestCalendarDateWindow:
    def test_ordinary_date(self):
        assert _calendar_date_window(7, 4, 1900, 2025) == ("1900-07-04", "2025-07-04")

    def test_feb_29_snaps_to_leap_years(self):
        assert _calendar_date_window(2, 29, 1901, 2026) == ("1904-02-29", "2024-02-29")

    def test_feb_29_without_a_leap_year(self):
        assert _calendar_date_window(2, 29, 2021, 2023) is None


class TestCalendarDateRecordsFetch:
    def test_requests_only_that_date(self, mocker):
        mocker.patch.object(composites, "_resolve_year_window", return_value=(1990, 2025))
        fetch = mocker.patch.object(composites, "fetch_stations", return_value=pd.DataFrame(
            {"Date": pd.to_datetime(["2024-07-04", "2025-07-04"]), "Maximum Temperature": [91, 88]}))
        result = calendar_date_records("KNYC", 7, 4, "tmax", end_year=2025)
        fetch.assert_called_once_with("KNYC", every_year=True,
                                      start_date="1990-07-04", end_date="2025-07-04")
        assert result["top_n"][0] == {"rank": 1, "year": 2024, "value": 91.0}

    def test_feb_29_drops_feb_28_rows(self, mocker):
        mocker.patch.object(composites, "_resolve_year_window", return_value=(2020, 2025))
        mocker.patch.object(composites, "fetch_stations", return_value=pd.DataFrame({
            "Date": pd.to_datetime(["2020-02-29", "2021-02-28", "2024-02-29"]),
            "Maximum Temperature": [50, 99, 40],
        }))
        result = calendar_date_records("KNYC", 2, 29, "tmax", end_year=2025)
        assert result["total_years"] == 2
        assert [r["year"] for r in result["top_n"]] == [2020, 2024]

    def test_no_leap_year_in_window(self, mocker):
        mocker.patch.object(composites, "_resolve_year_window", return_value=(2021, 2023))
        fetch = mocker.patch.object(composites, "fetch_stations")
        result = calendar_date_records("KNYC", 2, 29, "tmax", start_year=2021, end_year=2023)
        fetch.assert_not_called()
        assert result["total_years"] == 0
        assert "No February 29" in result["summary"]
