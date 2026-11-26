package demo;

public class Client {
    private final Stream stream;

    public Client() {
        this.stream = new Stream();
    }

    public void start() {
        stream.configure(this::discover);
        stream.run();
    }

    private void discover() {}
}
