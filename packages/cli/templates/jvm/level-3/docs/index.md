# JVM development

Install Node 22 and JDK 21. Set JAVA_HOME to the JDK directory or put its java executable on PATH. Run `npm ci` after cloning. The executable Gradle wrapper downloads Gradle 8.14.3 and checks its SHA-256 digest. The first build downloads the plugins and JUnit from their public repositories.

Use `./gradlew build` to compile Java and Kotlin, run JUnit and check formatting with Spotless. Run `./gradlew test` for tests alone and `./gradlew spotlessApply` to apply formatting. Production files live under src/main/java and src/main/kotlin. The factory traces JUnit tests under src/test ending in Test.java or Test.kt. Cite requirements in a JUnit display name or a comment immediately above the test.

Run `npm run check:level -- {{level}}` to check the project at its installed level.
