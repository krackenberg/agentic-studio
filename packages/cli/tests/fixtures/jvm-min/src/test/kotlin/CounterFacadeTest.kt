import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

class CounterFacadeTest {
    @Test
    fun increments() {
        assertEquals(2, nextValue(1))
    }
}
