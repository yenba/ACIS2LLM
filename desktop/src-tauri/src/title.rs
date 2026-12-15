const WRAPPERS: &[char] = &[
    '"', '\'', '`', '“', '”', '‘', '’', '*', '_',
];

fn trim_wrappers(s: &str) -> &str {
    s.trim_matches(|c| WRAPPERS.contains(&c))
}

pub fn sanitize_title(raw: &str) -> Option<String> {
    let mut title = raw.lines().map(str::trim).find(|l| !l.is_empty())?.to_string();

    // Strip leading markdown heading markers ("# Title", "## Title").
    let without_heading = title.trim_start_matches('#');
    if without_heading.len() != title.len()
        && without_heading.chars().next().is_some_and(char::is_whitespace)
    {
        title = without_heading.trim_start().to_string();
    }

    title = trim_wrappers(title.trim()).trim().to_string();
    if title.to_ascii_lowercase().starts_with("title:") {
        title = title
            .chars()
            .skip("title:".len())
            .collect::<String>()
            .trim()
            .to_string();
    }
    title = trim_wrappers(title.trim()).trim().to_string();

    title = title.replace('–', " - ").replace('—', " - ");
    title = title.split_whitespace().collect::<Vec<_>>().join(" ");
    title = trim_wrappers(&title).trim().to_string();
    while title.ends_with('.') || title.ends_with('…') {
        title.pop();
    }
    if title.chars().count() > 80 {
        let mut short: String = title.chars().take(80).collect();
        if let Some(idx) = short.rfind(' ') {
            if idx >= 32 {
                short.truncate(idx);
            }
        }
        title = short
            .trim_end_matches(|c: char| c.is_whitespace() || c == ',' || c == '-')
            .to_string();
    }
    if title.is_empty() {
        None
    } else {
        Some(title)
    }
}
