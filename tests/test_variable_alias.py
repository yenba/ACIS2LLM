from acis2llm.composites import frequency_of_occurrence


def test_variable_alias_works_as_parameter(mocker, nyc_df):
    """``variable=`` is accepted as an alias for ``parameter=``. No network."""
    mocker.patch("acis2llm.composites.fetch_stations", return_value=nyc_df.copy())
    result = frequency_of_occurrence(
        station="KNYC", variable="tmax", threshold=90, comparison=">=",
        month=7, start_year=2020, end_year=2021,
    )
    assert "error" not in result
    assert result["total_years"] > 0


def test_variable_and_parameter_together_raise():
    import pytest

    with pytest.raises(TypeError, match="multiple values"):
        frequency_of_occurrence(
            station="KNYC", parameter="tmax", variable="tmax", threshold=90,
            comparison=">=", month=7, start_year=2020, end_year=2021,
        )
