//! Reads a plan-view request on stdin and prints `plan_view::json`'s answer: the program the web
//! service's needs tests exec (`services/web/test/needs-core-setup.ts`), since vitest can't load the wasm core.

use std::io::Read;

fn main() {
    let mut request = String::new();
    std::io::stdin().read_to_string(&mut request).expect("a request on stdin");
    print!("{}", farcooler_client::plan_view::json(&request));
}
