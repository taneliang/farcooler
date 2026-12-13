//! The fake pane's screen: the emulator every client runs, read back the way `tmux capture-pane -e` writes it.

use std::collections::HashMap;

use farcooler_tmux::windows::PaneModes;
use farcooler_vt::Terminal;
use farcooler_vt::grid::{Cell, Palette, snapshot};

pub(super) struct Screen {
    vt: Terminal,
    colors: Colors,
    pub(super) title: String,
}

impl Screen {
    pub(super) fn new(columns: u16, rows: u16) -> Self {
        let mut vt = Terminal::new(columns, rows);
        vt.set_palette(PALETTE);
        Self { vt, colors: Colors::probe(), title: String::new() }
    }

    pub(super) fn feed(&mut self, bytes: &[u8]) {
        self.vt.feed(bytes);
        if let Some(title) = self.vt.take_signals().title { self.title = title; }
    }

    pub(super) fn resize(&mut self, columns: u16, rows: u16) { self.vt.resize(columns, rows); }
    pub(super) fn size(&self) -> (u16, u16) { (self.vt.columns(), self.vt.rows()) }

    pub(super) fn cursor(&self) -> (u32, u32) {
        let seen = snapshot(&self.vt);
        (u32::from(seen.cursor_column), u32::from(seen.cursor_row))
    }

    pub(super) fn history_size(&self) -> u32 { snapshot(&self.vt).history_size }

    /// The visible rows, a line each.
    pub(super) fn visible(&self) -> String {
        snapshot(&self.vt).rows.iter().map(|row| self.line(&row.cells) + "\n").collect()
    }

    /// The newest `lines` rows above the screen, or its top row when there are none, as tmux answers.
    pub(super) fn history(&mut self, lines: u32) -> String {
        let mut above = Vec::new();
        let held = self.history_size().min(lines);
        if held == 0 { return self.line(&snapshot(&self.vt).rows[0].cells) + "\n"; }
        while above.len() < held as usize {
            // The view's top row, scrolled back one row more each time.
            self.vt.scroll(1);
            above.push(self.line(&snapshot(&self.vt).rows[0].cells) + "\n");
        }
        self.vt.scroll_to_bottom();
        above.into_iter().rev().collect()
    }

    pub(super) fn modes(&self) -> PaneModes {
        PaneModes {
            alternate_screen: self.mode("ALT_SCREEN"),
            mouse_standard: self.mode("MOUSE_REPORT_CLICK"),
            mouse_button: self.mode("MOUSE_DRAG"),
            mouse_any: self.mode("MOUSE_MOTION"),
            mouse_sgr: self.mode("SGR_MOUSE"),
            mouse_utf8: self.mode("UTF8_MOUSE"),
            cursor_visible: self.mode("SHOW_CURSOR"),
            application_cursor_keys: self.mode("APP_CURSOR"),
            application_keypad: self.mode("APP_KEYPAD"),
            wrap: self.mode("LINE_WRAP"),
        }
    }

    pub(super) fn bracketed_paste(&self) -> bool { self.mode("BRACKETED_PASTE") }

    // By name, because the flags' type is the emulator's dependency and not this crate's.
    fn mode(&self, name: &str) -> bool { self.vt.mode().iter_names().any(|(set, _)| set == name) }

    /// One row with its SGR sequences, and without the plain blanks at its end.
    fn line(&self, cells: &[Cell]) -> String {
        let blank = |cell: &&Cell| cell.ch == ' ' && self.style(cell).is_empty();
        let end = cells.len() - cells.iter().rev().take_while(blank).count();
        let (mut out, mut now) = (String::new(), String::new());
        let mut after_wide = false;
        for cell in &cells[..end] {
            if std::mem::replace(&mut after_wide, cell.wide) { continue; }
            let style = self.style(cell);
            if style != now {
                if !now.is_empty() { out.push_str("\x1b[0m"); }
                if !style.is_empty() { out.push_str(&format!("\x1b[{style}m")); }
                now = style;
            }
            out.push(cell.ch);
        }
        if !now.is_empty() { out.push_str("\x1b[0m"); }
        out
    }

    fn style(&self, cell: &Cell) -> String {
        let (fg, dim) = self.colors.foreground(cell.fg);
        let codes = [
            cell.bold.then(|| "1".to_owned()),
            dim.then(|| "2".to_owned()),
            cell.italic.then(|| "3".to_owned()),
            cell.underline.then(|| "4".to_owned()),
            cell.inverse.then(|| "7".to_owned()),
            fg,
            self.colors.background(cell.bg),
        ];
        codes.into_iter().flatten().collect::<Vec<_>>().join(";")
    }
}

/// Nineteen colors far enough apart that each, dimmed or not, is told from every other. The emulator resolves a color
/// before it hands a cell over, so this is how the code that asked for it is found again.
const PALETTE: Palette = Palette {
    ansi: [
        0x10_08_04, 0x20_08_04, 0x30_08_04, 0x40_08_04, 0x50_08_04, 0x60_08_04, 0x70_08_04, 0x80_08_04,
        0x10_88_04, 0x20_88_04, 0x30_88_04, 0x40_88_04, 0x50_88_04, 0x60_88_04, 0x70_88_04, 0x80_88_04,
    ],
    foreground: 0xF0_F0_F0,
    background: 0x00_00_02,
    cursor: 0xF0_F0_F1,
};

/// Each resolved color, back to the SGR code that asks for it and whether it was dimmed.
struct Colors { foreground: HashMap<u32, (Option<String>, bool)>, background: HashMap<u32, Option<String>> }

impl Colors {
    /// Ask the emulator for every color, and write down what it resolved to.
    fn probe() -> Self {
        let mut vt = Terminal::new(2, 1);
        vt.set_palette(PALETTE);
        let mut cell = |code: &str| {
            vt.feed(format!("\x1b[H\x1b[0;{code}mx").as_bytes());
            snapshot(&vt).rows[0].cells[0].clone()
        };
        let code = |color: u32, base: u32| if color < 8 { base + color } else { base + 60 + color - 8 };
        let mut colors = Self { foreground: HashMap::new(), background: HashMap::new() };
        for (dim, sgr) in [(false, "22"), (true, "2")] {
            colors.foreground.insert(cell(&format!("39;{sgr}")).fg, (None, dim));
            for color in 0..16 {
                let fg = code(color, 30);
                colors.foreground.insert(cell(&format!("{fg};{sgr}")).fg, (Some(fg.to_string()), dim));
            }
        }
        colors.background.insert(cell("49").bg, None);
        for color in 0..16 {
            let bg = code(color, 40);
            colors.background.insert(cell(&bg.to_string()).bg, Some(bg.to_string()));
        }
        assert!(colors.foreground.len() == 34 && colors.background.len() == 17, "two colors resolved alike");
        colors
    }

    /// A color outside the sixteen comes back as the RGB it resolved to, and never as dim.
    fn foreground(&self, rgb: u32) -> (Option<String>, bool) {
        self.foreground.get(&rgb).cloned().unwrap_or_else(|| (Some(direct(38, rgb)), false))
    }

    fn background(&self, rgb: u32) -> Option<String> {
        self.background.get(&rgb).cloned().unwrap_or_else(|| Some(direct(48, rgb)))
    }
}

fn direct(base: u32, rgb: u32) -> String {
    format!("{base};2;{};{};{}", rgb >> 16 & 0xff, rgb >> 8 & 0xff, rgb & 0xff)
}
