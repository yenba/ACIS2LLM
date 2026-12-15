use crate::title::sanitize_title;

#[test]
fn strips_markdown_wrappers_and_headings() {
    assert_eq!(
        sanitize_title("**Denver, CO - Snowfall**"),
        Some("Denver, CO - Snowfall".to_string())
    );
    assert_eq!(
        sanitize_title("# Title: Denver, CO — Snowfall"),
        Some("Denver, CO - Snowfall".to_string())
    );
    assert_eq!(
        sanitize_title("`Denver, CO - Snow`"),
        Some("Denver, CO - Snow".to_string())
    );
    assert_eq!(
        sanitize_title("**Title:** Denver, CO - Snow."),
        Some("Denver, CO - Snow".to_string())
    );
}
