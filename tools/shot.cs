// Test window: opens a page in the same engine as the app, runs a script in it
// and saves the pictures the script asks for. It stays behind all other windows
// and refuses every permission, so it can never switch on a real camera.
//   shot.exe <address> <script.js> <output folder> [more browser switches]
using System;
using System.Drawing;
using System.IO;
using System.Text;
using System.Threading.Tasks;
using System.Windows.Forms;
using System.Web.Script.Serialization;
using System.Collections.Generic;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

static class Shot
{
    [STAThread]
    static int Main(string[] args)
    {
        Browser.FindLibraries();
        return Run(args);
    }

    static int Run(string[] args)
    {
        var window = new Window(args[0], args[1], args[2], args.Length > 3 ? string.Join(" ", args, 3, args.Length - 3) : "");
        Application.Run(window);
        return window.Result;
    }

    [System.Runtime.InteropServices.DllImport("user32.dll")]
    static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, uint flags);

    class Window : Form
    {
        public int Result = 1;
        readonly string address, script, output, more;
        readonly WebView2 view = new WebView2 { Dock = DockStyle.Fill };
        StreamWriter log;

        protected override bool ShowWithoutActivation { get { return true; } }
        protected override CreateParams CreateParams { get { var p = base.CreateParams; p.ExStyle |= 0x08000000 | 0x80; return p; } }

        public Window(string address, string script, string output, string more)
        {
            this.address = address; this.script = script; this.output = output; this.more = more;
            FormBorderStyle = FormBorderStyle.None;
            StartPosition = FormStartPosition.Manual;
            Bounds = new Rectangle(0, 0, 1600, 900);
            ShowInTaskbar = false;
            Controls.Add(view);
            Shown += delegate { SetWindowPos(Handle, new IntPtr(1), 0, 0, 0, 0, 0x13); };
            Load += async delegate { try { await Begin(); } catch (Exception e) { Finish(e.ToString(), 2); } };
            var patience = Environment.GetEnvironmentVariable("SHOT_LIMIT"); // seconds
            var limit = new Timer { Interval = 1000 * (string.IsNullOrEmpty(patience) ? 100 : int.Parse(patience)), Enabled = true };
            limit.Tick += delegate { limit.Stop(); Finish("too slow", 3); };
        }

        async Task Begin()
        {
            Directory.CreateDirectory(output);
            log = new StreamWriter(Path.Combine(output, "log.txt"), false, new UTF8Encoding(false)) { AutoFlush = true };
            var environment = await Browser.Start(Path.Combine(output, "profile"), more);
            await view.EnsureCoreWebView2Async(environment);
            var core = view.CoreWebView2;
            core.PermissionRequested += (s, e) => { e.State = CoreWebView2PermissionState.Deny; log.WriteLine("refused " + e.PermissionKind); };
            core.WebMessageReceived += OnMessage;
            await core.CallDevToolsProtocolMethodAsync("Runtime.enable", "{}");
            core.GetDevToolsProtocolEventReceiver("Runtime.consoleAPICalled").DevToolsProtocolEventReceived += (s, e) => Console(e.ParameterObjectAsJson);
            core.GetDevToolsProtocolEventReceiver("Runtime.exceptionThrown").DevToolsProtocolEventReceived += (s, e) => log.WriteLine("EXCEPTION " + e.ParameterObjectAsJson);
            var started = false;
            core.NavigationCompleted += async delegate
            {
                if (started) return;
                started = true;
                await core.ExecuteScriptAsync(@"
                    window.sleep = (ms) => new Promise((r) => setTimeout(r, ms));
                    window.shot = (name) => new Promise((r) => { window.shot.done = r; chrome.webview.postMessage({ what: 'shot', name }); });
                    window.drop = (...paths) => chrome.webview.postMessage({ what: 'drop', value: JSON.stringify(paths) });
                    window.save = (name, base64) => chrome.webview.postMessage({ what: 'save', name, value: base64 });
                    window.say = (value) => chrome.webview.postMessage({ what: 'say', value: JSON.stringify(value) });
                    (async () => { " + File.ReadAllText(script) + @"
                    })().then((v) => chrome.webview.postMessage({ what: 'done', value: JSON.stringify(v ?? null) }), (e) => chrome.webview.postMessage({ what: 'failed', value: String(e?.stack ?? e) }));");
            };
            core.Navigate(address);
        }

        void Console(string json)
        {
            var e = (Dictionary<string, object>)new JavaScriptSerializer { MaxJsonLength = int.MaxValue }.DeserializeObject(json);
            var type = (string)e["type"];
            if (type != "error" && type != "warning") return;
            var line = new StringBuilder(type + ":");
            foreach (Dictionary<string, object> a in (object[])e["args"]) { object v; line.Append(' ').Append(a.TryGetValue("value", out v) || a.TryGetValue("description", out v) ? v : "?"); }
            var text = line.ToString();
            if (text.Contains("gl_context.cc") || text.Contains("landmark_projection") || text.Contains("XNNPACK")) return;
            log.WriteLine(text.Length > 900 ? text.Substring(0, 900) : text);
        }

        async void OnMessage(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            var m = (Dictionary<string, object>)new JavaScriptSerializer { MaxJsonLength = int.MaxValue }.DeserializeObject(e.WebMessageAsJson);
            var what = (string)m["what"];
            if (what == "shot")
            {
                using (var file = File.Create(Path.Combine(output, (string)m["name"] + ".png")))
                    await view.CoreWebView2.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, file);
                await view.CoreWebView2.ExecuteScriptAsync("window.shot.done()");
            }
            else if (what == "drop")
            {
                foreach (var type in new[] { "dragEnter", "dragOver", "drop" })
                    await view.CoreWebView2.CallDevToolsProtocolMethodAsync("Input.dispatchDragEvent", "{\"type\":\"" + type + "\",\"x\":600,\"y\":300,\"data\":{\"items\":[],\"dragOperationsMask\":1,\"files\":" + (string)m["value"] + "}}");
            }
            else if (what == "say") log.WriteLine((string)m["value"]);
            else if (what == "save") File.WriteAllBytes(Path.Combine(output, Path.GetFileName((string)m["name"])), Convert.FromBase64String((string)m["value"]));
            else Finish(what + " " + (string)m["value"], what == "done" ? 0 : 1);
        }

        void Finish(string text, int result)
        {
            Result = result;
            if (log != null) { log.WriteLine(text); log.Close(); log = null; }
            Close();
        }
    }
}
