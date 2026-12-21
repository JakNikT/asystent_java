import java.sql.DriverManager;
import java.time.Instant;
import java.time.LocalDate;

public class ReturnedEquipmentTest {
    public static void main(String[] args) throws Exception {
        Class.forName("org.hsqldb.jdbc.JDBCDriver");
        try (var conn = DriverManager.getConnection("jdbc:hsqldb:mem:returned_equipment", "SA", "");
             var stmt = conn.createStatement()) {
            stmt.execute("CREATE TABLE SESSIONINFOFGHJ(RENTOBJECT_ID BIGINT, STOPTIME BIGINT, STARTTIME BIGINT, REMAININGTIME BIGINT)");
            stmt.execute("CREATE TABLE ABSTRACTENTITYCM(ID BIGINT PRIMARY KEY, NAME VARCHAR(100), CODE VARCHAR(20))");
            stmt.execute("CREATE TABLE RENTOBJECTS(ID BIGINT PRIMARY KEY, RENTGROUP_ID BIGINT)");
            stmt.execute("CREATE TABLE RENT_GROUPS(ID BIGINT PRIMARY KEY, RENTGROUP_ID BIGINT)");
            stmt.execute("CREATE TABLE RESERVATIONPOSITION(ID BIGINT PRIMARY KEY, RENTOBJECT_ID BIGINT, STATUS INT, BEGINDATE TIMESTAMP, ENDDATE TIMESTAMP)");
            stmt.execute("INSERT INTO ABSTRACTENTITYCM VALUES (1, 'Buty', 'B1'), (2, 'Narty', 'N2'), (3, 'Narty', 'N3')");
            stmt.execute("INSERT INTO RENTOBJECTS VALUES (1, 83760), (2, 140000)");
            stmt.execute("INSERT INTO RENT_GROUPS VALUES (83760, NULL), (140000, 130615)");

            // Dzień zmiany czasu w Polsce ma 23 godziny: [28.03 23:00Z, 29.03 22:00Z).
            long start = Instant.parse("2026-03-28T23:00:00Z").toEpochMilli();
            long end = Instant.parse("2026-03-29T22:00:00Z").toEpochMilli();
            stmt.execute("INSERT INTO SESSIONINFOFGHJ (RENTOBJECT_ID, STOPTIME) VALUES (1, " + start + "), (2, " + start
                + "), (2, " + (end - 1) + "), (3, " + start + "), (4, " + (start - 1)
                + "), (5, " + end + "), (0, " + start + ")");
            long hour = 3_600_000L;
            stmt.execute("""
                INSERT INTO SESSIONINFOFGHJ VALUES
                    (1, 0, %d, %d),
                    (7, 0, %d, %d),
                    (8, 0, %d, %d),
                    (9, 0, %d, %d),
                    (10, 0, %d, 0),
                    (11, 0, %d, NULL)
                """.formatted(start + hour, 7 * hour, start - hour, hour, end - hour, hour,
                    start - hour - 1, hour, start, start));
            stmt.execute("""
                INSERT INTO RESERVATIONPOSITION VALUES
                    (1, 1, 1, TIMESTAMP '2026-03-30 14:01:00', TIMESTAMP '2026-03-30 15:00:00'),
                    (2, 1, 0, TIMESTAMP '2026-03-30 14:15:00', TIMESTAMP '2026-03-31 16:00:00'),
                    (3, 1, 0, TIMESTAMP '2026-03-30 14:15:00', TIMESTAMP '2026-04-04 18:00:00'),
                    (4, 2, NULL, TIMESTAMP '2026-03-30 14:00:00', NULL),
                    (5, 2, 0, TIMESTAMP '2026-03-30 13:59:00', TIMESTAMP '2026-03-31 19:00:00'),
                    (6, 2, 0, TIMESTAMP '2026-04-01 09:00:00', NULL),
                    (7, 4, 0, TIMESTAMP '2026-03-30 14:00:00', NULL),
                    (8, 5, 0, TIMESTAMP '2026-03-30 14:00:00', NULL)
                """);

            var now = Instant.parse("2026-03-30T12:00:00Z");
            var actual = FireSnowBridge.equipmentReturnsForDate(conn, LocalDate.parse("2026-03-29"), now);
            var expected = """
                [{"obiekt_id":2,"sprzet":"Narty","kod":"N2","zwrot":"2026-03-29T23:59:59.999","oczekuje_na_zwrot":false,"group_id":140000,"parent_group_id":130615,"nastepna_rezerwacja":{"od":"2026-03-30T14:00","do":null}},
                {"obiekt_id":1,"sprzet":"Buty","kod":"B1","zwrot":"2026-03-29T09:00","oczekuje_na_zwrot":true,"group_id":83760,"parent_group_id":null,"nastepna_rezerwacja":{"od":"2026-03-30T14:15","do":"2026-03-31T16:00"}},
                {"obiekt_id":3,"sprzet":"Narty","kod":"N3","zwrot":"2026-03-29T00:00","oczekuje_na_zwrot":false,"group_id":null,"parent_group_id":null,"nastepna_rezerwacja":null},
                {"obiekt_id":7,"sprzet":"","kod":"","zwrot":"2026-03-29T00:00","oczekuje_na_zwrot":true,"group_id":null,"parent_group_id":null,"nastepna_rezerwacja":null}]
                """.replace("\n", "");
            if (!actual.equals(expected)) throw new AssertionError("Unexpected equipment returns: " + actual);
            if (!FireSnowBridge.equipmentReturnsForDate(conn, LocalDate.parse("2026-03-31"), now).equals("[]")) {
                throw new AssertionError("Expected no returns on 2026-03-31");
            }
        }
        System.out.println("ReturnedEquipmentTest: OK");
    }
}
