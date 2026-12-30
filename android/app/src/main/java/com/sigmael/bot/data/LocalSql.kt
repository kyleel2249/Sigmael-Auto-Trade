package com.sigmael.bot.data

import android.content.Context
import android.util.Base64
import androidx.sqlite.SQLiteConnection
import androidx.sqlite.SQLiteStatement
import androidx.sqlite.driver.bundled.BundledSQLiteDriver
import androidx.sqlite.execSQL
import org.json.JSONArray
import org.json.JSONObject

private const val INTEGER = 1
private const val FLOAT = 2
private const val BLOB = 4
private const val NULL = 5

/** The app's records, in SQLite files that never leave this phone. A current SQLite ships with the app. */
class LocalSql(context: Context) {
    private val app = context.applicationContext
    private val open = HashMap<String, SQLiteConnection>()

    private fun connection(name: String): SQLiteConnection = open.getOrPut(name) {
        require(name == "portfolio" || name == "agent" || name == "market") { "Unknown database" }
        BundledSQLiteDriver().open(app.getDatabasePath("sigmael-$name.db").also { it.parentFile?.mkdirs() }.absolutePath)
            .apply { execSQL("PRAGMA busy_timeout = 5000") }
    }

    /** Runs the statements in one transaction and returns the rows of each. */
    @Synchronized
    fun run(name: String, request: String): String = try {
        val db = connection(name)
        val statements = JSONArray(request)
        val results = JSONArray()
        db.execSQL("BEGIN IMMEDIATE")
        try {
            for (i in 0 until statements.length()) {
                val item = statements.getJSONObject(i)
                results.put(one(db, item.getString("sql"), item.getJSONArray("args")))
            }
            db.execSQL("COMMIT")
        } catch (e: Throwable) {
            runCatching { db.execSQL("ROLLBACK") }
            throw e
        }
        JSONObject().put("ok", true).put("results", results).toString()
    } catch (e: Exception) {
        JSONObject().put("ok", false).put("error", e.message ?: e.javaClass.simpleName).toString()
    }

    private fun scalar(db: SQLiteConnection, sql: String): Long = db.prepare(sql).use { it.step(); it.getLong(0) }

    private fun one(db: SQLiteConnection, sql: String, args: JSONArray): JSONObject {
        val before = scalar(db, "SELECT total_changes()")
        val rows = JSONArray()
        db.prepare(sql).use { statement ->
            for (i in 0 until args.length()) bind(statement, i + 1, args.get(i))
            while (statement.step()) rows.put(row(statement))
        }
        val changed = scalar(db, "SELECT total_changes()") != before
        return JSONObject().put("rows", rows)
            .put("changes", if (changed) scalar(db, "SELECT changes()") else 0L)
            .put("lastRowId", scalar(db, "SELECT last_insert_rowid()"))
    }

    private fun bind(statement: SQLiteStatement, index: Int, value: Any) {
        when (value) {
            JSONObject.NULL -> statement.bindNull(index)
            is Int -> statement.bindLong(index, value.toLong())
            is Long -> statement.bindLong(index, value)
            is Boolean -> statement.bindLong(index, if (value) 1L else 0L)
            is Number -> statement.bindDouble(index, value.toDouble())
            else -> statement.bindText(index, value.toString())
        }
    }

    private fun row(statement: SQLiteStatement): JSONObject {
        val row = JSONObject()
        for (i in 0 until statement.getColumnCount()) {
            val value: Any = when (statement.getColumnType(i)) {
                NULL -> JSONObject.NULL
                INTEGER -> statement.getLong(i)
                FLOAT -> statement.getDouble(i).takeIf { it.isFinite() } ?: JSONObject.NULL
                BLOB -> Base64.encodeToString(statement.getBlob(i), Base64.NO_WRAP)
                else -> statement.getText(i)
            }
            row.put(statement.getColumnName(i), value)
        }
        return row
    }
}
