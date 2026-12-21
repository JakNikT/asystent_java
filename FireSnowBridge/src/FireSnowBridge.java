// FireSnowBridge.java: Prosty REST API bridge do bazy FireSnow
// 
// Ten program łączy się z bazą FireSnow i udostępnia dane przez REST API
// Wymaga Java 21+ (kompilacja: --release 21; patrz compile.bat)

import com.sun.net.httpserver.HttpServer;
import com.sun.net.httpserver.HttpHandler;
import com.sun.net.httpserver.HttpExchange;

import java.io.*;
import java.net.InetSocketAddress;
import java.sql.*;
import java.time.Instant;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.time.ZoneId;
import java.time.format.DateTimeParseException;
import java.util.Properties;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.locks.ReentrantReadWriteLock;
import java.sql.PreparedStatement;

public class FireSnowBridge {
    
    private static String DB_URL;
    private static String DB_USER;
    private static String DB_PASSWORD;
    private static int API_PORT;
    private static String EQUIPMENT_GROUPS;
    
    // Domyślne grupy sprzętowe: Sezon 27
    private static final String DEFAULT_EQUIPMENT_GROUPS = 
        "130615,130679,131174,131361,131364,131534,131533";
    
    // Przeładowanie bazy tylko przy zmianie plików HSQLDB na dysku lub ręcznym /api/refresh.
    // Czytelnicy (sesje zapytań) trzymają read lock; przeładowanie (SHUTDOWN) wymaga write locka,
    // więc nigdy nie ubija zapytań w locie.
    private static final ReentrantReadWriteLock dbLock = new ReentrantReadWriteLock();
    private static final Object mountLock = new Object();
    private static volatile boolean isDatabaseMounted = false;
    private static volatile long lastDbFilesModified = 0;
    
    /**
     * Loads configuration from config.properties file.
     * Brak pliku lub klucza db.url kończy proces (brak ukrytych domyślnych adresów bazy).
     */
    private static void loadConfig() {
        System.out.println("FireSnowBridge: Loading configuration...");
        Properties props = new Properties();

        try (FileInputStream fis = new FileInputStream("config.properties")) {
            props.load(fis);
        } catch (IOException e) {
            System.err.println("FireSnowBridge: brak config.properties lub db.url");
            System.exit(1);
        }

        DB_URL = props.getProperty("db.url");
        if (DB_URL == null || DB_URL.trim().isEmpty()) {
            System.err.println("FireSnowBridge: brak config.properties lub db.url");
            System.exit(1);
        }
        DB_URL = DB_URL.trim();

        DB_USER = props.getProperty("db.user", "SA");
        DB_PASSWORD = props.getProperty("db.password", "");

        try {
            API_PORT = Integer.parseInt(props.getProperty("api.port", "8081").trim());
        } catch (NumberFormatException e) {
            System.err.println("FireSnowBridge: nieprawidłowy api.port");
            System.exit(1);
        }

        // equipment.groups trafia do SQL konkatenacją - tylko liczby rozdzielone przecinkami
        EQUIPMENT_GROUPS = props.getProperty("equipment.groups", DEFAULT_EQUIPMENT_GROUPS).trim();
        if (!EQUIPMENT_GROUPS.matches("\\d+(,\\d+)*")) {
            System.err.println("FireSnowBridge: nieprawidłowe equipment.groups (oczekiwano: liczby rozdzielone przecinkami)");
            System.exit(1);
        }

        System.out.println("FireSnowBridge: Configuration loaded successfully");
        System.out.println("FireSnowBridge: Database URL: " + DB_URL);
        System.out.println("FireSnowBridge: API Port: " + API_PORT);
        System.out.println("FireSnowBridge: Equipment Groups: " + EQUIPMENT_GROUPS);
    }
    
    /**
     * Extracts base file path from HSQLDB file: URL if applicable
     */
    private static String getFileDbBasePath() {
        if (DB_URL != null && DB_URL.contains("file:")) {
            String path = DB_URL.substring(DB_URL.indexOf("file:") + 5);
            if (path.contains(";")) {
                path = path.substring(0, path.indexOf(";"));
            }
            return path;
        }
        return null;
    }

    /**
     * Checks newest modification timestamp among all HSQLDB files on disk
     */
    private static long getDatabaseFilesLastModified(String basePath) {
        if (basePath == null) return 0;
        String[] extensions = { ".script", ".log", ".properties", ".data", ".lck" };
        long maxMod = 0;
        for (String ext : extensions) {
            File f = new File(basePath + ext);
            if (f.exists()) {
                long lm = f.lastModified();
                if (lm > maxMod) {
                    maxMod = lm;
                }
            }
        }
        return maxMod;
    }

    /**
     * Executes HSQLDB SHUTDOWN to close and unload in-memory database instance.
     * This forces the next connection to mount and read fresh files from disk.
     * MUSI być wywoływane pod write lockiem (brak aktywnych sesji).
     * Nigdy nie wykonuje SHUTDOWN na zdalnym serwerze hsql:// (tylko tryb file:).
     */
    private static void shutdownDatabaseIfMounted() {
        if (getFileDbBasePath() == null) {
            isDatabaseMounted = false;
            return;
        }
        if (!isDatabaseMounted) {
            return;
        }
        System.out.println("FireSnowBridge: Executing HSQLDB SHUTDOWN to reload database from disk...");
        try (Connection conn = DriverManager.getConnection(DB_URL, DB_USER, DB_PASSWORD)) {
            try (Statement stmt = conn.createStatement()) {
                stmt.execute("SHUTDOWN");
                System.out.println("FireSnowBridge: HSQLDB SHUTDOWN completed successfully");
            }
        } catch (SQLException e) {
            System.err.println("FireSnowBridge: SHUTDOWN notice: " + e.getMessage());
        }
        isDatabaseMounted = false;
    }

    /**
     * Czy pliki bazy na dysku są nowsze niż w chwili zamontowania
     */
    private static boolean reloadNeeded() {
        String basePath = getFileDbBasePath();
        return basePath != null && isDatabaseMounted
            && getDatabaseFilesLastModified(basePath) > lastDbFilesModified;
    }

    /**
     * Sesja zapytań: połączenie READ-ONLY + read lock zwalniany przy close().
     */
    static final class DbSession implements AutoCloseable {
        final Connection connection;

        DbSession(Connection connection) {
            this.connection = connection;
        }

        @Override
        public void close() throws SQLException {
            try {
                connection.close();
            } finally {
                dbLock.readLock().unlock();
            }
        }
    }

    /**
     * Otwiera sesję READ-ONLY. Jeśli pliki bazy zmieniły się na dysku, najpierw przeładowuje bazę pod
     * write lockiem (czeka aż zakończą się sesje w toku), potem bierze read lock.
     */
    static DbSession openSession() throws SQLException {
        if (reloadNeeded()) {
            dbLock.writeLock().lock();
            try {
                if (reloadNeeded()) {
                    System.out.println("FireSnowBridge: Database files on disk modified (> " + lastDbFilesModified + ") - reloading fresh data!");
                    shutdownDatabaseIfMounted();
                }
            } finally {
                dbLock.writeLock().unlock();
            }
        }

        dbLock.readLock().lock();
        try {
            Connection conn = DriverManager.getConnection(DB_URL, DB_USER, DB_PASSWORD);
            try {
                conn.setReadOnly(true);

                if (!isDatabaseMounted) {
                    synchronized (mountLock) {
                        if (!isDatabaseMounted) {
                            String basePath = getFileDbBasePath();
                            if (basePath != null) {
                                lastDbFilesModified = getDatabaseFilesLastModified(basePath);
                                System.out.println("FireSnowBridge: Fresh database mounted from disk. Files timestamp: " + lastDbFilesModified);
                            }
                            // lastDbFilesModified ustawione PRZED flagą (reloadNeeded czyta obie)
                            isDatabaseMounted = true;
                        }
                    }
                }

                return new DbSession(conn);
            } catch (SQLException | RuntimeException e) {
                try { conn.close(); } catch (SQLException ignored) { }
                throw e;
            }
        } catch (SQLException | RuntimeException e) {
            dbLock.readLock().unlock();
            throw e;
        }
    }

    /**
     * Ręczne przeładowanie (/api/refresh): write lock + SHUTDOWN - następne zapytanie czyta świeże pliki
     */
    private static void reloadNow() {
        System.out.println("FireSnowBridge: Manual refresh requested - executing SHUTDOWN");
        dbLock.writeLock().lock();
        try {
            shutdownDatabaseIfMounted();
        } finally {
            dbLock.writeLock().unlock();
        }
        System.out.println("FireSnowBridge: Next request will read fresh data from disk");
    }
    
    /**
     * Handler for endpoint /api/health
     * Checks if API is running and can connect to database
     */
    static class HealthHandler implements HttpHandler {
        @Override
        public void handle(HttpExchange exchange) throws IOException {
            System.out.println("FireSnowBridge: Health check requested");
            
            try (DbSession session = openSession()) {
                Connection conn = session.connection;
                // Użyj zmiennej conn do weryfikacji połączenia
                boolean isValid = !conn.isClosed();
                String response = "{\"status\":\"ok\",\"database\":\"connected\",\"connection_valid\":" + isValid + ",\"message\":\"FireSnow Bridge API is running\"}";
                
                sendJson(exchange, 200, response);
                
                System.out.println("FireSnowBridge: Health check OK");
                
            } catch (Exception e) {
                System.err.println("FireSnowBridge: Database connection failed: " + e.getMessage());
                String response = "{\"status\":\"error\",\"database\":\"disconnected\",\"error\":\"" + 
                                escapeJson(e.getMessage()) + "\"}";
                
                sendJson(exchange, 500, response);
            }
        }
    }
    
    /**
     * Handler for endpoint /api/rezerwacje/aktywne
     * Returns list of active reservations
     */
    static class AktywnRezerwacjeHandler implements HttpHandler {
        @Override
        public void handle(HttpExchange exchange) throws IOException {
            System.out.println("FireSnowBridge: Active reservations requested");
            
            try (DbSession session = openSession()) {
                Connection conn = session.connection;
                
                // Fixed SQL with correct column names (discovered via Database Manager)
                // Używamy ABSTRACTENTITYCM dla nazwy klienta (tak jak w wypożyczeniach)
                // i RENT_CUSTOMERS dla imienia/nazwiska jako fallback
                // DODANO: Wykrywanie typu umowy PROMOTOR na podstawie 3 kryteriów:
                // 1. Pozycja o nazwie "PROMOTOR"
                // 2. Literka "p" w uwagach pozycji (DESCRIPTION)
                // 3. Numer dokumentu zaczyna się od "P"
                // DODANO: Filtrowanie wykonanych rezerwacji - wykluczamy rezerwacje które mają już aktywne wypożyczenia
                String sql = 
                    "SELECT " +
                    "  rp.ID as rezerwacja_id, " +
                    "  p.NAME as nazwa_sprzetu, " +
                    "  p.DESCRIPTION as uwagi, " +
                    "  doc.NUMBER as numer_dokumentu, " +
                    "  doc.DESCRIPTION as uwagi_umowy, " +
                    "  ae.CODE as kod_sprzetu, " +
                    "  rp.BEGINDATE as data_od, " +
                    "  rp.ENDDATE as data_do, " +
                    "  rp.PRICE as cena, " +
                    "  rp.RENTOBJECT_ID as obiekt_id, " +
                    "  rp.CUSTOMER_ID as klient_id, " +
                    "  ae_customer.NAME as klient_nazwa, " +
                    "  rc.FORENAME as imie, " +
                    "  rc.SURNAME as nazwisko, " +
                    "  rc.PHONE1 as telefon, " +
                    "  rg_parent.ID as parent_group_id, " +
                    "  CASE " +
                    "    WHEN UPPER(TRIM(p.NAME)) = 'PROMOTOR' THEN 'PROMOTOR' " +
                    "    WHEN UPPER(TRIM(p.DESCRIPTION)) = 'P' THEN 'PROMOTOR' " +
                    "    WHEN UPPER(SUBSTRING(TRIM(doc.NUMBER), 1, 1)) = 'P' THEN 'PROMOTOR' " +
                    "    ELSE 'STANDARD' " +
                    "  END as typumowy " +
                    "FROM RESERVATIONPOSITION rp " +
                    "JOIN ABSTRACTPOSITION p ON p.ID = rp.ID " +
                    "LEFT JOIN ABSTRACTENTITYCM ae ON ae.ID = rp.RENTOBJECT_ID " +
                    "LEFT JOIN ABSTRACTENTITYCM ae_customer ON ae_customer.ID = rp.CUSTOMER_ID " +
                    "LEFT JOIN RENT_CUSTOMERS rc ON rc.ID = rp.CUSTOMER_ID " +
                    "LEFT JOIN RENTOBJECTS ro ON ro.ID = rp.RENTOBJECT_ID " +
                    "LEFT JOIN RENT_GROUPS rg_sub ON rg_sub.ID = ro.RENTGROUP_ID " +
                    "LEFT JOIN RENT_GROUPS rg_parent ON rg_parent.ID = rg_sub.RENTGROUP_ID " +
                    "JOIN RESERVATION_DOCUMENTS rd ON rd.ID = rp.RESERVATIONDOCUMENT_ID " +
                    "JOIN ABSTRACTFACTURABLEDOCUMENT afd ON afd.ID = rd.ID " +
                    "JOIN ABSTRACTCASHABLEDOCUMENT acd ON acd.ID = afd.ID " +
                    "JOIN ABSTRACTDOCUMENT doc ON doc.ID = acd.ID " +
                    "WHERE rp.ENDDATE > CURRENT_TIMESTAMP " +
                    "  AND (rp.STATUS = 0 OR rp.STATUS IS NULL) " +  // Tylko aktywne rezerwacje (0 = aktywna, 1+ = anulowana)
                    // COMMENTED OUT: Problematic type comparison between TIMESTAMP and BIGINT
                    // "  AND NOT EXISTS ( " +  // Wykluczamy rezerwacje które zostały już wykonane (mają aktywne wypożyczenie)
                    // "    SELECT 1 FROM SESSIONINFOFGHJ si " +
                    // "    WHERE si.CUSTOMER_ID = rp.CUSTOMER_ID " +
                    // "      AND si.RENTOBJECT_ID = rp.RENTOBJECT_ID " +
                    // "      AND si.STOPTIME = 0 " +  // Tylko aktywne wypożyczenia
                    // "      AND si.STARTTIME >= rp.BEGINDATE " +  // ERROR: incompatible data types (BIGINT vs TIMESTAMP)
                    // "      AND si.STARTTIME <= rp.BEGINDATE + 86400000 " +  // +1 dzień tolerancji (86400000ms = 24h)
                    // "  ) " +
                    "ORDER BY rp.ID";
                
                Statement stmt = conn.createStatement();
                ResultSet rs = stmt.executeQuery(sql);
                
                StringBuilder json = new StringBuilder("[");
                boolean first = true;
                
                while (rs.next()) {
                    if (!first) json.append(",");
                    first = false;
                    
                    json.append("{");
                    json.append("\"rezerwacja_id\":").append(rs.getLong("rezerwacja_id")).append(",");
                    json.append("\"nazwa_sprzetu\":\"").append(escapeJson(rs.getString("nazwa_sprzetu"))).append("\",");
                    String uwagi = rs.getString("uwagi");
                    if (uwagi != null) {
                        json.append("\"uwagi\":\"").append(escapeJson(uwagi)).append("\",");
                    } else {
                        json.append("\"uwagi\":\"\",");
                    }
                    json.append("\"kod_sprzetu\":\"").append(escapeJson(rs.getString("kod_sprzetu"))).append("\",");
                    json.append("\"data_od\":\"").append(rs.getTimestamp("data_od")).append("\",");
                    json.append("\"data_do\":\"").append(rs.getTimestamp("data_do")).append("\",");
                    json.append("\"cena\":").append(rs.getDouble("cena")).append(",");
                    json.append("\"obiekt_id\":").append(rs.getLong("obiekt_id")).append(",");
                    json.append("\"klient_id\":").append(rs.getLong("klient_id")).append(",");
                    json.append("\"klient_nazwa\":\"").append(escapeJson(rs.getString("klient_nazwa"))).append("\",");
                    json.append("\"imie\":\"").append(escapeJson(rs.getString("imie"))).append("\",");
                    json.append("\"nazwisko\":\"").append(escapeJson(rs.getString("nazwisko"))).append("\",");
                    json.append("\"telefon\":\"").append(escapeJson(rs.getString("telefon"))).append("\",");
                    json.append("\"typumowy\":\"").append(escapeJson(rs.getString("typumowy"))).append("\",");
                    json.append("\"numer_dokumentu\":\"").append(escapeJson(rs.getString("numer_dokumentu"))).append("\",");
                    json.append("\"uwagi_umowy\":\"").append(escapeJson(rs.getString("uwagi_umowy"))).append("\",");
                    Long parentGroupId = rs.getLong("parent_group_id");
                    if (rs.wasNull()) {
                        json.append("\"parent_group_id\":null");
                    } else {
                        json.append("\"parent_group_id\":").append(parentGroupId);
                    }
                    json.append("}");
                }
                
                json.append("]");
                
                rs.close();
                stmt.close();
                
                String response = json.toString();
                
                sendJson(exchange, 200, response);
                
                System.out.println("FireSnowBridge: Returned active reservations");
                
            } catch (Exception e) {
                System.err.println("FireSnowBridge: Database error: " + e.getMessage());
                e.printStackTrace();
                
                sendJson(exchange, 500, "{\"error\":\"Błąd wewnętrzny\"}");
            }
        }
    }
    
    /**
     * Handler for endpoint /api/wypozyczenia/przeszle
     * Returns list of past rentals (returned items, STOPTIME != 0)
     */
    static class PrzeszleWypozyczeniaHandler implements HttpHandler {
        @Override
        public void handle(HttpExchange exchange) throws IOException {
            System.out.println("FireSnowBridge: Past rentals requested");
            
            try (DbSession session = openSession()) {
                Connection conn = session.connection;
                
                // SQL query for past rentals from SESSIONINFOFGHJ table
                String sql = 
                    "SELECT " +
                    "  si.ID as session_id, " +
                    "  si.STARTTIME as data_od, " +
                    "  si.STOPTIME as data_do, " +
                    "  si.REMAININGTIME as pozostaly_czas, " +
                    "  si.PRICE as cena, " +
                    "  si.PAYMENT as zaplacono, " +
                    "  si.RENTOBJECT_ID as obiekt_id, " +
                    "  si.CUSTOMER_ID as klient_id, " +
                    "  si.RENTDOCUMENT_ID as dokument_id, " +
                    "  ae_customer.NAME as klient_nazwa, " +
                    "  ae_equipment.NAME as nazwa_sprzetu, " +
                    "  ae_equipment.CODE as kod_sprzetu, " +
                    "  doc.NUMBER as numer_dokumentu, " +
                    "  rg_parent.ID as parent_group_id " +
                    "FROM SESSIONINFOFGHJ si " +
                    "LEFT JOIN ABSTRACTENTITYCM ae_customer ON ae_customer.ID = si.CUSTOMER_ID " +
                    "LEFT JOIN ABSTRACTENTITYCM ae_equipment ON ae_equipment.ID = si.RENTOBJECT_ID " +
                    "LEFT JOIN ABSTRACTDOCUMENT doc ON doc.ID = si.RENTDOCUMENT_ID " +
                    "LEFT JOIN RENTOBJECTS ro ON ro.ID = si.RENTOBJECT_ID " +
                    "LEFT JOIN RENT_GROUPS rg_sub ON rg_sub.ID = ro.RENTGROUP_ID " +
                    "LEFT JOIN RENT_GROUPS rg_parent ON rg_parent.ID = rg_sub.RENTGROUP_ID " +
                    "WHERE si.STOPTIME != 0 " +  // != 0 = returned rental
                    "ORDER BY si.STOPTIME DESC";
                
                Statement stmt = conn.createStatement();
                ResultSet rs = stmt.executeQuery(sql);
                
                StringBuilder json = new StringBuilder("[");
                boolean first = true;
                
                while (rs.next()) {
                    if (!first) json.append(",");
                    first = false;
                    
                    json.append("{");
                    json.append("\"session_id\":").append(rs.getLong("session_id")).append(",");
                    json.append("\"nazwa_sprzetu\":\"").append(escapeJson(rs.getString("nazwa_sprzetu"))).append("\",");
                    json.append("\"kod_sprzetu\":\"").append(escapeJson(rs.getString("kod_sprzetu"))).append("\",");
                    json.append("\"data_od\":").append(rs.getLong("data_od")).append(",");
                    json.append("\"data_do\":").append(rs.getLong("data_do")).append(",");
                    json.append("\"pozostaly_czas\":").append(rs.getLong("pozostaly_czas")).append(",");
                    json.append("\"cena\":").append(rs.getDouble("cena")).append(",");
                    json.append("\"zaplacono\":").append(rs.getDouble("zaplacono")).append(",");
                    json.append("\"obiekt_id\":").append(rs.getLong("obiekt_id")).append(",");
                    json.append("\"klient_id\":").append(rs.getLong("klient_id")).append(",");
                    json.append("\"dokument_id\":").append(rs.getLong("dokument_id")).append(",");
                    json.append("\"klient_nazwa\":\"").append(escapeJson(rs.getString("klient_nazwa"))).append("\",");
                    json.append("\"numer_dokumentu\":\"").append(escapeJson(rs.getString("numer_dokumentu"))).append("\",");
                    Long parentGroupId = rs.getLong("parent_group_id");
                    if (rs.wasNull()) {
                        json.append("\"parent_group_id\":null");
                    } else {
                        json.append("\"parent_group_id\":").append(parentGroupId);
                    }
                    json.append("}");
                }
                
                json.append("]");
                
                rs.close();
                stmt.close();
                
                String response = json.toString();
                
                sendJson(exchange, 200, response);
                
                System.out.println("FireSnowBridge: Returned past rentals");
                
            } catch (Exception e) {
                System.err.println("FireSnowBridge: Database error: " + e.getMessage());
                e.printStackTrace();
                
                sendJson(exchange, 500, "{\"error\":\"Błąd wewnętrzny\"}");
            }
        }
    }
    
    private static final ZoneId RENTAL_ZONE = ZoneId.of("Europe/Warsaw");

    private record EquipmentReturn(long id, long returnTime, boolean due, String name, String code, Long groupId, Long parentGroupId) {}

    static String equipmentReturnsForDate(Connection conn, LocalDate day, Instant now) throws SQLException {
        // Rental session times are epoch milliseconds; reservation timestamps are local FireSnow times.
        String returnsSql = """
            SELECT events.RENTOBJECT_ID, events.return_time, events.is_due, eq.NAME, eq.CODE,
                   ro.RENTGROUP_ID AS group_id, rg.RENTGROUP_ID AS parent_group_id
            FROM (
                SELECT RENTOBJECT_ID, MAX(STOPTIME) AS return_time, FALSE AS is_due
                FROM SESSIONINFOFGHJ
                WHERE STOPTIME >= ? AND STOPTIME < ? AND STOPTIME <> 0 AND RENTOBJECT_ID > 0
                GROUP BY RENTOBJECT_ID
                UNION ALL
                SELECT RENTOBJECT_ID, MIN(STARTTIME + REMAININGTIME) AS return_time, TRUE AS is_due
                FROM SESSIONINFOFGHJ
                WHERE STOPTIME = 0 AND RENTOBJECT_ID > 0 AND STARTTIME > 0 AND REMAININGTIME > 0
                  AND STARTTIME + REMAININGTIME >= ? AND STARTTIME + REMAININGTIME < ?
                GROUP BY RENTOBJECT_ID
            ) events
            LEFT JOIN ABSTRACTENTITYCM eq ON eq.ID = events.RENTOBJECT_ID
            LEFT JOIN RENTOBJECTS ro ON ro.ID = events.RENTOBJECT_ID
            LEFT JOIN RENT_GROUPS rg ON rg.ID = ro.RENTGROUP_ID
            ORDER BY events.RENTOBJECT_ID, events.is_due
            """;

        long dayStart = day.atStartOfDay(RENTAL_ZONE).toInstant().toEpochMilli();
        long nextDayStart = day.plusDays(1).atStartOfDay(RENTAL_ZONE).toInstant().toEpochMilli();
        Map<Long, EquipmentReturn> unmatched = new LinkedHashMap<>();
        try (PreparedStatement stmt = conn.prepareStatement(returnsSql)) {
            stmt.setLong(1, dayStart);
            stmt.setLong(2, nextDayStart);
            stmt.setLong(3, dayStart);
            stmt.setLong(4, nextDayStart);
            try (ResultSet rs = stmt.executeQuery()) {
                while (rs.next()) {
                    long id = rs.getLong("RENTOBJECT_ID");
                    // If the item was returned and rented out again, its outstanding return takes precedence.
                    unmatched.put(id, new EquipmentReturn(id, rs.getLong("return_time"), rs.getBoolean("is_due"),
                        rs.getString("NAME"), rs.getString("CODE"), rs.getObject("group_id", Long.class),
                        rs.getObject("parent_group_id", Long.class)));
                }
            }
        }
        if (unmatched.isEmpty()) return "[]";

        // Fetch matches for the whole set; a correlated top-1 query sorts reservations again for each item.
        Long[] ids = unmatched.keySet().toArray(Long[]::new);
        String reservationSql = """
            SELECT RENTOBJECT_ID, BEGINDATE, ENDDATE
            FROM RESERVATIONPOSITION
            WHERE (STATUS = 0 OR STATUS IS NULL) AND BEGINDATE >= ?
              AND RENTOBJECT_ID IN (SELECT * FROM UNNEST(CAST(? AS BIGINT ARRAY[%d])))
            ORDER BY BEGINDATE, RENTOBJECT_ID, ID
            """.formatted(ids.length);

        StringBuilder json = new StringBuilder("[");
        Array equipmentIds = conn.createArrayOf("BIGINT", ids);
        try (PreparedStatement stmt = conn.prepareStatement(reservationSql)) {
            stmt.setObject(1, LocalDateTime.ofInstant(now, RENTAL_ZONE));
            stmt.setArray(2, equipmentIds);
            try (ResultSet rs = stmt.executeQuery()) {
                while (!unmatched.isEmpty() && rs.next()) {
                    EquipmentReturn item = unmatched.remove(rs.getLong("RENTOBJECT_ID"));
                    if (item != null) {
                        appendEquipmentReturn(json, item,
                            rs.getObject("BEGINDATE", LocalDateTime.class),
                            rs.getObject("ENDDATE", LocalDateTime.class));
                    }
                }
            }
        } finally {
            equipmentIds.free();
        }

        for (EquipmentReturn item : unmatched.values()) {
            appendEquipmentReturn(json, item, null, null);
        }
        return json.append(']').toString();
    }

    private static void appendEquipmentReturn(StringBuilder json, EquipmentReturn item, LocalDateTime start, LocalDateTime end) {
        if (json.length() > 1) json.append(',');
        json.append("{\"obiekt_id\":").append(item.id())
            .append(",\"sprzet\":\"").append(escapeJson(item.name()))
            .append("\",\"kod\":\"").append(escapeJson(item.code()))
            .append("\",\"zwrot\":\"")
            .append(LocalDateTime.ofInstant(Instant.ofEpochMilli(item.returnTime()), RENTAL_ZONE))
            .append("\",\"oczekuje_na_zwrot\":").append(item.due())
            .append(",\"group_id\":").append(item.groupId())
            .append(",\"parent_group_id\":").append(item.parentGroupId())
            .append(",\"nastepna_rezerwacja\":");

        if (start == null) {
            json.append("null");
        } else {
            json.append("{\"od\":\"").append(start).append("\",\"do\":");
            if (end == null) json.append("null");
            else json.append('"').append(end).append('"');
            json.append('}');
        }
        json.append('}');
    }

    static class ZwrotyDlaDatyHandler implements HttpHandler {
        @Override
        public void handle(HttpExchange exchange) throws IOException {
            String date = parseQuery(exchange.getRequestURI().getRawQuery()).get("date");
            if (date == null || !date.matches("[0-9]{4}-[0-9]{2}-[0-9]{2}") || date.startsWith("0000")) {
                sendJson(exchange, 400, "{\"error\":\"Podaj prawidłową datę w formacie YYYY-MM-DD\"}");
                return;
            }

            LocalDate day;
            try {
                day = LocalDate.parse(date);
            } catch (DateTimeParseException e) {
                sendJson(exchange, 400, "{\"error\":\"Podaj prawidłową datę w formacie YYYY-MM-DD\"}");
                return;
            }

            String result;
            long started = System.nanoTime();
            long connected;
            try (DbSession session = openSession()) {
                connected = System.nanoTime();
                result = equipmentReturnsForDate(session.connection, day, Instant.now());
            } catch (SQLException e) {
                System.err.println("FireSnowBridge: Could not load returned equipment: " + e.getMessage());
                sendJson(exchange, 500, "{\"error\":\"Błąd pobierania zwróconego sprzętu\"}");
                return;
            }

            long finished = System.nanoTime();
            if (finished - started >= TimeUnit.SECONDS.toNanos(1)) {
                System.out.printf("FireSnowBridge: Returned equipment %s: openSession=%d ms, query=%d ms%n",
                    day, TimeUnit.NANOSECONDS.toMillis(connected - started), TimeUnit.NANOSECONDS.toMillis(finished - connected));
            }
            sendJson(exchange, 200, result);
        }
    }

    /**
     * Handler for endpoint /api/narty/zarezerwowane
     * Returns list of reserved skis (grouped, which are occupied)
     */
    static class ZarezerwowaneNartyHandler implements HttpHandler {
        @Override
        public void handle(HttpExchange exchange) throws IOException {
            System.out.println("FireSnowBridge: Reserved skis requested");
            
            try (DbSession session = openSession()) {
                Connection conn = session.connection;
                
                // Fixed SQL - use ABSTRACTPOSITION not ABSTRACTPRODUCT (NAME column is there)
                String sql = 
                    "SELECT DISTINCT " +
                    "  ro.ID as obiekt_id, " +
                    "  p.NAME as nazwa, " +
                    "  p.CODE as kod " +
                    "FROM RENTOBJECTS ro " +
                    "JOIN ABSTRACTPOSITION p ON p.ID = ro.ID " +
                    "WHERE ro.ID IN ( " +
                    "  SELECT RENTOBJECT_ID " +
                    "  FROM RESERVATIONPOSITION " +
                    "  WHERE ENDDATE > CURRENT_TIMESTAMP " +
                    ") " +
                    "ORDER BY p.NAME";
                
                Statement stmt = conn.createStatement();
                ResultSet rs = stmt.executeQuery(sql);
                
                StringBuilder json = new StringBuilder("[");
                boolean first = true;
                
                while (rs.next()) {
                    if (!first) json.append(",");
                    first = false;
                    
                    json.append("{");
                    json.append("\"obiekt_id\":").append(rs.getLong("obiekt_id")).append(",");
                    json.append("\"nazwa\":\"").append(escapeJson(rs.getString("nazwa"))).append("\",");
                    json.append("\"kod\":\"").append(escapeJson(rs.getString("kod"))).append("\"");
                    json.append("}");
                }
                
                json.append("]");
                
                rs.close();
                stmt.close();
                
                String response = json.toString();
                
                sendJson(exchange, 200, response);
                
                System.out.println("FireSnowBridge: Returned reserved skis");
                
            } catch (Exception e) {
                System.err.println("FireSnowBridge: Database error: " + e.getMessage());
                e.printStackTrace();
                
                sendJson(exchange, 500, "{\"error\":\"Błąd wewnętrzny\"}");
            }
        }
    }
    
    /**
     * Handler for endpoint /api/wypozyczenia/aktualne
     * Returns list of active rentals (currently with customer)
     */
    static class AktywneWypozyczeniaHandler implements HttpHandler {
        @Override
        public void handle(HttpExchange exchange) throws IOException {
            System.out.println("FireSnowBridge: Active rentals requested");
            
            try (DbSession session = openSession()) {
                Connection conn = session.connection;
                
                // SQL query for active rentals from SESSIONINFOFGHJ table
                String sql = 
                    "SELECT " +
                    "  si.ID as session_id, " +
                    "  si.STARTTIME as data_od, " +
                    "  si.STOPTIME as data_do, " +
                    "  si.REMAININGTIME as pozostaly_czas, " +
                    "  si.PRICE as cena, " +
                    "  si.PAYMENT as zaplacono, " +
                    "  si.RENTOBJECT_ID as obiekt_id, " +
                    "  si.CUSTOMER_ID as klient_id, " +
                    "  si.RENTDOCUMENT_ID as dokument_id, " +
                    "  ae_customer.NAME as klient_nazwa, " +
                    "  ae_equipment.NAME as nazwa_sprzetu, " +
                    "  ae_equipment.CODE as kod_sprzetu, " +
                    "  doc.NUMBER as numer_dokumentu, " +
                    "  doc.DESCRIPTION as uwagi_umowy, " +
                    "  rg_parent.ID as parent_group_id " +
                    "FROM SESSIONINFOFGHJ si " +
                    "LEFT JOIN ABSTRACTENTITYCM ae_customer ON ae_customer.ID = si.CUSTOMER_ID " +
                    "LEFT JOIN ABSTRACTENTITYCM ae_equipment ON ae_equipment.ID = si.RENTOBJECT_ID " +
                    "LEFT JOIN ABSTRACTDOCUMENT doc ON doc.ID = si.RENTDOCUMENT_ID " +
                    "LEFT JOIN RENTOBJECTS ro ON ro.ID = si.RENTOBJECT_ID " +
                    "LEFT JOIN RENT_GROUPS rg_sub ON rg_sub.ID = ro.RENTGROUP_ID " +
                    "LEFT JOIN RENT_GROUPS rg_parent ON rg_parent.ID = rg_sub.RENTGROUP_ID " +
                    "WHERE si.STOPTIME = 0 " +  // 0 = active rental
                    "ORDER BY si.STARTTIME DESC";
                
                Statement stmt = conn.createStatement();
                ResultSet rs = stmt.executeQuery(sql);
                
                StringBuilder json = new StringBuilder("[");
                boolean first = true;
                
                while (rs.next()) {
                    if (!first) json.append(",");
                    first = false;

                    json.append("{");
                    json.append("\"session_id\":").append(rs.getLong("session_id")).append(",");
                    json.append("\"nazwa_sprzetu\":\"").append(escapeJson(rs.getString("nazwa_sprzetu"))).append("\",");
                    json.append("\"kod_sprzetu\":\"").append(escapeJson(rs.getString("kod_sprzetu"))).append("\",");
                    json.append("\"data_od\":").append(rs.getLong("data_od")).append(",");
                    json.append("\"data_do\":").append(rs.getLong("data_do")).append(",");
                    json.append("\"pozostaly_czas\":").append(rs.getLong("pozostaly_czas")).append(",");
                    json.append("\"cena\":").append(rs.getDouble("cena")).append(",");
                    json.append("\"zaplacono\":").append(rs.getDouble("zaplacono")).append(",");
                    json.append("\"obiekt_id\":").append(rs.getLong("obiekt_id")).append(",");
                    json.append("\"klient_id\":").append(rs.getLong("klient_id")).append(",");
                    json.append("\"dokument_id\":").append(rs.getLong("dokument_id")).append(",");
                    json.append("\"klient_nazwa\":\"").append(escapeJson(rs.getString("klient_nazwa"))).append("\",");
                    json.append("\"numer_dokumentu\":\"").append(escapeJson(rs.getString("numer_dokumentu"))).append("\",");
                    json.append("\"uwagi_umowy\":\"").append(escapeJson(rs.getString("uwagi_umowy"))).append("\",");
                    Long parentGroupId = rs.getLong("parent_group_id");
                    if (rs.wasNull()) {
                        json.append("\"parent_group_id\":null");
                    } else {
                        json.append("\"parent_group_id\":").append(parentGroupId);
                    }
                    json.append("}");
                }
                
                json.append("]");
                
                rs.close();
                stmt.close();
                
                String response = json.toString();
                
                sendJson(exchange, 200, response);
                
                System.out.println("FireSnowBridge: Returned active rentals");
                
            } catch (Exception e) {
                System.err.println("FireSnowBridge: Database error: " + e.getMessage());
                e.printStackTrace();
                
                sendJson(exchange, 500, "{\"error\":\"Błąd wewnętrzny\"}");
            }
        }
    }
    /**
 * Handler for endpoint /api/dostepnosc/okres
 * Returns reservations and rentals that conflict or are close to the given date range
 * Used for "Przeglądaj" - optimized for performance
 */
static class DostepnoscOkresHandler implements HttpHandler {
    @Override
    public void handle(HttpExchange exchange) throws IOException {
        System.out.println("FireSnowBridge: Availability check for date range requested");
        
        // Parametry from/to parsowane PRZED otwarciem sesji (błędny parametr = 400, bez zajmowania połączenia)
        long dateFrom;
        long dateTo;
        try {
            Map<String, String> params = parseQuery(exchange.getRequestURI().getQuery());
            // Default: current year if no dates provided
            dateFrom = params.containsKey("from") ?
                Long.parseLong(params.get("from")) : 1735689600000L; // 2025-01-01
            dateTo = params.containsKey("to") ?
                Long.parseLong(params.get("to")) : Long.MAX_VALUE;
        } catch (NumberFormatException e) {
            sendJson(exchange, 400, "{\"error\":\"Nieprawidłowy parametr from/to\"}");
            return;
        }

        try (DbSession session = openSession()) {
            Connection conn = session.connection;

// Calculate buffer dates (±2 days for yellow warnings)
// Znaczniki ograniczone do zakresu bezpiecznie akceptowanego przez HSQLDB (z zapasem na strefę czasową):
// Timestamp(Long.MAX_VALUE) i 9999-12-31 kończą się "datetime field overflow", a samo dateTo + 2 dni
// przepełniłoby long (brak parametru "to").
final long MIN_TS = -62135596800000L + 86400000L;  // 0001-01-02
final long MAX_TS = 253402214400000L;              // 9999-12-30
final long TWO_DAYS_MS = 172800000L;
// Bufor "po" liczony od północy dnia końca okresu: +2 dni + cały dzień, żeby rezerwacja zaczynająca się
// w dniu (koniec + 2) o dowolnej godzinie (np. 11:00) też trafiła do wyniku (żółte ostrzeżenie, przerwa 1 dzień)
final long AFTER_BUFFER_MS = TWO_DAYS_MS + 86400000L;
long bufferBefore = (dateFrom < MIN_TS + TWO_DAYS_MS) ? MIN_TS : dateFrom - TWO_DAYS_MS; // -2 days
long bufferAfter = (dateTo > MAX_TS - AFTER_BUFFER_MS) ? MAX_TS : dateTo + AFTER_BUFFER_MS; // +2 days + dzień

// Convert timestamps directly to SQL Timestamp (NOT through Date!)
java.sql.Timestamp bufferBeforeTs = new java.sql.Timestamp(bufferBefore);
java.sql.Timestamp bufferAfterTs = new java.sql.Timestamp(bufferAfter);

// SQL dla rezerwacji - tylko te które mogą kolidować
String sqlReservations = 
    "SELECT " +
    "  rp.ID as rezerwacja_id, " +
    "  p.NAME as nazwa_sprzetu, " +
    "  ae.CODE as kod_sprzetu, " +
    "  rp.BEGINDATE as data_od, " +
    "  rp.ENDDATE as data_do, " +
    "  rp.CUSTOMER_ID as klient_id, " +
    "  ae_customer.NAME as klient_nazwa, " +
    "  rc.FORENAME as imie, " +
    "  rc.SURNAME as nazwisko, " +
    "  rg_parent.ID as parent_group_id " +
    "FROM RESERVATIONPOSITION rp " +
    "JOIN ABSTRACTPOSITION p ON p.ID = rp.ID " +
    "LEFT JOIN ABSTRACTENTITYCM ae ON ae.ID = rp.RENTOBJECT_ID " +
    "LEFT JOIN ABSTRACTENTITYCM ae_customer ON ae_customer.ID = rp.CUSTOMER_ID " +
    "LEFT JOIN RENT_CUSTOMERS rc ON rc.ID = rp.CUSTOMER_ID " +
    "LEFT JOIN RENTOBJECTS ro ON ro.ID = rp.RENTOBJECT_ID " +
    "LEFT JOIN RENT_GROUPS rg_sub ON rg_sub.ID = ro.RENTGROUP_ID " +
    "LEFT JOIN RENT_GROUPS rg_parent ON rg_parent.ID = rg_sub.RENTGROUP_ID " +
    "WHERE rp.ENDDATE >= ? " +  // Koniec rezerwacji >= początek bufora
    "  AND rp.BEGINDATE <= ? " +  // Początek rezerwacji <= koniec bufora
    "  AND (rp.STATUS = 0 OR rp.STATUS IS NULL) " +  // Tylko aktywne rezerwacje (0 = aktywna, 1+ = anulowana)
    "ORDER BY rp.BEGINDATE";

// SQL dla wypożyczeń aktywnych
String sqlRentals = 
    "SELECT " +
    "  si.ID as session_id, " +
    "  si.STARTTIME as data_od, " +
    "  si.STOPTIME as data_do, " +
    "  si.REMAININGTIME as pozostaly_czas, " +
    "  si.RENTOBJECT_ID as obiekt_id, " +
    "  si.CUSTOMER_ID as klient_id, " +
    "  ae_customer.NAME as klient_nazwa, " +
    "  ae_equipment.NAME as nazwa_sprzetu, " +
    "  ae_equipment.CODE as kod_sprzetu, " +
    "  rg_parent.ID as parent_group_id " +
    "FROM SESSIONINFOFGHJ si " +
    "LEFT JOIN ABSTRACTENTITYCM ae_customer ON ae_customer.ID = si.CUSTOMER_ID " +
    "LEFT JOIN ABSTRACTENTITYCM ae_equipment ON ae_equipment.ID = si.RENTOBJECT_ID " +
    "LEFT JOIN RENTOBJECTS ro ON ro.ID = si.RENTOBJECT_ID " +
    "LEFT JOIN RENT_GROUPS rg_sub ON rg_sub.ID = ro.RENTGROUP_ID " +
    "LEFT JOIN RENT_GROUPS rg_parent ON rg_parent.ID = rg_sub.RENTGROUP_ID " +
    "WHERE si.STOPTIME = 0 " +
    "  AND (si.STARTTIME + COALESCE(si.REMAININGTIME, 0)) >= ? " +  // Koniec wypożyczenia >= początek bufora
    "  AND si.STARTTIME <= ? " +  // Początek wypożyczenia <= koniec bufora
    "ORDER BY si.STARTTIME DESC";

// Execute queries

// Execute queries
PreparedStatement stmtRes = conn.prepareStatement(sqlReservations);
stmtRes.setTimestamp(1, bufferBeforeTs);
stmtRes.setTimestamp(2, bufferAfterTs);            
            PreparedStatement stmtRent = conn.prepareStatement(sqlRentals);
            stmtRent.setLong(1, bufferBefore);
            stmtRent.setLong(2, bufferAfter);
            

ResultSet rsRes = stmtRes.executeQuery();
ResultSet rsRent = stmtRent.executeQuery();
            
            // Build JSON response
            StringBuilder json = new StringBuilder("{\"reservations\":[");
            boolean firstRes = true;
            
            System.out.println("FireSnowBridge: Starting to map reservations...");
            
            int mappedCount = 0;
            while (rsRes.next()) {
                try {
                    mappedCount++;
                    
                    // Dodaj przecinek PRZED obiektem (nie na początku, żeby uniknąć problemów z wyjątkami)
                    if (!firstRes) json.append(",");
                    firstRes = false;
                    
                    String klientNazwa = rsRes.getString("klient_nazwa");
                    if (klientNazwa == null || klientNazwa.trim().isEmpty()) {
                        String imie = rsRes.getString("imie");
                        String nazwisko = rsRes.getString("nazwisko");
                        if (imie != null || nazwisko != null) {
                            klientNazwa = ((imie != null ? imie : "") + " " + (nazwisko != null ? nazwisko : "")).trim();
                        }
                    }
                    if (klientNazwa == null || klientNazwa.trim().isEmpty()) {
                        klientNazwa = "Klient #" + rsRes.getLong("klient_id");
                    }
                    
                    json.append("{");
                    String kod = rsRes.getString("kod_sprzetu");
                    json.append("\"kod\":\"").append(escapeJson(kod != null ? kod : "")).append("\",");
                    json.append("\"od\":\"").append(rsRes.getTimestamp("data_od")).append("\",");
                    json.append("\"do\":\"").append(rsRes.getTimestamp("data_do")).append("\",");
                    json.append("\"klient\":\"").append(escapeJson(klientNazwa)).append("\",");
                    String nazwaSprzetu = rsRes.getString("nazwa_sprzetu");
                    json.append("\"sprzet\":\"").append(escapeJson(nazwaSprzetu != null ? nazwaSprzetu : "")).append("\",");
                    Long parentGroupIdRes = rsRes.getLong("parent_group_id");
                    if (rsRes.wasNull()) {
                        json.append("\"parent_group_id\":null");
                    } else {
                        json.append("\"parent_group_id\":").append(parentGroupIdRes);
                    }
                    json.append("}");
                } catch (Exception e) {
                    System.err.println("FireSnowBridge: Error mapping reservation #" + mappedCount + ": " + e.getMessage());
                    e.printStackTrace();
                    // Pomijamy ten rekord i kontynuujemy
                }
            }
            
            System.out.println("FireSnowBridge: Mapped " + mappedCount + " reservations to JSON");
            
            json.append("],\"rentals\":[");
            boolean firstRent = true;
            
            System.out.println("FireSnowBridge: Starting to map rentals...");
            
            int mappedRentalsCount = 0;
            while (rsRent.next()) {
                mappedRentalsCount++;
                
                if (!firstRent) json.append(",");
                firstRent = false;
                
                long dataOd = rsRent.getLong("data_od");
                long dataDo = rsRent.getLong("data_do");
                long pozostalyCzas = rsRent.getLong("pozostaly_czas");

                if (dataDo == 0 && pozostalyCzas > 0) {
                    dataDo = dataOd + pozostalyCzas;
                } else if (dataDo == 0) {
                    // Aktywne wypożyczenie bez określonego czasu - ustaw domyślną datę końcową na 30 dni od teraz
                    dataDo = System.currentTimeMillis() + (30L * 24 * 60 * 60 * 1000);
                }
                
                String klientNazwa = rsRent.getString("klient_nazwa");
                if (klientNazwa == null || klientNazwa.trim().isEmpty()) {
                    klientNazwa = "Klient #" + rsRent.getLong("klient_id");
                }
                
                json.append("{");
                json.append("\"kod\":\"").append(escapeJson(rsRent.getString("kod_sprzetu"))).append("\",");
                json.append("\"od\":").append(dataOd).append(",");
                json.append("\"do\":").append(dataDo).append(",");
                json.append("\"klient\":\"").append(escapeJson(klientNazwa)).append("\",");
                json.append("\"sprzet\":\"").append(escapeJson(rsRent.getString("nazwa_sprzetu"))).append("\",");
                Long parentGroupIdRent = rsRent.getLong("parent_group_id");
                if (rsRent.wasNull()) {
                    json.append("\"parent_group_id\":null");
                } else {
                    json.append("\"parent_group_id\":").append(parentGroupIdRent);
                }
                json.append("}");
            }
            
            System.out.println("FireSnowBridge: Mapped " + mappedRentalsCount + " rentals to JSON");
            
            json.append("]}");
            
            rsRes.close();
            rsRent.close();
            stmtRes.close();
            stmtRent.close();
            
            String response = json.toString();
            sendJson(exchange, 200, response);
            
            System.out.println("FireSnowBridge: Returned availability data for date range");
            
        } catch (Exception e) {
            System.err.println("FireSnowBridge: Database error: " + e.getMessage());
            e.printStackTrace();
            
            sendJson(exchange, 500, "{\"error\":\"Błąd wewnętrzny\"}");
        }
    }
}
    
    /**
     * Parsuje query string: dekoduje URL (UTF-8), dzieli po pierwszym '=' (wartość może zawierać '=')
     */
    private static Map<String, String> parseQuery(String query) {
        Map<String, String> params = new HashMap<>();
        if (query == null) return params;
        for (String param : query.split("&")) {
            String[] pair = param.split("=", 2);
            if (pair.length == 2) {
                params.put(
                    java.net.URLDecoder.decode(pair[0], StandardCharsets.UTF_8),
                    java.net.URLDecoder.decode(pair[1], StandardCharsets.UTF_8));
            }
        }
        return params;
    }

    /**
     * Wysyła odpowiedź JSON (UTF-8) i zamyka strumień
     */
    private static void sendJson(HttpExchange exchange, int status, String body) throws IOException {
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        exchange.getResponseHeaders().set("Content-Type", "application/json; charset=UTF-8");
        exchange.sendResponseHeaders(status, bytes.length);
        try (OutputStream os = exchange.getResponseBody()) {
            os.write(bytes);
        }
    }

    /**
     * Escapes special characters in JSON (w tym wszystkie znaki sterowania < 0x20 jako \\u00XX)
     */
    private static String escapeJson(String str) {
        if (str == null) return "";
        StringBuilder sb = new StringBuilder(str.length() + 16);
        for (int i = 0; i < str.length(); i++) {
            char c = str.charAt(i);
            switch (c) {
                case '\\': sb.append("\\\\"); break;
                case '"': sb.append("\\\""); break;
                case '\n': sb.append("\\n"); break;
                case '\r': sb.append("\\r"); break;
                case '\t': sb.append("\\t"); break;
                default:
                    if (c < 0x20) {
                        sb.append(String.format("\\u%04x", (int) c));
                    } else {
                        sb.append(c);
                    }
            }
        }
        return sb.toString();
    }
    
    /**
     * Safely parse String to Long, returns null if not a valid number
     */
    private static Long parseLongSafe(String str) {
        if (str == null || str.trim().isEmpty()) {
            return null;
        }
        try {
            return Long.parseLong(str.trim());
        } catch (NumberFormatException e) {
            return null;
        }
    }
    
    /**
     * Handler for endpoint /api/refresh
     * Forces manual refresh by closing all connections
     * Next request will read fresh data from disk
     */
    static class RefreshHandler implements HttpHandler {
        @Override
        public void handle(HttpExchange exchange) throws IOException {
            System.out.println("FireSnowBridge: /api/refresh endpoint called");

            if (!"POST".equals(exchange.getRequestMethod())) {
                exchange.getResponseHeaders().set("Allow", "POST");
                sendJson(exchange, 405, "{\"error\":\"Metoda niedozwolona\"}");
                return;
            }

            try {
                // Close all connections to force fresh read on next request
                reloadNow();
                
                String response = "{\"status\":\"ok\",\"message\":\"Database connections refreshed. Next request will read fresh data from disk.\"}";
                
                sendJson(exchange, 200, response);
                
                System.out.println("FireSnowBridge: Manual refresh completed successfully");
                
            } catch (Exception e) {
                System.err.println("FireSnowBridge: Refresh failed: " + e.getMessage());
                e.printStackTrace();
                
                sendJson(exchange, 500, "{\"error\":\"Błąd wewnętrzny\"}");
            }
        }
    }
    
    /**
     * Handler for endpoint /api/rezerwacje/dla-daty
     * Returns all reservations for a specific date (both active and issued)
     * Parameter: date (format: YYYY-MM-DD)
     * Includes status field to distinguish active (0) from issued (!=0) reservations
     */
    static class RezerwacjeDlaDatyHandler implements HttpHandler {
        @Override
        public void handle(HttpExchange exchange) throws IOException {
            System.out.println("FireSnowBridge: Reservations for date requested");

            try (DbSession session = openSession()) {
                Connection conn = session.connection;
                // Get query parameters
                String query = exchange.getRequestURI().getQuery();
                Map<String, String> params = parseQuery(query);

                String dateParam = params.get("date");
                if (dateParam == null || dateParam.isEmpty()) {
                    String response = "{\"error\":\"Missing required parameter: date (format: YYYY-MM-DD)\"}";
                    sendJson(exchange, 400, response);
                    return;
                }

                System.out.println("FireSnowBridge: Fetching reservations for date: " + dateParam);

                // SQL query - similar to AktywnRezerwacjeHandler but:
                // - Filters by BEGINDATE matching the requested date
                // - Returns ALL reservations (active and issued) - no STATUS filter
                // - Includes status field in response
                // - Orders by status (active first) then by ID
                String sql =
                    "SELECT " +
                    "  rp.ID as rezerwacja_id, " +
                    "  p.NAME as nazwa_sprzetu, " +
                    "  p.DESCRIPTION as uwagi, " +
                    "  ae.CODE as kod_sprzetu, " +
                    "  rp.BEGINDATE as data_od, " +
                    "  rp.ENDDATE as data_do, " +
                    "  rp.PRICE as cena, " +
                    "  rp.PERCENTDISCOUNTHIB as rabat_procent, " +
                    "  rp.VALUEDISCOUNTHIB as rabat_kwota, " +
                    "  rp.PAYMENT as zaplacono, " +
                    "  doc.NUMBER as numer_dokumentu, " +
                    "  doc.DESCRIPTION as uwagi_umowy, " +
                    "  rp.RENTOBJECT_ID as obiekt_id, " +
                    "  rp.CUSTOMER_ID as klient_id, " +
                    "  CASE WHEN EXISTS (SELECT 1 FROM SESSIONINFOFGHJ si WHERE si.RENTOBJECT_ID = rp.RENTOBJECT_ID AND si.CUSTOMER_ID = rp.CUSTOMER_ID AND si.STARTTIME >= ? AND si.STARTTIME < ?) THEN 1 ELSE COALESCE(rp.STATUS, 0) END as status, " +
                    "  ae_customer.NAME as klient_nazwa, " +
                    "  rc.FORENAME as imie, " +
                    "  rc.SURNAME as nazwisko, " +
                    "  rc.PHONE1 as telefon, " +
                    "  rg_parent.ID as parent_group_id, " +
                    "  CASE " +
                    "    WHEN UPPER(TRIM(p.NAME)) = 'PROMOTOR' THEN 'PROMOTOR' " +
                    "    WHEN UPPER(TRIM(p.DESCRIPTION)) = 'P' THEN 'PROMOTOR' " +
                    "    WHEN UPPER(SUBSTRING(TRIM(doc.NUMBER), 1, 1)) = 'P' THEN 'PROMOTOR' " +
                    "    ELSE 'STANDARD' " +
                    "  END as typumowy " +
                    "FROM RESERVATIONPOSITION rp " +
                    "JOIN ABSTRACTPOSITION p ON p.ID = rp.ID " +
                    "LEFT JOIN ABSTRACTENTITYCM ae ON ae.ID = rp.RENTOBJECT_ID " +
                    "LEFT JOIN ABSTRACTENTITYCM ae_customer ON ae_customer.ID = rp.CUSTOMER_ID " +
                    "LEFT JOIN RENT_CUSTOMERS rc ON rc.ID = rp.CUSTOMER_ID " +
                    "LEFT JOIN RENTOBJECTS ro ON ro.ID = rp.RENTOBJECT_ID " +
                    "LEFT JOIN RENT_GROUPS rg_sub ON rg_sub.ID = ro.RENTGROUP_ID " +
                    "LEFT JOIN RENT_GROUPS rg_parent ON rg_parent.ID = rg_sub.RENTGROUP_ID " +
                    "JOIN RESERVATION_DOCUMENTS rd ON rd.ID = rp.RESERVATIONDOCUMENT_ID " +
                    "JOIN ABSTRACTFACTURABLEDOCUMENT afd ON afd.ID = rd.ID " +
                    "JOIN ABSTRACTCASHABLEDOCUMENT acd ON acd.ID = afd.ID " +
                    "JOIN ABSTRACTDOCUMENT doc ON doc.ID = acd.ID " +
                    "WHERE CAST(rp.BEGINDATE AS DATE) = ? " +
                    "ORDER BY COALESCE(rp.STATUS, 0), rp.ID";

                PreparedStatement stmt = conn.prepareStatement(sql);
                // Wydanie = sesja wypożyczenia (SESSIONINFOFGHJ, STARTTIME w ms) tego klienta na ten sprzęt w wybranym dniu
                java.time.LocalDate day = java.sql.Date.valueOf(dateParam).toLocalDate();
                java.time.ZoneId zone = java.time.ZoneId.systemDefault();
                stmt.setLong(1, day.atStartOfDay(zone).toInstant().toEpochMilli());
                stmt.setLong(2, day.plusDays(1).atStartOfDay(zone).toInstant().toEpochMilli());
                stmt.setDate(3, java.sql.Date.valueOf(dateParam));
                ResultSet rs = stmt.executeQuery();

                StringBuilder json = new StringBuilder("[");
                boolean first = true;
                int count = 0;

                while (rs.next()) {
                    if (!first) json.append(",");
                    first = false;
                    count++;

                    json.append("{");
                    json.append("\"rezerwacja_id\":").append(rs.getLong("rezerwacja_id")).append(",");
                    json.append("\"nazwa_sprzetu\":\"").append(escapeJson(rs.getString("nazwa_sprzetu"))).append("\",");
                    String uwagi = rs.getString("uwagi");
                    if (uwagi != null) {
                        json.append("\"uwagi\":\"").append(escapeJson(uwagi)).append("\",");
                    } else {
                        json.append("\"uwagi\":\"\",");
                    }
                    json.append("\"kod_sprzetu\":\"").append(escapeJson(rs.getString("kod_sprzetu"))).append("\",");
                    json.append("\"data_od\":\"").append(rs.getTimestamp("data_od")).append("\",");
                    json.append("\"data_do\":\"").append(rs.getTimestamp("data_do")).append("\",");
                    json.append("\"cena\":").append(rs.getDouble("cena")).append(",");
                    // Płatność i rabat pozycji (NULL w bazie = 0); cena po rabacie = PRICE * (1 - procent) - rabat kwotowy
                    double cenaBrutto = rs.getDouble("cena");
                    double rabatProcent = rs.getDouble("rabat_procent");
                    double rabatKwota = rs.getDouble("rabat_kwota");
                    double cenaPoRabacie = Math.max(0, cenaBrutto * (1 - rabatProcent) - rabatKwota);
                    json.append("\"cena_po_rabacie\":").append(Math.round(cenaPoRabacie * 100) / 100.0).append(",");
                    json.append("\"zaplacono\":").append(rs.getDouble("zaplacono")).append(",");
                    json.append("\"numer_dokumentu\":\"").append(escapeJson(rs.getString("numer_dokumentu"))).append("\",");
                    json.append("\"uwagi_umowy\":\"").append(escapeJson(rs.getString("uwagi_umowy"))).append("\",");
                    json.append("\"obiekt_id\":").append(rs.getLong("obiekt_id")).append(",");
                    json.append("\"klient_id\":").append(rs.getLong("klient_id")).append(",");

                    // Status field - NULL or 0 = active, other = issued
                    int status = rs.getInt("status");
                    if (rs.wasNull()) {
                        json.append("\"status\":0,");
                    } else {
                        json.append("\"status\":").append(status).append(",");
                    }

                    json.append("\"klient_nazwa\":\"").append(escapeJson(rs.getString("klient_nazwa"))).append("\",");
                    json.append("\"imie\":\"").append(escapeJson(rs.getString("imie"))).append("\",");
                    json.append("\"nazwisko\":\"").append(escapeJson(rs.getString("nazwisko"))).append("\",");
                    json.append("\"telefon\":\"").append(escapeJson(rs.getString("telefon"))).append("\",");
                    json.append("\"typumowy\":\"").append(escapeJson(rs.getString("typumowy"))).append("\",");
                    Long parentGroupId = rs.getLong("parent_group_id");
                    if (rs.wasNull()) {
                        json.append("\"parent_group_id\":null");
                    } else {
                        json.append("\"parent_group_id\":").append(parentGroupId);
                    }
                    json.append("}");
                }

                json.append("]");

                rs.close();
                stmt.close();

                String response = json.toString();

                sendJson(exchange, 200, response);

                System.out.println("FireSnowBridge: Returned " + count + " reservations for date " + dateParam);

            } catch (IllegalArgumentException e) {
                System.err.println("FireSnowBridge: Invalid date format: " + e.getMessage());

                String response = "{\"error\":\"Invalid date format. Use YYYY-MM-DD\"}";

                sendJson(exchange, 400, response);

            } catch (Exception e) {
                System.err.println("FireSnowBridge: Database error: " + e.getMessage());
                e.printStackTrace();

                sendJson(exchange, 500, "{\"error\":\"Błąd wewnętrzny\"}");
            }
        }
    }

    /**
     * Handler for endpoint /api/sprzet/wszystkie
     * Returns all equipment from FireSnow database with full parameters
     * Uses all sub-groups instead of main groups (equipment is in sub-groups)
     */
    static class WszystkieSprzetHandler implements HttpHandler {
        @Override
        public void handle(HttpExchange exchange) throws IOException {
            System.out.println("FireSnowBridge: All equipment requested");
            
            try (DbSession session = openSession()) {
                Connection conn = session.connection;
                
                // SQL query for all equipment from all sub-groups
                // FireSnowBridge.java: Automatyczne pobieranie wszystkich podgrup dla głównych grup
                // NARTY: TOP (82293), VIP (82412), JUNIOR (82758)
                // BUTY: DOROSLE (82738), JUNIOR (82827)
                // SNOWBOARD: DESKI (83762), BUTY S (83760)
                // Zapytanie automatycznie pobiera wszystkie podgrupy dla każdej głównej grupy
                String sql = 
                    "SELECT " +
                    "  ro.ID as obiekt_id, " +
                    "  e.NAME as nazwa_sprzetu, " +
                    "  e.CODE as kod, " +
                    "  rg_sub.ID as sub_group_id, " +
                    "  rg_parent.ID as parent_group_id, " +
                    "  ae_parent.NAME as parent_group_name, " +
                    "  e.PARAM1 as wzrost_min, " +
                    "  e.PARAM2 as wzrost_max, " +
                    "  e.PARAM3 as waga_min, " +
                    "  e.PARAM4 as waga_max, " +
                    "  e.PARAM5 as poziom, " +
                    "  e.PARAM6 as przeznaczenie, " +
                    "  e.PARAM7 as typ " +
                    "FROM RENTOBJECTS ro " +
                    "INNER JOIN ABSTRACTENTITYCM e ON ro.ID = e.ID " +
                    "INNER JOIN RENT_GROUPS rg_sub ON ro.RENTGROUP_ID = rg_sub.ID " +
                    "INNER JOIN RENT_GROUPS rg_parent ON rg_sub.RENTGROUP_ID = rg_parent.ID " +
                    "LEFT JOIN ABSTRACTENTITYCM ae_parent ON rg_parent.ID = ae_parent.ID " +
                    "WHERE rg_parent.ID IN (" + EQUIPMENT_GROUPS + ") " +
                    "  AND (e.REMOVED = '0' OR e.REMOVED IS NULL) " +
                    "  AND e.ACTIVE = '1' " +  // Tylko sprzęt ze statusem "aktywny" w FireSnow
                    "ORDER BY rg_parent.ID, rg_sub.ID, e.NAME";
                
                Statement stmt = conn.createStatement();
                ResultSet rs = stmt.executeQuery(sql);
                
                StringBuilder json = new StringBuilder("[");
                boolean first = true;
                
                while (rs.next()) {
                    if (!first) json.append(",");
                    first = false;
                    
                    json.append("{");
                    json.append("\"obiekt_id\":").append(rs.getLong("obiekt_id")).append(",");
                    json.append("\"nazwa_sprzetu\":\"").append(escapeJson(rs.getString("nazwa_sprzetu"))).append("\",");
                    json.append("\"kod\":\"").append(escapeJson(rs.getString("kod"))).append("\",");
                    json.append("\"sub_group_id\":").append(rs.getLong("sub_group_id")).append(",");
                    json.append("\"parent_group_id\":").append(rs.getLong("parent_group_id")).append(",");
                    String parentGroupName = rs.getString("parent_group_name");
                    json.append("\"parent_group_name\":\"").append(escapeJson(parentGroupName != null ? parentGroupName : "")).append("\",");
                    
                    // PARAM1-4 (wzrost_min, wzrost_max, waga_min, waga_max) - mogą być tekstem lub liczbą
                    String wzrostMinStr = rs.getString("wzrost_min");
                    Long wzrostMin = parseLongSafe(wzrostMinStr);
                    if (wzrostMin == null) {
                        json.append("\"wzrost_min\":null,");
                    } else {
                        json.append("\"wzrost_min\":").append(wzrostMin).append(",");
                    }
                    
                    String wzrostMaxStr = rs.getString("wzrost_max");
                    Long wzrostMax = parseLongSafe(wzrostMaxStr);
                    if (wzrostMax == null) {
                        json.append("\"wzrost_max\":null,");
                    } else {
                        json.append("\"wzrost_max\":").append(wzrostMax).append(",");
                    }
                    
                    String wagaMinStr = rs.getString("waga_min");
                    Long wagaMin = parseLongSafe(wagaMinStr);
                    if (wagaMin == null) {
                        json.append("\"waga_min\":null,");
                    } else {
                        json.append("\"waga_min\":").append(wagaMin).append(",");
                    }
                    
                    String wagaMaxStr = rs.getString("waga_max");
                    Long wagaMax = parseLongSafe(wagaMaxStr);
                    if (wagaMax == null) {
                        json.append("\"waga_max\":null,");
                    } else {
                        json.append("\"waga_max\":").append(wagaMax).append(",");
                    }
                    
                    String poziom = rs.getString("poziom");
                    json.append("\"poziom\":\"").append(escapeJson(poziom != null ? poziom : "")).append("\",");
                    
                    String przeznaczenie = rs.getString("przeznaczenie");
                    json.append("\"przeznaczenie\":\"").append(escapeJson(przeznaczenie != null ? przeznaczenie : "")).append("\",");
                    
                    String typ = rs.getString("typ");
                    json.append("\"typ\":\"").append(escapeJson(typ != null ? typ : "")).append("\"");
                    
                    json.append("}");
                }
                
                json.append("]");
                
                rs.close();
                stmt.close();
                
                String response = json.toString();
                
                sendJson(exchange, 200, response);
                
                System.out.println("FireSnowBridge: Returned all equipment");
                
            } catch (Exception e) {
                System.err.println("FireSnowBridge: Database error: " + e.getMessage());
                e.printStackTrace();
                
                sendJson(exchange, 500, "{\"error\":\"Błąd wewnętrzny\"}");
            }
        }
    }
    
    /**
     * Handler for endpoint /api/historia/klienci
     * Searches customers by surname (min. 2 chars) who have at least one rental (SESSIONINFOFGHJ)
     * Parameter: nazwisko
     */
    static class HistoriaKlienciHandler implements HttpHandler {
        @Override
        public void handle(HttpExchange exchange) throws IOException {
            System.out.println("FireSnowBridge: History client search requested");

            try {
                Map<String, String> params = parseQuery(exchange.getRequestURI().getRawQuery());
                String nazwisko = params.get("nazwisko");
                if (nazwisko == null || nazwisko.trim().length() < 2) {
                    sendJson(exchange, 400, "{\"error\":\"Parametr nazwisko wymaga co najmniej 2 znaków\"}");
                    return;
                }

                try (DbSession session = openSession()) {
                    Connection conn = session.connection;

                    String sql =
                        "SELECT rc.ID as klient_id, rc.FORENAME as imie, rc.SURNAME as nazwisko, " +
                        "  rc.PHONE1 as telefon, ae.NAME as klient_nazwa " +
                        "FROM RENT_CUSTOMERS rc " +
                        "LEFT JOIN ABSTRACTENTITYCM ae ON ae.ID = rc.ID " +
                        // SURNAME/FORENAME in RENT_CUSTOMERS are usually NULL; the real name ("NAZWISKO IMIE") is ABSTRACTENTITYCM.NAME
                        "WHERE (UPPER(rc.SURNAME) LIKE UPPER(?) OR UPPER(ae.NAME) LIKE UPPER(?)) " +
                        "AND EXISTS (SELECT 1 FROM SESSIONINFOFGHJ si WHERE si.CUSTOMER_ID = rc.ID) " +
                        "ORDER BY ae.NAME " +
                        "LIMIT 50";

                    StringBuilder json = new StringBuilder("[");
                    int count = 0;

                    try (PreparedStatement stmt = conn.prepareStatement(sql)) {
                        String wzorzec = "%" + nazwisko.trim() + "%";
                        stmt.setString(1, wzorzec);
                        stmt.setString(2, wzorzec);
                        try (ResultSet rs = stmt.executeQuery()) {
                            while (rs.next()) {
                                if (count > 0) json.append(",");
                                count++;

                                json.append("{");
                                json.append("\"klient_id\":").append(rs.getLong("klient_id")).append(",");
                                json.append("\"imie\":\"").append(escapeJson(rs.getString("imie"))).append("\",");
                                json.append("\"nazwisko\":\"").append(escapeJson(rs.getString("nazwisko"))).append("\",");
                                json.append("\"telefon\":\"").append(escapeJson(rs.getString("telefon"))).append("\",");
                                json.append("\"klient_nazwa\":\"").append(escapeJson(rs.getString("klient_nazwa"))).append("\"");
                                json.append("}");
                            }
                        }
                    }

                    json.append("]");
                    sendJson(exchange, 200, json.toString());
                    System.out.println("FireSnowBridge: Returned " + count + " history clients");
                }

            } catch (IllegalArgumentException e) {
                System.err.println("FireSnowBridge: Invalid query encoding: " + e.getMessage());
                sendJson(exchange, 400, "{\"error\":\"Nieprawidłowe parametry zapytania\"}");

            } catch (Exception e) {
                System.err.println("FireSnowBridge: Database error: " + e.getMessage());
                e.printStackTrace();

                sendJson(exchange, 500, "{\"error\":\"Błąd wewnętrzny\"}");
            }
        }
    }

    /**
     * Handler for endpoint /api/historia/umowy
     * Returns rental contracts (grouped by RENTDOCUMENT_ID) of one customer
     * Parameter: klient (customer ID)
     * min_stop = 0 means that at least one position is still active
     */
    static class HistoriaUmowyHandler implements HttpHandler {
        @Override
        public void handle(HttpExchange exchange) throws IOException {
            System.out.println("FireSnowBridge: History contracts requested");

            try {
                Map<String, String> params = parseQuery(exchange.getRequestURI().getRawQuery());
                Long klientId = parseLongSafe(params.get("klient"));
                if (klientId == null) {
                    sendJson(exchange, 400, "{\"error\":\"Brak lub nieprawidłowy parametr klient\"}");
                    return;
                }

                try (DbSession session = openSession()) {
                    Connection conn = session.connection;

                    String sql =
                        "SELECT si.RENTDOCUMENT_ID as dokument_id, doc.NUMBER as numer_dokumentu, " +
                        "  MIN(si.STARTTIME) as data_od, MAX(si.STOPTIME) as data_do, MIN(si.STOPTIME) as min_stop, " +
                        "  COUNT(*) as liczba_pozycji, SUM(si.PRICE) as cena, SUM(si.PAYMENT) as zaplacono, " +
                        // MAX zamiast GROUP BY, żeby nie grupować po VARCHAR(4096); wartości dokumentu są takie same na każdej pozycji
                        "  MAX(doc.DESCRIPTION) as uwagi, " +
                        "  MAX(acd.PERCENTDISCOUNTHIB) as rabat_procent_umowy, MAX(acd.VALUEDISCOUNTHIB) as rabat_kwota_umowy, " +
                        "  MAX(si.PERCENTDISCOUNTHIB) as rabat_procent_pozycji_max, SUM(si.VALUEDISCOUNTHIB) as rabat_kwota_pozycji, " +
                        "  MAX(si.BONUSTIME) as bonus_ms " +
                        "FROM SESSIONINFOFGHJ si " +
                        "LEFT JOIN ABSTRACTDOCUMENT doc ON doc.ID = si.RENTDOCUMENT_ID " +
                        "LEFT JOIN ABSTRACTCASHABLEDOCUMENT acd ON acd.ID = si.RENTDOCUMENT_ID " +
                        "WHERE si.CUSTOMER_ID = ? " +
                        "GROUP BY si.RENTDOCUMENT_ID, doc.NUMBER " +
                        "ORDER BY data_od DESC";

                    StringBuilder json = new StringBuilder("[");
                    int count = 0;

                    try (PreparedStatement stmt = conn.prepareStatement(sql)) {
                        stmt.setLong(1, klientId);
                        try (ResultSet rs = stmt.executeQuery()) {
                            while (rs.next()) {
                                if (count > 0) json.append(",");
                                count++;

                                json.append("{");
                                // NULL RENTDOCUMENT_ID is reported as 0 (see HistoriaSprzetHandler)
                                json.append("\"dokument_id\":").append(rs.getLong("dokument_id")).append(",");
                                json.append("\"numer_dokumentu\":\"").append(escapeJson(rs.getString("numer_dokumentu"))).append("\",");
                                json.append("\"data_od\":").append(rs.getLong("data_od")).append(",");
                                json.append("\"data_do\":").append(rs.getLong("data_do")).append(",");
                                json.append("\"min_stop\":").append(rs.getLong("min_stop")).append(",");
                                json.append("\"liczba_pozycji\":").append(rs.getInt("liczba_pozycji")).append(",");
                                json.append("\"cena\":").append(rs.getDouble("cena")).append(",");
                                json.append("\"zaplacono\":").append(rs.getDouble("zaplacono")).append(",");
                                json.append("\"uwagi\":\"").append(escapeJson(rs.getString("uwagi"))).append("\",");
                                json.append("\"rabat_procent_umowy\":").append(rs.getDouble("rabat_procent_umowy")).append(",");
                                json.append("\"rabat_kwota_umowy\":").append(rs.getDouble("rabat_kwota_umowy")).append(",");
                                json.append("\"rabat_procent_pozycji_max\":").append(rs.getDouble("rabat_procent_pozycji_max")).append(",");
                                json.append("\"rabat_kwota_pozycji\":").append(rs.getDouble("rabat_kwota_pozycji")).append(",");
                                json.append("\"bonus_ms\":").append(rs.getLong("bonus_ms"));
                                json.append("}");
                            }
                        }
                    }

                    json.append("]");
                    sendJson(exchange, 200, json.toString());
                    System.out.println("FireSnowBridge: Returned " + count + " history contracts");
                }

            } catch (IllegalArgumentException e) {
                System.err.println("FireSnowBridge: Invalid query encoding: " + e.getMessage());
                sendJson(exchange, 400, "{\"error\":\"Nieprawidłowe parametry zapytania\"}");

            } catch (Exception e) {
                System.err.println("FireSnowBridge: Database error: " + e.getMessage());
                e.printStackTrace();

                sendJson(exchange, 500, "{\"error\":\"Błąd wewnętrzny\"}");
            }
        }
    }

    /**
     * Handler for endpoint /api/historia/sprzet
     * Returns positions (equipment) of one contract of one customer
     * Parameters: klient (customer ID), dokument (RENTDOCUMENT_ID; 0 = rentals without a document)
     */
    static class HistoriaSprzetHandler implements HttpHandler {
        @Override
        public void handle(HttpExchange exchange) throws IOException {
            System.out.println("FireSnowBridge: History equipment requested");

            try {
                Map<String, String> params = parseQuery(exchange.getRequestURI().getRawQuery());
                Long klientId = parseLongSafe(params.get("klient"));
                Long dokumentId = parseLongSafe(params.get("dokument"));
                if (klientId == null || dokumentId == null) {
                    sendJson(exchange, 400, "{\"error\":\"Brak lub nieprawidłowy parametr klient/dokument\"}");
                    return;
                }

                try (DbSession session = openSession()) {
                    Connection conn = session.connection;

                    boolean bezDokumentu = dokumentId == 0L;
                    String sql =
                        "SELECT si.ID as session_id, si.STARTTIME as data_od, si.STOPTIME as data_do, " +
                        "  si.PRICE as cena, si.PAYMENT as zaplacono, " +
                        "  si.PERCENTDISCOUNTHIB as rabat_procent, si.VALUEDISCOUNTHIB as rabat_kwota, " +
                        "  ae_equipment.NAME as nazwa_sprzetu, ae_equipment.CODE as kod_sprzetu, " +
                        "  doc.NUMBER as numer_dokumentu " +
                        "FROM SESSIONINFOFGHJ si " +
                        "LEFT JOIN ABSTRACTENTITYCM ae_equipment ON ae_equipment.ID = si.RENTOBJECT_ID " +
                        "LEFT JOIN ABSTRACTDOCUMENT doc ON doc.ID = si.RENTDOCUMENT_ID " +
                        "WHERE si.CUSTOMER_ID = ? AND " +
                        (bezDokumentu ? "si.RENTDOCUMENT_ID IS NULL " : "si.RENTDOCUMENT_ID = ? ") +
                        "ORDER BY ae_equipment.NAME";

                    StringBuilder json = new StringBuilder("[");
                    int count = 0;

                    try (PreparedStatement stmt = conn.prepareStatement(sql)) {
                        stmt.setLong(1, klientId);
                        if (!bezDokumentu) stmt.setLong(2, dokumentId);
                        try (ResultSet rs = stmt.executeQuery()) {
                            while (rs.next()) {
                                if (count > 0) json.append(",");
                                count++;

                                json.append("{");
                                json.append("\"session_id\":").append(rs.getLong("session_id")).append(",");
                                json.append("\"nazwa_sprzetu\":\"").append(escapeJson(rs.getString("nazwa_sprzetu"))).append("\",");
                                json.append("\"kod_sprzetu\":\"").append(escapeJson(rs.getString("kod_sprzetu"))).append("\",");
                                json.append("\"data_od\":").append(rs.getLong("data_od")).append(",");
                                json.append("\"data_do\":").append(rs.getLong("data_do")).append(",");
                                json.append("\"cena\":").append(rs.getDouble("cena")).append(",");
                                json.append("\"zaplacono\":").append(rs.getDouble("zaplacono")).append(",");
                                json.append("\"rabat_procent\":").append(rs.getDouble("rabat_procent")).append(",");
                                json.append("\"rabat_kwota\":").append(rs.getDouble("rabat_kwota")).append(",");
                                json.append("\"numer_dokumentu\":\"").append(escapeJson(rs.getString("numer_dokumentu"))).append("\"");
                                json.append("}");
                            }
                        }
                    }

                    json.append("]");
                    sendJson(exchange, 200, json.toString());
                    System.out.println("FireSnowBridge: Returned " + count + " history positions");
                }

            } catch (IllegalArgumentException e) {
                System.err.println("FireSnowBridge: Invalid query encoding: " + e.getMessage());
                sendJson(exchange, 400, "{\"error\":\"Nieprawidłowe parametry zapytania\"}");

            } catch (Exception e) {
                System.err.println("FireSnowBridge: Database error: " + e.getMessage());
                e.printStackTrace();

                sendJson(exchange, 500, "{\"error\":\"Błąd wewnętrzny\"}");
            }
        }
    }

    /**
     * Main method - starts HTTP server
     */
    public static void main(String[] args) {
        System.out.println("===========================================");
        System.out.println("   FireSnow Bridge API                    ");
        System.out.println("   READ-ONLY connection to FireSnow DB    ");
        System.out.println("===========================================");
        System.out.println();
        
        try {
            // Load HSQLDB driver
            Class.forName("org.hsqldb.jdbc.JDBCDriver");
            System.out.println("FireSnowBridge: HSQLDB driver loaded");
            
            // Load configuration
            loadConfig();
            
            // Test database connection
            System.out.println("FireSnowBridge: Testing database connection...");
            try (DbSession session = openSession()) {
                Connection conn = session.connection;
                // Użyj zmiennej conn do weryfikacji połączenia
                if (conn.isReadOnly()) {
                    System.out.println("FireSnowBridge: Database connection OK! (READ-ONLY mode)");
                } else {
                    System.out.println("FireSnowBridge: Database connection OK!");
                }
            }
            
            // Create HTTP server (bind strictly to localhost for security)
            HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", API_PORT), 0);
            
            // Register endpoints
            server.createContext("/api/health", new HealthHandler());
            server.createContext("/api/refresh", new RefreshHandler());
            server.createContext("/api/rezerwacje/aktywne", new AktywnRezerwacjeHandler());
            server.createContext("/api/wypozyczenia/aktualne", new AktywneWypozyczeniaHandler());
            server.createContext("/api/wypozyczenia/przeszle", new PrzeszleWypozyczeniaHandler());
            server.createContext("/api/wypozyczenia/zwroty", new ZwrotyDlaDatyHandler());
            server.createContext("/api/narty/zarezerwowane", new ZarezerwowaneNartyHandler());
            server.createContext("/api/dostepnosc/okres", new DostepnoscOkresHandler());
            server.createContext("/api/sprzet/wszystkie", new WszystkieSprzetHandler());
            server.createContext("/api/rezerwacje/dla-daty", new RezerwacjeDlaDatyHandler());
            server.createContext("/api/historia/klienci", new HistoriaKlienciHandler());
            server.createContext("/api/historia/umowy", new HistoriaUmowyHandler());
            server.createContext("/api/historia/sprzet", new HistoriaSprzetHandler());
            // Start server with concurrent thread pool
            int poolSize = Math.max(4, Runtime.getRuntime().availableProcessors());
            server.setExecutor(java.util.concurrent.Executors.newFixedThreadPool(poolSize));
            server.start();
            
            System.out.println();
            System.out.println("===========================================");
            System.out.println("✓ FireSnow Bridge API is running!");
            System.out.println("===========================================");
            System.out.println();
            System.out.println("API URL: http://localhost:" + API_PORT);
            System.out.println();
            System.out.println("Available endpoints:");
            System.out.println("  GET /api/health                    - Check API status");
            System.out.println("  POST /api/refresh                  - Refresh database cache");
            System.out.println("  GET /api/rezerwacje/aktywne       - Get active reservations");
            System.out.println("  GET /api/wypozyczenia/aktualne    - Get active rentals");
            System.out.println("  GET /api/wypozyczenia/przeszle    - Get past rentals (returned)");
            System.out.println("  GET /api/wypozyczenia/zwroty      - Get returned equipment with next reservations");
            System.out.println("  GET /api/narty/zarezerwowane      - Get reserved skis");
            System.out.println("  GET /api/dostepnosc/okres         - Get availability for date range");
            System.out.println("  GET /api/sprzet/wszystkie          - Get all equipment with full parameters");
            System.out.println("  GET /api/rezerwacje/dla-daty       - Get reservations for specific date");
            System.out.println("  GET /api/historia/klienci          - Search customers with rental history");
            System.out.println("  GET /api/historia/umowy            - Get rental contracts of a customer");
            System.out.println("  GET /api/historia/sprzet           - Get equipment of a rental contract");
            System.out.println();
            System.out.println("Press Ctrl+C to stop the server");
            System.out.println("===========================================");
            
        } catch (ClassNotFoundException e) {
            System.err.println("ERROR: HSQLDB driver not found!");
            System.err.println("Make sure hsqldb.jar is in the lib/ folder");
            System.exit(1);
            
        } catch (SQLException e) {
            System.err.println("ERROR: Cannot connect to database!");
            System.err.println("Check config.properties settings");
            System.err.println("Error: " + e.getMessage());
            System.exit(1);
            
        } catch (IOException e) {
            System.err.println("ERROR: Cannot start HTTP server!");
            System.err.println("Port " + API_PORT + " may be already in use");
            System.err.println("Error: " + e.getMessage());
            System.exit(1);
        }
    }
}

