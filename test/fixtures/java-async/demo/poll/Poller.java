package demo.poll;

import java.util.List;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

/** Polls on its own thread. */
public class Poller {
    private final ScheduledExecutorService scheduler = Executors.newSingleThreadScheduledExecutor();
    private final Sink sink = new Sink();

    public void start() {
        scheduler.execute(this::tick);
    }

    private void tick() {
        for (final String s : List.of("a", "b")) {
            sink.put(s);
        }
        scheduler.schedule(this::tick, 1, TimeUnit.SECONDS);
    }
}
