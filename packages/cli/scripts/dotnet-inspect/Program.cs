using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;

static bool IsEntryPoint(SyntaxNode node)
{
    foreach (var parent in node.Ancestors())
    {
        if (parent is LocalFunctionStatementSyntax or AnonymousFunctionExpressionSyntax) return false;
        if (parent is MethodDeclarationSyntax method)
        {
            return method.Identifier.ValueText == "Main" && method.Modifiers.Any(SyntaxKind.StaticKeyword);
        }
        if (parent is GlobalStatementSyntax) return true;
    }
    return false;
}

static string? StringValue(ExpressionSyntax? expression) =>
    expression is LiteralExpressionSyntax literal && literal.IsKind(SyntaxKind.StringLiteralExpression)
        ? literal.Token.ValueText : null;

static string AttributeName(AttributeSyntax attribute) =>
    Regex.Replace(attribute.Name.ToString().Split('.').Last().Replace("global::", ""), "Attribute$", "");

static IEnumerable<string> Citations(MethodDeclarationSyntax method)
{
    var attributes = method.AttributeLists.SelectMany(list => list.Attributes).ToArray();
    if (!attributes.Any(a => AttributeName(a) is "Fact" or "Theory")) yield break;
    foreach (var attribute in attributes)
    {
        if (attribute.ArgumentList is not { } list) continue;
        if (AttributeName(attribute) is "Fact" or "Theory")
        {
            foreach (var argument in list.Arguments)
            {
                if (argument.NameEquals?.Name.Identifier.ValueText == "DisplayName" && StringValue(argument.Expression) is string value)
                    yield return value;
            }
        }
        else if (AttributeName(attribute) == "Trait" && list.Arguments.Count == 2 &&
                 StringValue(list.Arguments[0].Expression) == "req" && StringValue(list.Arguments[1].Expression) is string id &&
                 Regex.IsMatch(id, "^REQ-[A-Z0-9]+-[0-9]{3}$"))
        {
            yield return "@req " + id;
        }
    }
}

// Only bind syntax against framework metadata. Do not load or execute the
// consumer assembly, project build targets, or test code to inspect citations.
var files = JsonSerializer.Deserialize<Source[]>(Console.In.ReadToEnd())!;
var trees = files.Select(file => CSharpSyntaxTree.ParseText(file.Text, path: file.Path)).ToArray();
var framework = new[] { typeof(object).Assembly.Location, typeof(Console).Assembly.Location,
    System.Reflection.Assembly.Load("System.Runtime").Location };
var compilation = CSharpCompilation.Create("Inspection",
    trees.Append(CSharpSyntaxTree.ParseText("global using System;")),
    framework.Select(path => MetadataReference.CreateFromFile(path)));

var reports = trees.Select(tree =>
{
    var root = tree.GetRoot();
    var model = compilation.GetSemanticModel(tree);
    var violations = new List<string>();
    if (root.DescendantNodes().OfType<IdentifierNameSyntax>().Any(name =>
        name.Identifier.ValueText == "dynamic" && model.GetSymbolInfo(name).Symbol is IDynamicTypeSymbol))
        violations.Add("dynamic");
    if (root.DescendantNodes().OfType<InvocationExpressionSyntax>().Any(call =>
        model.GetSymbolInfo(call).Symbol is IMethodSymbol { Name: "WriteLine" } symbol &&
        symbol.ContainingType.ToDisplayString() == "System.Console" && !IsEntryPoint(call)))
        violations.Add("Console.WriteLine outside an entry point");
    return new { path = tree.FilePath, violations, citations = root.DescendantNodes().OfType<MethodDeclarationSyntax>().SelectMany(Citations) };
});
Console.WriteLine(JsonSerializer.Serialize(reports));

record Source(string Path, string Text);
