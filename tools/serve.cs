// Local static server for opening the app in a normal browser and for the tests.
// The desktop window does not need it: it reads the app folder directly.
// Listens on localhost only, so nothing on the network can reach it.
using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Threading;

static class Serve
{
    static readonly Dictionary<string, string> Types =
        new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
        {
            { ".html", "text/html; charset=utf-8" }, { ".js", "text/javascript; charset=utf-8" },
            { ".mjs", "text/javascript; charset=utf-8" }, { ".css", "text/css; charset=utf-8" },
            { ".json", "application/json" }, { ".wasm", "application/wasm" }, { ".svg", "image/svg+xml" },
            { ".png", "image/png" }, { ".jpg", "image/jpeg" }, { ".ico", "image/x-icon" },
            { ".glb", "model/gltf-binary" }
        };

    static void Main(string[] args)
    {
        int port = args.Length > 0 ? int.Parse(args[0]) : 5178;
        string root = Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "..")).TrimEnd('\\') + "\\";
        var listener = new HttpListener();
        listener.Prefixes.Add("http://localhost:" + port + "/");
        listener.Start();
        Console.WriteLine("Ready: http://localhost:" + port + "/app/");
        while (true)
        {
            HttpListenerContext context = listener.GetContext();
            ThreadPool.QueueUserWorkItem(delegate { Answer(context, root); });
        }
    }

    static void Answer(HttpListenerContext context, string root)
    {
        HttpListenerResponse response = context.Response;
        try
        {
            string relative = Uri.UnescapeDataString(context.Request.Url.AbsolutePath).TrimStart('/');
            if (relative == "") { response.Redirect("/app/"); return; }
            string path = Path.GetFullPath(Path.Combine(root, relative));
            if (path.EndsWith("\\") || Directory.Exists(path)) path = Path.Combine(path, "index.html");
            if (!path.StartsWith(root, StringComparison.OrdinalIgnoreCase) || !File.Exists(path))
            {
                response.StatusCode = 404;
                Console.WriteLine("404 " + relative);
                return;
            }
            string type;
            response.ContentType = Types.TryGetValue(Path.GetExtension(path), out type) ? type : "application/octet-stream";
            response.Headers["Cache-Control"] = "no-store";
            byte[] bytes = File.ReadAllBytes(path);
            response.ContentLength64 = bytes.Length;
            if (context.Request.HttpMethod != "HEAD") response.OutputStream.Write(bytes, 0, bytes.Length);
        }
        catch (Exception error) { Console.WriteLine("error " + error.Message); }
        finally { try { response.Close(); } catch { } }
    }
}
