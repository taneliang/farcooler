//! Reads `{"overview": …, "here": "SHA256:…", "now": ms}` on stdin and prints `account_view::view`'s answer: the
//! program the Account sheet's capture names in `ACCOUNT_VIEW_BIN` (`services/web/test/browser/account-capture.mjs`),
//! since a page there can't load the wasm core.

use std::io::Read;

use serde_json::Value;

fn main() {
    let mut request = String::new();
    std::io::stdin().read_to_string(&mut request).expect("a request on stdin");
    let request: Value = serde_json::from_str(&request).expect("a JSON request");
    let here = request["here"].as_str().filter(|h| !h.is_empty());
    let now = request["now"].as_i64().expect("now in milliseconds");
    print!("{}", farcooler_client::account_view::view(&request["overview"], here, now));
}
