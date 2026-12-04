// A D1-shaped adapter over Node's built-in SQLite, for the Worker's tests. It is not a
// production dependency: the Worker uses the real D1 binding. The adapter implements
// the parts of the D1 API this Worker calls, with a fresh in-memory database per test.

import { DatabaseSync } from "node:sqlite";

class D1Statement {
  constructor(database, sql, args = []) {
    this.database = database;
    this.sql = sql;
    this.args = args;
  }

  bind(...args) {
    return new D1Statement(this.database, this.sql, args.map((value) => (value === undefined ? null : value)));
  }

  async first(column) {
    const row = this.database.prepare(this.sql).get(...this.args) ?? null;
    if (!row) return null;
    return column ? row[column] ?? null : row;
  }

  async all() {
    const rows = this.database.prepare(this.sql).all(...this.args);
    return { success: true, results: rows, meta: { rows_read: rows.length } };
  }

  async run() {
    const info = this.database.prepare(this.sql).run(...this.args);
    return {
      success: true,
      results: [],
      meta: {
        changes: Number(info.changes || 0),
        last_row_id: Number(info.lastInsertRowid || 0),
        duration: 0,
      },
    };
  }
}

class D1Database {
  constructor(database) {
    this.database = database;
  }

  prepare(sql) {
    return new D1Statement(this.database, sql);
  }

  async batch(statements) {
    const results = [];
    for (const statement of statements) results.push(await statement.run());
    return results;
  }

  exec(sql) {
    this.database.exec(sql);
    return this;
  }
}

/** Open an empty D1-compatible database and apply schema.sql. */
export function newD1(schema) {
  const database = new DatabaseSync(":memory:");
  const d1 = new D1Database(database);
  d1.exec("PRAGMA foreign_keys = ON;");
  if (schema) d1.exec(schema);
  return d1;
}
