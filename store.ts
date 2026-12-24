import { DatabaseSync } from "node:sqlite";
import { closeSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import type { Decision } from "./policy.ts";

// A local transcript for inspection only. No prior messages are sourced from SQLite.
export class Store {
	private db: DatabaseSync;
	constructor(home: string) {
		mkdirSync(home, { recursive: true, mode: 0o700 });
		const path = join(home, "routes.sqlite");
		closeSync(openSync(path, "a", 0o600));
		this.db = new DatabaseSync(path);
		this.db.exec(`
      PRAGMA busy_timeout=500;
      CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY,
        time_ms INTEGER NOT NULL,
        session_id TEXT NOT NULL,
        parent_entry TEXT,
        route TEXT NOT NULL CHECK(route IN ('main','side','fresh')),
        role TEXT NOT NULL CHECK(role IN ('user','assistant')),
        text TEXT NOT NULL,
        reason TEXT,
        prediction TEXT
      );
      CREATE INDEX IF NOT EXISTS session_messages ON messages(session_id, id);
    `);
	}

	save(session: string, entry: string | null, decision: Decision, role: "user" | "assistant", text: string) {
		this.db
			.prepare(
				`INSERT INTO messages
        (time_ms,session_id,parent_entry,route,role,text,reason,prediction)
        VALUES(?,?,?,?,?,?,?,?)`,
			)
			.run(
				Date.now(),
				session,
				entry,
				decision.route,
				role,
				text,
				decision.reason,
				decision.prediction ? JSON.stringify(decision.prediction) : null,
			);
	}
	close() {
		this.db.close();
	}
}
