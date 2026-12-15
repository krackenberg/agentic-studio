using System.Text.Json;
using Xunit;

public class ConfigTests
{
    [Fact]
{{trait}}    public void ConfigSelectsDotnet()
    {
        var project = new DirectoryInfo(AppContext.BaseDirectory);
        while (project != null && !File.Exists(Path.Combine(project.FullName, "factory.config.json")))
        {
            project = project.Parent;
        }

        Assert.NotNull(project);
        using var config = JsonDocument.Parse(File.ReadAllText(Path.Combine(project.FullName, "factory.config.json")));
        Assert.Equal("dotnet", config.RootElement.GetProperty("preset").GetString());
    }
}
