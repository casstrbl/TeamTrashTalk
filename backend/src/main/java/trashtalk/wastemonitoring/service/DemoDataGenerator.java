package main.java.trashtalk.wastemonitoring.service;

import main.java.trashtalk.wastemonitoring.config.DatabaseConfig;
import main.java.trashtalk.wastemonitoring.model.Bin;
import main.java.trashtalk.wastemonitoring.model.SensorReading;
import main.java.trashtalk.wastemonitoring.model.TriBin;

import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Timestamp;
import java.time.LocalDateTime;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Random;
import java.util.Set;

/**
 * Generates seven days of hourly demo readings for the history chart and csv.
 *
 * Each compartment fills at its own pace (landfill fastest, compost slowest), faster in the
 * daytime, and gets emptied when it gets full, so the week has real looking pickups in it.
 * The week ends at the compartment's current level so the chart joins up with "now".
 *
 * Everything for a press goes through one connection in one transaction as a batch, instead of
 * a new connection per reading (which took minutes per bin on a remote database).
 * Hours that already have a reading for that compartment are skipped, so pressing twice
 * doesn't double up and live readings are never overlapped.
 */
public class DemoDataGenerator {

    public static final int HOURS = 168;

    private static final String INSERT_SQL = """
            INSERT INTO sensor_history
                (triBinID, binID, sensorID, readingValue, unit, readingTime)
            VALUES (?, ?, ?, ?, ?, ?)
            """;

    /** One tribin's week, in its own transaction. Returns how many readings were saved. */
    public int generateWeek(TriBin triBin) {
        return generateWeek(List.of(triBin));
    }

    /** Many tribins' weeks in one connection and one transaction. Returns readings saved. */
    public int generateWeek(List<TriBin> triBins) {
        if (triBins == null || triBins.isEmpty()) {
            return 0;
        }
        LocalDateTime end = LocalDateTime.now().truncatedTo(ChronoUnit.HOURS);
        LocalDateTime start = end.minusHours(HOURS - 1);

        try (Connection connection = DatabaseConfig.getConnection()) {
            boolean autoCommit = connection.getAutoCommit();
            connection.setAutoCommit(false);
            try {
                Set<String> taken = takenHours(connection, triBins, start);
                int saved = 0;
                try (PreparedStatement insert = connection.prepareStatement(INSERT_SQL)) {
                    int pending = 0;
                    for (TriBin triBin : triBins) {
                        for (Bin bin : triBin.getBins()) {
                            List<Double> cm = weekFor(bin);
                            for (int hour = 0; hour < HOURS; hour++) {
                                LocalDateTime at = start.plusHours(hour);
                                if (taken.contains(key(bin.getBinID(), at))) {
                                    continue;
                                }
                                insert.setInt(1, triBin.getTriBinID());
                                insert.setInt(2, bin.getBinID());
                                insert.setInt(3, bin.getBinID()); // one sensor per compartment, same id
                                insert.setDouble(4, cm.get(hour));
                                insert.setString(5, "cm");
                                insert.setTimestamp(6, Timestamp.valueOf(at));
                                insert.addBatch();
                                saved++;
                                // send in chunks so a whole campus doesn't sit in memory
                                if (++pending == 2000) {
                                    insert.executeBatch();
                                    pending = 0;
                                }
                            }
                        }
                    }
                    if (pending > 0) {
                        insert.executeBatch();
                    }
                }
                connection.commit();
                return saved;
            } catch (SQLException | RuntimeException e) {
                connection.rollback();
                throw e;
            } finally {
                connection.setAutoCommit(autoCommit);
            }
        } catch (SQLException e) {
            throw new IllegalStateException("Could not save demo history.", e);
        }
    }

    /** Older single-compartment entry point, kept for callers and tests. */
    public int generateWeekForBin(Bin bin, int sensorID) {
        if (bin == null || sensorID <= 0) {
            throw new IllegalArgumentException("A valid bin and sensor ID are required.");
        }
        TriBin holder = new TriBin(bin.getTriBinID(), ' ', "", 0, 0, new ArrayList<>(List.of(bin)));
        return generateWeek(holder);
    }

    // compartment + hour pairs that already have a reading in the window
    private Set<String> takenHours(Connection connection, List<TriBin> triBins, LocalDateTime start) throws SQLException {
        Set<Integer> ids = new HashSet<>();
        for (TriBin t : triBins) {
            ids.add(t.getTriBinID());
        }
        Set<String> taken = new HashSet<>();
        String sql = "SELECT triBinID, binID, readingTime FROM sensor_history WHERE readingTime >= ?";
        try (PreparedStatement select = connection.prepareStatement(sql)) {
            select.setTimestamp(1, Timestamp.valueOf(start));
            try (ResultSet rows = select.executeQuery()) {
                while (rows.next()) {
                    if (!ids.contains(rows.getInt("triBinID"))) {
                        continue;
                    }
                    LocalDateTime at = rows.getTimestamp("readingTime").toLocalDateTime();
                    taken.add(key(rows.getInt("binID"), at.truncatedTo(ChronoUnit.HOURS)));
                }
            }
        }
        return taken;
    }

    private static String key(int binID, LocalDateTime hour) {
        return binID + "|" + hour;
    }

    // a week of levels in cm, oldest first, ending at the compartment's current level.
    // built backwards from now: going back in time the level drops, and when it would hit
    // empty, that's where a pickup happened, so before it the bin was full
    List<Double> weekFor(Bin bin) {
        Random random = new Random(bin.getBinID() * 7919L);
        double perHour = switch (bin.getBinType()) {
            case LANDFILL -> 1.5;
            case RECYCLING -> 1.1;
            case COMPOST -> 0.7;
        };
        double pct = Math.max(0, Math.min(100, bin.getWasteHeight() / Bin.BIN_HEIGHT * 100));
        LocalDateTime end = LocalDateTime.now().truncatedTo(ChronoUnit.HOURS);

        List<Double> backwards = new ArrayList<>(HOURS);
        for (int i = 0; i < HOURS; i++) {
            backwards.add(round(pct / 100 * Bin.BIN_HEIGHT));
            int hourOfDay = end.minusHours(i).getHour();
            boolean busy = hourOfDay >= 8 && hourOfDay <= 18;
            double step = perHour * (busy ? 1.6 : 0.25) * (0.6 + random.nextDouble() * 0.8);
            pct -= step;
            if (pct <= 3) {
                // just before this hour's pickup the bin was somewhere between 70% and 95%
                pct = 70 + random.nextDouble() * 25;
            }
        }
        Collections.reverse(backwards);
        return backwards;
    }

    private static double round(double cm) {
        return Math.round(cm * 10) / 10.0;
    }

    /** Builds the reading object the rest of the app uses, for callers that want one. */
    public static SensorReading reading(Bin bin, double cm, LocalDateTime at) {
        return new SensorReading(bin.getBinID(), cm, "cm", at);
    }
}
