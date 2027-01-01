use super::*;

fn news(text: &str) -> News { News { key: text.into(), text: text.into(), after_ms: 0, items: vec![], owners_later: false } }

#[test]
fn one_line_keeps_short_news_whole_cuts_the_longest_and_counts_the_rest() {
    let (short, long) = (news("ov-1 failed at check: one\ntest"), news(&"x".repeat(500)));
    let line = told(&[&short, &long], 100, "The tail.");
    assert!(line.starts_with("ov-1 failed at check: one test. xxx"), "{line}");
    assert!(line.ends_with('…') && line.chars().count() == 100, "{line}");
    assert_eq!(told(&[&short], 100, "The tail."), "ov-1 failed at check: one test. The tail.");

    let many: Vec<News> = (1..=6).map(|n| news(&format!("ov-{n} failed."))).collect();
    assert_eq!(told(&many.iter().collect::<Vec<_>>(), 400, ""),
        "ov-1 failed. ov-2 failed. ov-3 failed. And 3 more: run `workflow get`.");
}

#[test]
fn names_past_three_are_counted() {
    let keys: Vec<String> = (1..=5).map(|n| format!("ov-{n}")).collect();
    assert_eq!(named(&keys[..3]), "ov-1, ov-2, ov-3");
    assert_eq!(named(&keys), "ov-1, ov-2, ov-3 and 2 more");
}
