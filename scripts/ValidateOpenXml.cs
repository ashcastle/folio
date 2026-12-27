#:property PublishAot=false
#:property Nullable=enable
#:package DocumentFormat.OpenXml@3.5.1
// Optional, read-only check for local test fixtures. Requires the .NET 10 SDK.
// dotnet run --file scripts/ValidateOpenXml.cs -- one.docx two.pptx
// dotnet run --file scripts/ValidateOpenXml.cs -- --compare before.pptx after.pptx
using DocumentFormat.OpenXml;
using DocumentFormat.OpenXml.Packaging;
using DocumentFormat.OpenXml.Validation;
using System.Text.Json;

bool comparing = args.FirstOrDefault() == "--compare";
if (args.Length == 0 || (comparing && (args.Length != 3 ||
    !string.Equals(Path.GetExtension(args[1]), Path.GetExtension(args[2]), StringComparison.OrdinalIgnoreCase))))
{
    Console.Error.WriteLine("Pass DOCX, XLSX or PPTX paths, or --compare original edited.");
    return 2;
}

const int limit = 200;
var validator = new OpenXmlValidator(FileFormatVersions.Microsoft365) { MaxNumberOfErrors = limit };
var previous = new List<Finding>();
bool failed = false;
for (int i = comparing ? 1 : 0; i < args.Length; ++i)
{
    var path = args[i];
    var file = Path.GetFileName(path);
    try
    {
        using OpenXmlPackage package = Path.GetExtension(path).ToLowerInvariant() switch
        {
            ".docx" => WordprocessingDocument.Open(path, false),
            ".xlsx" => SpreadsheetDocument.Open(path, false),
            ".pptx" => PresentationDocument.Open(path, false),
            _ => throw new ArgumentException("Expected DOCX, XLSX or PPTX")
        };
        var errors = validator.Validate(package).Select(e => new Finding(
            e.Id, e.Part?.Uri.ToString(), e.Path?.XPath, e.Description
        )).ToArray();
        // Match each source finding only once. A second occurrence in the copy
        // is a new issue. A truncated comparison must never count as a pass.
        var truncated = errors.Length >= limit;
        if (comparing && i == 1)
        {
            previous.AddRange(errors);
            Console.WriteLine(JsonSerializer.Serialize(new { file, baseline = true, truncated, errors }));
            if (truncated) return 1;
            continue;
        }
        var added = errors.Where(e => !previous.Remove(e)).ToArray();
        Console.WriteLine(JsonSerializer.Serialize(new { file, truncated, errors, added = added.Length }));
        failed |= truncated || added.Length > 0;
    }
    catch (Exception ex)
    {
        Console.WriteLine(JsonSerializer.Serialize(new { file, exception = ex.Message }));
        return 1;
    }
}
return failed ? 1 : 0;

record Finding(string id, string? part, string? path, string message);
