import static org.junit.jupiter.api.Assertions.assertTrue;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.regex.Pattern;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

class FactoryConfigTest {
    @Test
    @DisplayName("{{citation}}the project selects the JVM preset")
    void selectsJvm() throws Exception {
        String config = Files.readString(Path.of("factory.config.json"));
        assertTrue(Pattern.compile("\"preset\"\\s*:\\s*\"jvm\"").matcher(config).find());
    }
}
