# Persist portable file Projects without a database

Projects must be movable, inspectable, recoverable, and entirely local, and the user explicitly rejects a database. We choose versioned JSON documents, content hashes, append-only JSONL run events, atomic file replacement, and a single-writer lock; this makes queries less flexible than a database but keeps the Project transparent and simplifies backup and handoff.
