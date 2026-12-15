pub fn sanitize_title(raw: &str) -> Option<String> {
    let line = raw.lines().map(str::trim).find(|l| !l.is_empty())?;
    let mut title = line
        .trim_matches(|c| matches!(c, '"' | '\'' | '`' | '“' | '”'))
        .to_string();
    if let Some(rest) = title.strip_prefix("Title:").or_else(|| title.strip_prefix("title:")) {
        title = rest.trim().to_string();
    }
    title = title.replace('–', " - ").replace('—', " - ");
    title = title.split_whitespace().collect::<Vec<_>>().join(" ");
    title = title
        .trim_matches(|c| matches!(c, '"' | '\'' | '`' | '“' | '”'))
        .to_string();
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
