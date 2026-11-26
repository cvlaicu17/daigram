package demo.hook;

public class App implements Listener {
    @Override
    public void onDone() {
        System.out.println("woken up");
    }
}
