package demo.hook;

public class Notifier {
    private final Listener listener;

    public Notifier(final Listener listener) {
        this.listener = listener;
    }

    public void finish() {
        listener.onDone();
    }
}
