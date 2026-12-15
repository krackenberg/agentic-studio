import static org.junit.jupiter.api.Assertions.assertEquals;

import org.junit.jupiter.api.Test;

class CounterTest {
    @Test
    void increments() {
        assertEquals(2, Counter.next(1));
    }
}
