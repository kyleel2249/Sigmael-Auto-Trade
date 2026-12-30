/** The D1 interface the application expects, over SQLite on this phone. Each call is one native transaction. */
export function localD1(name, native = () => globalThis.SigmaelNative) {
  const run = (statements) => {
    const reply = JSON.parse(native().sql(name, JSON.stringify(statements)));
    if (!reply.ok) throw new Error("D1_ERROR: " + reply.error);
    return reply.results;
  };
  const value = (v) => v === undefined ? null : typeof v === "boolean" ? Number(v) : v;
  const shape = (r) => ({ success: true, results: r.rows, meta: { changes: r.changes, last_row_id: r.lastRowId, rows_written: r.changes } });
  const statement = (sql, args = []) => ({
    sql, args,
    bind: (...values) => statement(sql, values.map(value)),
    all: async () => shape(run([{ sql, args }])[0]),
    run: async () => shape(run([{ sql, args }])[0]),
    first: async (column) => {
      const row = run([{ sql, args }])[0].rows[0];
      return row === undefined ? null : column === undefined ? row : row[column] ?? null;
    },
    raw: async () => run([{ sql, args }])[0].rows.map((row) => Object.values(row)),
  });
  return {
    prepare: (sql) => statement(sql),
    batch: async (statements) => statements.length ? run(statements.map((s) => ({ sql: s.sql, args: s.args }))).map(shape) : [],
    exec: async (script) => { const all = splitSql(script); if (all.length) run(all.map((sql) => ({ sql, args: [] }))); return { count: all.length }; },
  };
}

/** Splits a migration file into statements, keeping quoted text and trigger bodies whole. */
export function splitSql(script) {
  const out = [];
  let current = "";
  for (let i = 0; i < script.length; i++) {
    const c = script[i];
    if (c === "-" && script[i + 1] === "-") { while (i < script.length && script[i] !== "\n") i++; current += "\n"; continue; }
    if (c === "/" && script[i + 1] === "*") { const end = script.indexOf("*/", i + 2); i = end < 0 ? script.length : end + 1; current += " "; continue; }
    if (c === "'" || c === '"' || c === "`") {
      let end = i + 1;
      while (end < script.length) { if (script[end] === c) { if (script[end + 1] === c) end += 2; else break; } else end++; }
      current += script.slice(i, end + 1); i = end; continue;
    }
    if (c === ";") {
      const trigger = /^\s*CREATE\s+(TEMP\s+|TEMPORARY\s+)?TRIGGER\b/i.test(current);
      if (trigger && !/\bEND\s*$/i.test(current)) { current += c; continue; }
      if (current.trim()) out.push(current.trim());
      current = "";
      continue;
    }
    current += c;
  }
  if (current.trim()) out.push(current.trim());
  return out;
}
