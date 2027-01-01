package com.beltstock.inventory;

import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.database.sqlite.SQLiteOpenHelper;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.LinkedHashMap;
import java.util.UUID;

final class AndroidShopStore extends SQLiteOpenHelper {
    static final String FORMAT = "beltstock.inventory.v2";
    static final int PORT = 4891;
    private static final String UUID_RE = "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$";
    private static final Set<String> ACTIVITIES = new HashSet<>();
    static {
        ACTIVITIES.add("Generate order"); ACTIVITIES.add("Export order"); ACTIVITIES.add("Copy order");
        ACTIVITIES.add("Export stock"); ACTIVITIES.add("Download template"); ACTIVITIES.add("Download backup");
        ACTIVITIES.add("Download log");
    }
    private final Context context;
    private final File backup;
    private final File log;
    private boolean dirty = true;

    static final class HttpError extends Exception {
        final int status;
        HttpError(int status, String message) { super(message); this.status = status; }
    }

    AndroidShopStore(Context context) throws IOException {
        super(context, "beltstock-shop.sqlite", null, 1);
        this.context = context.getApplicationContext();
        File folder = this.context.getFilesDir();
        backup = new File(folder, "BeltStock-backup.json");
        log = new File(folder, "actions.jsonl");
        File database = this.context.getDatabasePath("beltstock-shop.sqlite");
        if (!database.exists() && (backup.exists() || log.exists())) {
            throw new IOException("A backup already exists but the shop database is missing. Restore the backup explicitly.");
        }
        getWritableDatabase();
        try { replay(events(), null); }
        catch (Exception error) { throw new IOException("Shop history is invalid. Keep the existing backup and log safe.", error); }
        publish();
    }

    @Override public void onCreate(SQLiteDatabase db) {
        db.execSQL("CREATE TABLE shop (id TEXT NOT NULL)");
        db.execSQL("CREATE TABLE actions (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, event TEXT NOT NULL, received TEXT NOT NULL, source TEXT NOT NULL)");
        ContentValues row = new ContentValues();
        row.put("id", UUID.randomUUID().toString());
        db.insertOrThrow("shop", null, row);
    }

    @Override public void onUpgrade(SQLiteDatabase db, int oldVersion, int newVersion) {
        throw new IllegalStateException("Shop database upgrades require an explicit migration.");
    }

    private JSONArray events() throws JSONException {
        JSONArray out = new JSONArray();
        try (Cursor cursor = getReadableDatabase().rawQuery("SELECT event FROM actions ORDER BY seq", null)) {
            while (cursor.moveToNext()) out.put(new JSONObject(cursor.getString(0)));
        }
        return out;
    }

    synchronized String address() {
        return "http://127.0.0.1:" + PORT + "/";
    }

    synchronized JSONObject sync(JSONObject body, boolean remote) throws Exception {
        only(body, "shop", "cursor", "tail", "pending");
        for (String field : new String[]{"shop", "cursor", "tail", "pending"}) if (!body.has(field)) {
            throw new HttpError(400, "Missing sync field: " + field + ".");
        }
        Object shopValue = body.get("shop");
        if (shopValue != JSONObject.NULL && !(shopValue instanceof String)) throw new HttpError(400, "Invalid shop ID.");
        String expected = shopValue == JSONObject.NULL ? null : (String)shopValue;
        if (expected != null) strictUuid(expected);
        int cursor = (int)integer(body, "cursor", 0, Integer.MAX_VALUE);
        Object tailValue = body.get("tail");
        if (tailValue != JSONObject.NULL && !(tailValue instanceof String)) throw new HttpError(400, "Invalid history cursor.");
        String tail = tailValue == JSONObject.NULL ? null : (String)tailValue;
        if (tail != null) strictUuid(tail);
        JSONArray pending = body.getJSONArray("pending");
        SQLiteDatabase db = getWritableDatabase();
        String currentShop;
        try (Cursor row = db.rawQuery("SELECT id FROM shop LIMIT 1", null)) {
            currentShop = row.moveToFirst() ? row.getString(0) : null;
        }
        JSONArray current = events();
        if ((expected == null ? cursor != 0 || pending.length() != 0 : !expected.equals(currentShop)) ||
            (cursor == 0 ? tail != null : cursor > current.length() || !tail.equals(current.getJSONObject(cursor - 1).getString("id")))) {
            throw new HttpError(409, "Different shop or history. Back up this device before connecting to the correct shop.");
        }
        Set<String> seen = new HashSet<>();
        for (int i = 0; i < current.length(); i++) seen.add(current.getJSONObject(i).getString("id"));
        List<JSONObject> accepted = new ArrayList<>();
        JSONArray conflicts = new JSONArray();
        boolean restored = false;
        for (int i = cursor; i < current.length(); i++) restored |= "restore".equals(current.getJSONObject(i).optString("kind"));

        for (int i = 0; i < pending.length(); i++) {
            JSONObject action = pending.getJSONObject(i);
            validateEvent(action);
            String id = action.getString("id");
            try (Cursor prior = db.rawQuery("SELECT event FROM actions WHERE id=?", new String[]{id})) {
                if (prior.moveToFirst()) {
                    if (!canonical(new JSONObject(prior.getString(0))).equals(canonical(action))) {
                        throw new HttpError(409, "An action ID was already used with different data.");
                    }
                    continue;
                }
            }
            if (seen.contains(id)) throw new HttpError(409, "An action ID was already used with different data.");
            if ("restore".equals(action.getString("kind"))) {
                if (remote) throw new HttpError(403, "Only the shop device can restore backups.");
                if (pending.length() != 1 || cursor != current.length()) throw new HttpError(409, "Stock changed. Sync before restoring.");
            }
            if (restored && affectsInventory(action)) {
                conflicts.put(new JSONObject().put("id", id).put("reason", "Shop data was restored. Review before retrying."));
                continue;
            }
            JSONArray candidate = cloneArray(current);
            for (JSONObject item : accepted) candidate.put(item);
            try {
                replay(candidate, action);
            } catch (Conflict conflict) {
                conflicts.put(new JSONObject().put("id", id).put("reason", conflict.getMessage()));
                continue;
            }
            if (!seen.add(id)) throw new HttpError(409, "Duplicate action ID.");
            accepted.add(new JSONObject(action.toString()));
        }

        db.beginTransaction();
        try {
            String received = Instant.now().toString();
            for (JSONObject action : accepted) {
                ContentValues row = new ContentValues();
                row.put("id", action.getString("id"));
                row.put("event", action.toString());
                row.put("received", received);
                row.put("source", remote ? "Tailnet" : "Phone");
                db.insertOrThrow("actions", null, row);
            }
            db.setTransactionSuccessful();
        } finally {
            db.endTransaction();
        }
        if (!accepted.isEmpty()) dirty = true;
        if (dirty) publish();
        JSONArray all = events();
        JSONArray changes = new JSONArray();
        for (int i = cursor; i < all.length(); i++) changes.put(all.getJSONObject(i));
        return new JSONObject().put("shop", currentShop).put("events", changes).put("conflicts", conflicts);
    }

    private static final class Conflict extends Exception {
        Conflict(String message) { super(message); }
    }

    private static boolean affectsInventory(JSONObject action) {
        String kind = action.optString("kind");
        return !"activity".equals(kind) && !"discard".equals(kind);
    }

    private static JSONArray cloneArray(JSONArray source) throws JSONException {
        return new JSONArray(source.toString());
    }

    private static void replay(JSONArray existing, JSONObject next) throws Exception {
        List<JSONObject> events = new ArrayList<>();
        Set<String> ids = new HashSet<>();
        for (int i = 0; i < existing.length(); i++) {
            JSONObject event = existing.getJSONObject(i);
            validateEvent(event);
            if (!ids.add(event.getString("id"))) throw new Conflict("Duplicate action ID.");
            events.add(event);
        }
        if (next != null) {
            validateEvent(next);
            if (!ids.add(next.getString("id"))) throw new Conflict("Duplicate action ID.");
            events.add(next);
        }

        Map<String, Long> balances = new HashMap<>();
        for (int n = 20; n <= 108; n++) balances.put("A" + n, 0L);
        for (int n = 24; n <= 200; n++) balances.put("B" + n, 0L);
        for (int n = 35; n <= 170; n++) balances.put("C" + n, 0L);
        Map<String, JSONObject> active = new LinkedHashMap<>();
        Map<String, Long> minimums = new HashMap<>(), overrides = new HashMap<>();
        Set<String> omitted = new HashSet<>();
        String orderRevision = null;
        for (JSONObject event : events) {
            String kind = event.getString("kind");
            if ("stock".equals(kind)) {
                movement(active, balances, event.getString("id"), event.getString("code"), integer(event, "change", -Long.MAX_VALUE, Long.MAX_VALUE), event.optBoolean("counted"));
            } else if ("minimum".equals(kind)) {
                setMinimum(minimums, event.getString("code"), integer(event, "previous", 0, Long.MAX_VALUE), integer(event, "value", 0, Long.MAX_VALUE));
            } else if ("count".equals(kind) || "sale".equals(kind)) {
                JSONArray items = event.getJSONArray("items");
                Set<String> codes = new HashSet<>();
                for (int i = 0; i < items.length(); i++) {
                    JSONObject item = items.getJSONObject(i);
                    String code = item.getString("code");
                    if (!codes.add(code)) throw new Conflict("Duplicate belt " + code + ".");
                    String childId = item.getString("id");
                    if (!ids.add(childId)) throw new Conflict("Duplicate action ID.");
                    if ("sale".equals(kind)) movement(active, balances, childId, code, -integer(item, "quantity", 1, Long.MAX_VALUE), false);
                    else {
                        if (!canReceive(code)) throw new Conflict("Invalid belt " + code + " for stock counts.");
                        if (item.has("minimum")) {
                            JSONObject min = item.getJSONObject("minimum");
                            setMinimum(minimums, code, integer(min, "previous", 0, Long.MAX_VALUE), integer(min, "value", 0, Long.MAX_VALUE));
                        }
                        if (item.has("available")) {
                            JSONObject count = item.getJSONObject("available");
                            long previous = integer(count, "previous", 0, Long.MAX_VALUE);
                            long value = integer(count, "value", 0, Long.MAX_VALUE);
                            if (balances.getOrDefault(code, 0L) != previous) throw new Conflict("Stock for " + code + " changed. Review the full count before applying it again.");
                            movement(active, balances, childId, code, value - previous, true);
                        }
                    }
                }
            } else if ("order".equals(kind)) {
                String code = event.getString("code");
                if (!canReceive(code)) throw new Conflict("Invalid belt " + code + " for this order.");
                Long previous = event.isNull("previous") ? null : integer(event, "previous", 0, Long.MAX_VALUE);
                if (!equals(previous, overrides.get(code))) throw new Conflict("Order for " + code + " changed on another device. Check the shared order.");
                long value = integer(event, "value", 0, Long.MAX_VALUE);
                overrides.put(code, value);
                if (value == 0) omitted.add(code); else omitted.remove(code);
                orderRevision = event.getString("id");
            } else if ("resetOrder".equals(kind)) {
                if (!event.getString("previous").equals(orderRevision)) throw new Conflict("Order changed. Review it before resetting.");
                overrides.clear(); omitted.clear(); orderRevision = null;
            } else if ("undo".equals(kind) || "delete".equals(kind)) {
                Set<String> targets = new HashSet<>();
                JSONArray selected = event.getJSONArray("targets");
                for (int i = 0; i < selected.length(); i++) {
                    String target = selected.getString(i);
                    if (!targets.add(target)) throw new Conflict("Duplicate entry selected.");
                    JSONObject record = active.get(target);
                    if (record == null) throw new Conflict("An entry is no longer active. Check History.");
                    if ("delete".equals(kind) && (record.getLong("change") < 0 || record.optBoolean("counted"))) {
                        throw new Conflict("Only additions can be deleted. Use Undo for sales or stock counts.");
                    }
                }
                rebuild(active, balances, targets);
            } else if ("restore".equals(kind)) {
                active.clear();
                balances.clear();
                for (int n = 20; n <= 108; n++) balances.put("A" + n, 0L);
                for (int n = 24; n <= 200; n++) balances.put("B" + n, 0L);
                for (int n = 35; n <= 170; n++) balances.put("C" + n, 0L);
                JSONArray records = event.getJSONArray("records");
                for (int i = 0; i < records.length(); i++) {
                    JSONObject record = records.getJSONObject(i);
                    movement(active, balances, record.getString("id"), record.getString("code"), integer(record, "change", -Long.MAX_VALUE, Long.MAX_VALUE), record.optBoolean("counted"));
                }
                minimums.clear();
                JSONObject min = event.getJSONObject("minimums");
                for (String code : keys(min)) minimums.put(code, integer(min, code, 0, Long.MAX_VALUE));
                overrides.clear(); omitted.clear();
                JSONObject order = event.optJSONObject("overrides");
                if (order != null) for (String code : keys(order)) {
                    long value = integer(order, code, 0, Long.MAX_VALUE);
                    overrides.put(code, value);
                    if (value == 0) omitted.add(code);
                }
                orderRevision = overrides.isEmpty() ? null : event.getString("id");
            }
        }
    }

    private static boolean equals(Object a, Object b) { return a == null ? b == null : a.equals(b); }
    private static Set<String> keys(JSONObject object) {
        Set<String> result = new HashSet<>();
        Iterator<String> iterator = object.keys();
        while (iterator.hasNext()) result.add(iterator.next());
        return result;
    }

    private static String canonical(Object value) throws JSONException {
        if (value instanceof JSONObject) {
            JSONObject object = (JSONObject)value;
            List<String> names = new ArrayList<>(keys(object));
            java.util.Collections.sort(names);
            StringBuilder output = new StringBuilder("{");
            for (String name : names) {
                if (output.length() > 1) output.append(',');
                output.append(JSONObject.quote(name)).append(':').append(canonical(object.get(name)));
            }
            return output.append('}').toString();
        }
        if (value instanceof JSONArray) {
            JSONArray array = (JSONArray)value;
            StringBuilder output = new StringBuilder("[");
            for (int i = 0; i < array.length(); i++) {
                if (i > 0) output.append(',');
                output.append(canonical(array.get(i)));
            }
            return output.append(']').toString();
        }
        if (value == JSONObject.NULL) return "null";
        if (value instanceof String) return JSONObject.quote((String)value);
        return value.toString();
    }

    private static boolean canReceive(String code) {
        if (code.isEmpty()) return false;
        int number;
        try { number = Integer.parseInt(code.substring(1)); } catch (RuntimeException error) { return false; }
        if (code.startsWith("A")) return number >= 20 && number <= 108;
        if (code.startsWith("B")) return number >= 24 && number <= 200;
        if (code.startsWith("C")) return number >= 35 && number <= 170;
        return true;
    }

    private static void setMinimum(Map<String, Long> minimums, String code, long previous, long value) throws Conflict {
        if (minimums.getOrDefault(code, 0L) != previous) throw new Conflict("Minimum for " + code + " changed on another device. Check it before setting a new one.");
        minimums.put(code, value);
    }

    private static void movement(Map<String, JSONObject> active, Map<String, Long> balances, String id, String code, long change, boolean counted) throws Exception {
        if (active.containsKey(id)) throw new Conflict("Duplicate stock entry.");
        long next = balances.getOrDefault(code, 0L) + change;
        if (next < 0) throw new Conflict("Insufficient stock for " + code + ". Check related sales.");
        if (next > 9007199254740991L) throw new Conflict("Quantity too large.");
        JSONObject movement = new JSONObject().put("id", id).put("code", code).put("change", change).put("counted", counted);
        active.put(id, movement);
        balances.put(code, next);
    }

    private static void rebuild(Map<String, JSONObject> active, Map<String, Long> balances, Set<String> removed) throws Exception {
        List<JSONObject> remaining = new ArrayList<>();
        for (Map.Entry<String, JSONObject> entry : active.entrySet()) if (!removed.contains(entry.getKey())) remaining.add(entry.getValue());
        active.clear(); balances.clear();
        for (int n = 20; n <= 108; n++) balances.put("A" + n, 0L);
        for (int n = 24; n <= 200; n++) balances.put("B" + n, 0L);
        for (int n = 35; n <= 170; n++) balances.put("C" + n, 0L);
        for (JSONObject record : remaining) movement(active, balances, record.getString("id"), record.getString("code"), record.getLong("change"), record.optBoolean("counted"));
    }

    private static void validateEvent(JSONObject event) throws Exception {
        if (!event.has("id") || !event.has("at") || !event.has("kind")) throw new HttpError(400, "Missing action identity or type.");
        instant(event.getString("at"), "Invalid action date.");
        String kind = event.getString("kind");
        if ("stock".equals(kind)) uuid(event.getString("id")); else strictUuid(event.getString("id"));
        if ("stock".equals(kind)) {
            only(event, "id", "at", "kind", "code", "change", "counted");
            if (!event.has("code") || !event.has("change")) throw new HttpError(400, "Incomplete stock movement.");
            code(event.getString("code"));
            long change = integer(event, "change", -9007199254740991L, 9007199254740991L);
            if (change == 0 || (change > 0 && !canReceive(event.getString("code")))) throw new HttpError(400, "Invalid stock movement.");
            if (event.has("counted") && !Boolean.TRUE.equals(event.get("counted"))) throw new HttpError(400, "Invalid stock count marker.");
        } else if ("minimum".equals(kind)) {
            only(event, "id", "at", "kind", "code", "value", "previous");
            if (!event.has("code")) throw new HttpError(400, "Incomplete minimum change.");
            code(event.getString("code"));
            if (!canReceive(event.getString("code"))) throw new HttpError(400, "Invalid belt number.");
            integer(event, "previous", 0, 9007199254740991L); integer(event, "value", 0, 9007199254740991L);
        } else if ("count".equals(kind) || "sale".equals(kind)) {
            only(event, "id", "at", "kind", "items");
            JSONArray items = event.getJSONArray("items");
            if (items.length() == 0) throw new HttpError(400, "An action must contain at least one belt.");
            for (int i = 0; i < items.length(); i++) {
                JSONObject item = items.getJSONObject(i);
                if ("sale".equals(kind)) {
                    only(item, "id", "code", "quantity"); strictUuid(item.getString("id")); code(item.getString("code")); integer(item, "quantity", 1, 9007199254740991L);
                } else {
                    only(item, "id", "code", "available", "minimum"); strictUuid(item.getString("id")); code(item.getString("code"));
                    if (!item.has("available") && !item.has("minimum")) throw new HttpError(400, "A stock count must change stock or minimum.");
                    for (String field : new String[]{"available", "minimum"}) if (item.has(field)) {
                        JSONObject change = item.getJSONObject(field); only(change, "previous", "value");
                        long oldValue = integer(change, "previous", 0, 9007199254740991L);
                        long newValue = integer(change, "value", 0, 9007199254740991L);
                        if (oldValue == newValue) throw new HttpError(400, "A stock count must change the value.");
                    }
                }
            }
        } else if ("order".equals(kind)) {
            only(event, "id", "at", "kind", "code", "previous", "value");
            code(event.getString("code"));
            if (!canReceive(event.getString("code"))) throw new HttpError(400, "Invalid belt number.");
            integer(event, "value", 0, 9007199254740991L);
            if (!event.has("previous")) throw new HttpError(400, "Incomplete order change.");
            if (!event.isNull("previous")) integer(event, "previous", 0, 9007199254740991L);
        } else if ("resetOrder".equals(kind)) {
            only(event, "id", "at", "kind", "previous");
            strictUuid(event.getString("previous"));
        }
        else if ("undo".equals(kind) || "delete".equals(kind)) {
            only(event, "id", "at", "kind", "targets");
            JSONArray targets = event.getJSONArray("targets");
            if (targets.length() == 0) throw new HttpError(400, "Select at least one history entry.");
            for (int i = 0; i < targets.length(); i++) uuid(targets.getString(i));
        } else if ("restore".equals(kind)) {
            only(event, "id", "at", "kind", "records", "minimums", "overrides");
            JSONArray records = event.getJSONArray("records");
            JSONObject minimums = event.getJSONObject("minimums");
            for (String code : keys(minimums)) { code(code); integer(minimums, code, 0, 9007199254740991L); }
            if (event.has("overrides") && event.isNull("overrides")) throw new HttpError(400, "Invalid restored order.");
            JSONObject overrides = event.optJSONObject("overrides");
            if (event.has("overrides") && overrides == null) throw new HttpError(400, "Invalid restored order.");
            if (overrides != null) for (String code : keys(overrides)) { code(code); integer(overrides, code, 0, 9007199254740991L); }
            for (int i = 0; i < records.length(); i++) {
                JSONObject row = records.getJSONObject(i);
                only(row, "id", "kind", "at", "code", "change", "counted");
                uuid(row.getString("id"));
                if (!"stock".equals(row.getString("kind"))) throw new HttpError(400, "Invalid restored history.");
                instant(row.getString("at"), "Invalid restored date.");
                code(row.getString("code")); integer(row, "change", -9007199254740991L, 9007199254740991L);
                if (integer(row, "change", -9007199254740991L, 9007199254740991L) == 0) throw new HttpError(400, "Invalid restored stock movement.");
                if (row.has("counted") && !Boolean.TRUE.equals(row.get("counted"))) throw new HttpError(400, "Invalid restored stock count marker.");
            }
        } else if ("activity".equals(kind)) {
            only(event, "id", "at", "kind", "action");
            if (!ACTIVITIES.contains(event.getString("action"))) {
                throw new HttpError(400, "Unknown activity.");
            }
        } else if ("discard".equals(kind)) {
            only(event, "id", "at", "kind", "target", "description");
            if (!event.has("target") || !event.has("description") || event.getString("description").length() > 200) throw new HttpError(400, "Invalid discard record.");
            uuid(event.getString("target"));
        } else throw new HttpError(400, "Unknown action type.");
    }

    private static void code(String value) throws HttpError {
        if (!value.matches("^[A-Z][1-9][0-9]*$")) throw new HttpError(400, "Invalid belt number.");
        try { if (Long.parseLong(value.substring(1)) > Integer.MAX_VALUE) throw new NumberFormatException(); }
        catch (NumberFormatException error) { throw new HttpError(400, "Invalid belt number."); }
    }

    private static void uuid(String value) throws HttpError {
        if (!value.matches(UUID_RE) && !value.matches("^legacy-[0-9]+$")) throw new HttpError(400, "Invalid action ID.");
    }

    private static void strictUuid(String value) throws HttpError {
        if (!value.matches(UUID_RE)) throw new HttpError(400, "Invalid action ID.");
    }

    private static void instant(String value, String error) throws HttpError {
        if (!value.matches("^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d+)?Z$")) throw new HttpError(400, error);
        try { Instant.parse(value); } catch (RuntimeException invalid) { throw new HttpError(400, error); }
    }

    private static long integer(JSONObject object, String key, long min, long max) throws HttpError {
        try {
            Object value = object.get(key);
            if (!(value instanceof Number)) throw new NumberFormatException();
            double number = ((Number)value).doubleValue();
            long result = ((Number)value).longValue();
            if (!Double.isFinite(number) || number != result || result < min || result > max) throw new NumberFormatException();
            return result;
        } catch (JSONException | NumberFormatException error) { throw new HttpError(400, "Invalid whole quantity for " + key + "."); }
    }

    private static void only(JSONObject object, String... allowed) throws HttpError {
        Set<String> valid = new HashSet<>();
        for (String key : allowed) valid.add(key);
        for (String key : keys(object)) if (!valid.contains(key)) throw new HttpError(400, "Unexpected field: " + key + ".");
    }

    private void publish() throws IOException {
        JSONArray all;
        synchronized (this) {
            try { all = events(); } catch (JSONException error) { throw new IOException("The shop database contains invalid records.", error); }
        }
        JSONObject backupBody = new JSONObject();
        try { backupBody.put("format", FORMAT).put("events", all); }
        catch (JSONException error) { throw new IOException(error); }
        StringBuilder lines = new StringBuilder();
        try (Cursor cursor = getReadableDatabase().rawQuery("SELECT seq,received,source,event FROM actions ORDER BY seq", null)) {
            while (cursor.moveToNext()) {
                JSONObject row = new JSONObject().put("seq", cursor.getLong(0)).put("received", cursor.getString(1))
                    .put("source", cursor.getString(2)).put("event", new JSONObject(cursor.getString(3)));
                lines.append(row).append('\n');
            }
        } catch (JSONException error) { throw new IOException(error); }
        atomicWrite(backup, backupBody.toString());
        atomicWrite(log, lines.toString());
        dirty = false;
    }

    private static void atomicWrite(File file, String text) throws IOException {
        File temp = new File(file.getParentFile(), file.getName() + ".tmp");
        File previous = new File(file.getParentFile(), file.getName() + ".previous");
        byte[] bytes = text.getBytes(StandardCharsets.UTF_8);
        try (FileOutputStream stream = new FileOutputStream(temp)) {
            stream.write(bytes);
            stream.getFD().sync();
        }
        if (previous.exists() && !previous.delete()) throw new IOException("Cannot rotate the previous shop backup.");
        if (file.exists() && !file.renameTo(previous)) throw new IOException("Cannot preserve the last shop backup.");
        if (!temp.renameTo(file)) {
            if (previous.exists()) previous.renameTo(file);
            throw new IOException("Cannot publish the shop backup.");
        }
        if (previous.exists() && !previous.delete()) throw new IOException("Cannot clean up the previous shop backup.");
    }

    @Override public synchronized void close() {
        super.close();
    }
}
