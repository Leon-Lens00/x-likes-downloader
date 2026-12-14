using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

public static class XLikesNativeHost {
  static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
  static readonly string BaseDirectory = AppDomain.CurrentDomain.BaseDirectory;
  static Dictionary<string, object> Configuration;

  static byte[] ReadExact(Stream stream, int length) {
    var buffer = new byte[length];
    var offset = 0;
    while (offset < length) {
      var read = stream.Read(buffer, offset, length - offset);
      if (read <= 0) return null;
      offset += read;
    }
    return buffer;
  }

  static void Respond(object value) {
    var bytes = Encoding.UTF8.GetBytes(Json.Serialize(value));
    var output = Console.OpenStandardOutput();
    output.Write(BitConverter.GetBytes(bytes.Length), 0, 4);
    output.Write(bytes, 0, bytes.Length);
    output.Flush();
  }

  static string GetString(Dictionary<string, object> source, string key) {
    object value;
    return source.TryGetValue(key, out value) ? Convert.ToString(value) : "";
  }

  static int GetInt(Dictionary<string, object> source, string key, int fallback, int minimum, int maximum) {
    object value;
    int parsed;
    if (!source.TryGetValue(key, out value) || !Int32.TryParse(Convert.ToString(value), out parsed)) {
      return fallback;
    }
    return Math.Max(minimum, Math.Min(maximum, parsed));
  }

  static Dictionary<string, object> LoadConfiguration() {
    var path = Path.Combine(BaseDirectory, "tools.json");
    if (!File.Exists(path)) throw new InvalidOperationException("Falta tools.json; reinstalá el helper");
    return Json.Deserialize<Dictionary<string, object>>(File.ReadAllText(path, Encoding.UTF8));
  }

  static string Sha256(string path) {
    using (var algorithm = SHA256.Create())
    using (var stream = File.OpenRead(path)) {
      return BitConverter.ToString(algorithm.ComputeHash(stream)).Replace("-", "").ToLowerInvariant();
    }
  }

  static string TrustedTool(string pathKey, string hashKey) {
    var configured = GetString(Configuration, pathKey);
    var expectedHash = GetString(Configuration, hashKey).ToLowerInvariant();
    var full = Path.GetFullPath(configured);
    var trustedRoot = Path.GetFullPath(Path.Combine(BaseDirectory, "tools")) + Path.DirectorySeparatorChar;
    if (!full.StartsWith(trustedRoot, StringComparison.OrdinalIgnoreCase) || !File.Exists(full))
      throw new InvalidOperationException("Herramienta nativa fuera del directorio confiable");
    if (!Sha256(full).Equals(expectedHash, StringComparison.OrdinalIgnoreCase))
      throw new InvalidOperationException("La integridad de una herramienta nativa cambió; reinstalá el helper");
    return full;
  }

  static string SafeDownloadPath(string relative, bool createDirectory) {
    var downloads = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "Downloads");
    var normalized = (relative ?? "").Replace('/', Path.DirectorySeparatorChar);
    var full = Path.GetFullPath(Path.Combine(downloads, normalized));
    var root = Path.GetFullPath(downloads) + Path.DirectorySeparatorChar;
    if (!full.StartsWith(root, StringComparison.OrdinalIgnoreCase))
      throw new InvalidOperationException("Ruta de salida no permitida");
    if (createDirectory) Directory.CreateDirectory(Path.GetDirectoryName(full));
    return full;
  }

  static string Quote(string value) {
    return "\"" + value.Replace("\"", "\\\"") + "\"";
  }

  static Uri TrustedMediaUri(string url, string sourceType) {
    Uri uri;
    if (!Uri.TryCreate(url, UriKind.Absolute, out uri) || uri.Scheme != "https" || uri.Port != 443)
      throw new InvalidOperationException("URL multimedia no permitida");
    var image = sourceType == "image";
    var trusted = image
      ? uri.Host.Equals("pbs.twimg.com", StringComparison.OrdinalIgnoreCase)
        && uri.AbsolutePath.StartsWith("/media/", StringComparison.Ordinal)
      : uri.Host.Equals("video.twimg.com", StringComparison.OrdinalIgnoreCase);
    if (!trusted) throw new InvalidOperationException("URL multimedia no permitida");
    return uri;
  }

  static void RunProcess(string executable, string arguments, string label) {
    var process = Process.Start(new ProcessStartInfo {
      FileName = executable,
      Arguments = arguments,
      WorkingDirectory = BaseDirectory,
      UseShellExecute = false,
      CreateNoWindow = true,
      RedirectStandardError = true,
      RedirectStandardOutput = true
    });
    var stdoutTask = process.StandardOutput.ReadToEndAsync();
    var stderrTask = process.StandardError.ReadToEndAsync();
    process.WaitForExit();
    Task.WaitAll(stdoutTask, stderrTask);
    var stderr = stderrTask.Result.Trim();
    if (stderr.Length > 4000) stderr = stderr.Substring(stderr.Length - 4000);
    if (process.ExitCode != 0) throw new InvalidOperationException(label + " falló: " + stderr);
  }

  static object Download(Dictionary<string, object> request, string requestId) {
    var uri = TrustedMediaUri(GetString(request, "url"), "video");

    var output = SafeDownloadPath(GetString(request, "filename"), true);
    var ytDlp = TrustedTool("ytDlpPath", "ytDlpSha256");
    var ffmpeg = TrustedTool("ffmpegPath", "ffmpegSha256");
    var arguments = "--no-playlist --force-overwrites --merge-output-format mp4 --no-part"
      + " --ffmpeg-location " + Quote(ffmpeg)
      + " -o " + Quote(output)
      + " " + Quote(uri.AbsoluteUri);

    RunProcess(ytDlp, arguments, "yt-dlp");
    var file = new FileInfo(output);
    if (!file.Exists) throw new InvalidOperationException("El helper finalizó sin crear el archivo");
    return new { requestId = requestId, ok = true, path = output, fileSize = file.Length };
  }

  static object ConvertGif(Dictionary<string, object> request, string requestId) {
    var sourceType = GetString(request, "sourceType");
    if (sourceType != "image" && sourceType != "video" && sourceType != "gif" && sourceType != "stream")
      throw new InvalidOperationException("Tipo de origen no permitido");
    var uri = TrustedMediaUri(GetString(request, "url"), sourceType);
    var output = SafeDownloadPath(GetString(request, "filename"), true);
    if (!output.EndsWith(".gif", StringComparison.OrdinalIgnoreCase))
      throw new InvalidOperationException("La conversión GIF requiere una salida .gif");

    var ffmpeg = TrustedTool("ffmpegPath", "ffmpegSha256");
    var maxSeconds = GetInt(request, "maxSeconds", 15, 1, 60);
    var fps = GetInt(request, "fps", 15, 5, 30);
    var maxWidth = GetInt(request, "maxWidth", 720, 240, 1920);
    string arguments;
    if (sourceType == "image") {
      var filter = "scale='min(" + maxWidth + ",iw)':-2:flags=lanczos";
      arguments = "-y -hide_banner -loglevel error -i " + Quote(uri.AbsoluteUri)
        + " -vf " + Quote(filter)
        + " -frames:v 1 " + Quote(output);
    } else {
      var filter = "[0:v]fps=" + fps
        + ",scale='min(" + maxWidth + ",iw)':-2:flags=lanczos,split[s0][s1];"
        + "[s0]palettegen=max_colors=256[p];[s1][p]paletteuse=dither=sierra2_4a";
      arguments = "-y -hide_banner -loglevel error -i " + Quote(uri.AbsoluteUri)
        + " -t " + maxSeconds
        + " -filter_complex " + Quote(filter)
        + " -loop 0 " + Quote(output);
    }

    RunProcess(ffmpeg, arguments, "FFmpeg");
    var file = new FileInfo(output);
    if (!file.Exists) throw new InvalidOperationException("FFmpeg finalizó sin crear el GIF");
    return new { requestId = requestId, ok = true, path = output, fileSize = file.Length };
  }

  static object Handle(Dictionary<string, object> request) {
    var requestId = GetString(request, "requestId");
    var action = GetString(request, "action");
    if (action == "ping") {
      TrustedTool("ytDlpPath", "ytDlpSha256");
      TrustedTool("ffmpegPath", "ffmpegSha256");
      return new { requestId = requestId, ok = true, version = "1.4" };
    }
    if (action == "exists") {
      var file = new FileInfo(SafeDownloadPath(GetString(request, "filename"), false));
      return new { requestId = requestId, ok = true, exists = file.Exists, fileSize = file.Exists ? file.Length : 0 };
    }
    if (action == "existsMany") {
      object rawFiles;
      if (!request.TryGetValue("filenames", out rawFiles)
        || (!(rawFiles is object[]) && !(rawFiles is ArrayList)))
        throw new InvalidOperationException("Lista de archivos inválida");
      var results = new List<object>();
      var count = 0;
      foreach (var rawFile in (IEnumerable)rawFiles) {
        if (++count > 500) throw new InvalidOperationException("Demasiados archivos en una consulta");
        var filename = Convert.ToString(rawFile);
        var file = new FileInfo(SafeDownloadPath(filename, false));
        results.Add(new { filename = filename, exists = file.Exists, fileSize = file.Exists ? file.Length : 0 });
      }
      return new { requestId = requestId, ok = true, files = results };
    }
    if (action == "reveal") {
      var file = new FileInfo(SafeDownloadPath(GetString(request, "filename"), false));
      if (!file.Exists) throw new InvalidOperationException("El archivo ya no existe");
      Process.Start(new ProcessStartInfo {
        FileName = "explorer.exe",
        Arguments = "/select," + Quote(file.FullName),
        UseShellExecute = true
      });
      return new { requestId = requestId, ok = true, path = file.FullName };
    }
    if (action == "download") return Download(request, requestId);
    if (action == "convertGif") return ConvertGif(request, requestId);
    return new { requestId = requestId, ok = false, error = "Acción desconocida" };
  }

  public static void Main(string[] args) {
    try {
      Configuration = LoadConfiguration();
      var expectedOrigin = GetString(Configuration, "allowedOrigin");
      var callerOrigin = args.Length > 0 ? args[0] : "";
      if (!callerOrigin.Equals(expectedOrigin, StringComparison.OrdinalIgnoreCase)) return;
    } catch {
      return;
    }

    var input = Console.OpenStandardInput();
    while (true) {
      var header = ReadExact(input, 4);
      if (header == null) return;
      var length = BitConverter.ToInt32(header, 0);
      if (length <= 0 || length > 1024 * 1024) return;
      var body = ReadExact(input, length);
      if (body == null) return;
      Dictionary<string, object> request = null;
      try {
        request = Json.Deserialize<Dictionary<string, object>>(Encoding.UTF8.GetString(body));
        Respond(Handle(request));
      } catch (Exception error) {
        Respond(new {
          requestId = request == null ? "" : GetString(request, "requestId"),
          ok = false,
          error = error.Message
        });
      }
    }
  }
}
