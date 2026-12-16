"""Shared test fixtures."""

import pandas as pd
import pytest

NYC_CSV_PATH = "tests/data/KNYC.csv"


@pytest.fixture
def nyc_df():
    df = pd.read_csv(NYC_CSV_PATH)
    df["Date"] = pd.to_datetime(df["Date"])
    return df


@pytest.fixture(autouse=True)
def _no_network(monkeypatch):
    """Tests must not reach ACIS, Census or Zippopotam: mock them instead."""
    import socket

    def refuse(*args, **kwargs):
        raise RuntimeError("network access in tests is blocked; mock the request")

    monkeypatch.setattr(socket.socket, "connect", refuse)
    monkeypatch.setattr(socket.socket, "connect_ex", refuse)
    monkeypatch.setattr(socket, "create_connection", refuse)
