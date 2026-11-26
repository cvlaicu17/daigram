package demo.hook;

public interface Listener {
    /** Called when the work is done. */
    default void onDone() {}
}
