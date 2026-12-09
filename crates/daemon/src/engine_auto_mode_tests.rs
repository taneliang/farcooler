use super::{read, unknown_dialog, Dialog};
use crate::engine_question::{DOWN, UP};

/// Not a capture: the dialog as the ticket words it (ov-1769), in the layout of claude's other menus.
pub(crate) const DIALOG: &str = "\
 Auto mode

 Auto mode lets Claude approve its own routine actions without asking you each time.
 Do you want to set it up?

 ❯ 1. Yes, set up auto mode
   2. Not now
   3. Don't show again

 Enter to confirm · Esc to cancel
";

#[test]
fn the_dialog_is_read_by_its_text_and_not_now_is_one_down_from_the_first_option() {
    let dialog = read(DIALOG).expect("the dialog");
    let keys = dialog.not_now().expect("a cursor");
    assert_eq!(keys.moves, [DOWN]);
    assert_eq!(keys.label, "Not now");
    let on_not_now = DIALOG.replace(" ❯ 1. Yes", "   1. Yes").replace("   2. Not now", " ❯ 2. Not now");
    assert!(read(&on_not_now).unwrap().not_now().unwrap().moves.is_empty());
    let on_never = DIALOG.replace(" ❯ 1. Yes", "   1. Yes").replace("   3. Don't", " ❯ 3. Don't");
    assert_eq!(read(&on_never).unwrap().not_now().unwrap().moves, [UP]);
}

#[test]
fn nothing_is_pressed_blind_and_yes_or_never_is_never_pressed() {
    assert_eq!(read(&DIALOG.replace('❯', " ")).unwrap().not_now(), None, "no cursor shown");
    // Whatever the cursor starts on, the keys end on option 2.
    for start in 0..3usize {
        let keys = Dialog { cursor: Some(start) }.not_now().unwrap();
        let end = keys.moves.iter().fold(start as i32, |at, k| if *k == DOWN { at + 1 } else { at - 1 });
        assert_eq!(end, 1);
    }
}

#[test]
fn other_dialogs_are_not_it_and_are_worded_whole_for_needs_you() {
    let other = DIALOG.replace("Not now", "Maybe later");
    assert!(read(&other).is_none());
    let said = unknown_dialog(&other).expect("a dialog");
    assert!(said.contains("Do you want to set it up?") && said.contains("2. Maybe later") && said.contains("Enter to confirm"), "{said}");
    let fourth = DIALOG.replace("   3. Don't show again", "   3. Don't show again\n   4. Tell me more");
    assert!(read(&fourth).is_none());
    let elsewhere = DIALOG.replace("Auto mode", "Plan mode").replace("auto mode", "plan mode");
    assert!(read(&elsewhere).is_none(), "no mention of auto mode");
    let permission = include_str!("../../core/captures/claude-blocked.txt");
    assert!(read(permission).is_none());
    assert_eq!(unknown_dialog(include_str!("../../core/captures/claude-idle-fresh.txt")), None);
}
