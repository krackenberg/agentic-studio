import { isAbsolute, join } from "node:path";
import { scratch } from "./harness-helpers";
import { fixture } from "./install-helpers";

const tools = scratch();

export function dotnetFixture() {
  const f = fixture();
  // Keep SDK and NuGet initialization outside the sample Git project and
  // reuse the same download cache across the consumers in this test file.
  Object.assign(f.env, {
    DOTNET_CLI_HOME: tools,
    DOTNET_CLI_TELEMETRY_OPTOUT: "1",
    DOTNET_GENERATE_ASPNET_CERTIFICATE: "false",
    DOTNET_PROCESSOR_COUNT: "2",
    NUGET_PACKAGES: process.env.NUGET_PACKAGES ?? join(tools, "packages"),
    NUGET_HTTP_CACHE_PATH: join(tools, "http"),
  });
  const localFeed = process.env.FACTORY_TEST_NUGET_SOURCE;
  if (localFeed) {
    if (!isAbsolute(localFeed)) throw new Error("FACTORY_TEST_NUGET_SOURCE must name a local package directory");
    Object.assign(f.env, { RestoreSources: localFeed });
  }
  return f;
}
