fn main() {
    let path = std::env::args().nth(1).unwrap();
    println!("before {:?}", farcooler_store::read_schema(std::path::Path::new(&path)));
    let at = std::time::Instant::now();
    match farcooler_store::Store::open(&path) {
        Ok(store) => println!("opened in {:?}: {:?}; pending answers {} holds {}", at.elapsed(), store.schema(),
            store.pending_answer_wakes().unwrap().len(), store.pending_hold_wakes().unwrap().len()),
        Err(error) => println!("refused: {error}"),
    }
}
