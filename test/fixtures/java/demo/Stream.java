package demo;

import java.util.concurrent.atomic.AtomicReference;

/** A stream whose discovery callback is only known after the client starts. */
public class Stream {
    /** Registered later by the client. */
    private final AtomicReference<Runnable> discovery = new AtomicReference<>(null);
    private int ticks;

    public void configure(final Runnable discover) {
        discovery.set(discover);
    }

    public void run() {
        final Runnable d = discovery.get();
        ticks++;
        if (d != null) {
            d.run();
        }
    }
}
