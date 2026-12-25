// The app window: a Windows frame around the page in app/. All of the work
// happens in the page; this only opens it, lets it use the camera and keeps it
// off the internet.
using System;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

static class Program
{
    const string Title = "Двойник";
    const string Host = "dvoynik.example"; // never looked up: the engine reads it from the folder
    const string Home = "https://" + Host + "/";

    [STAThread]
    static void Main(string[] args)
    {
        // "--check <folder>" opens the window behind the others, writes down what
        // it finds and closes. It never touches the camera.
        var report = args.Length == 2 && args[0] == "--check" ? Path.GetFullPath(args[1]) : null;
        bool first;
        using (new Mutex(true, "Dvoynik.Window" + (report == null ? "" : ".Check"), out first))
        {
            if (!first) { BringForward(); return; }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Browser.FindLibraries();
            Open(report);
        }
    }

    static void Open(string report) { Application.Run(new Window(report)); }

    static void BringForward()
    {
        var window = FindWindow(null, Title);
        if (window == IntPtr.Zero) return;
        if (IsIconic(window)) ShowWindow(window, 9);
        SetForegroundWindow(window);
    }

    class Window : Form
    {
        readonly WebView2 view = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = Color.FromArgb(0x23, 0x40, 0xE8) };
        readonly string report;
        CoreWebView2Environment environment;
        FormWindowState before;
        Rectangle place;

        public Window(string report)
        {
            this.report = report;
            Text = report == null ? Title : Title + ": проверка";
            Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            BackColor = Color.FromArgb(0x23, 0x40, 0xE8);
            StartPosition = FormStartPosition.Manual;
            var screen = (report == null ? Screen.FromPoint(Cursor.Position) : Screen.PrimaryScreen).WorkingArea;
            float scale;
            using (var g = CreateGraphics()) scale = g.DpiX / 96f;
            var size = new Size(Math.Min((int)(1320 * scale), screen.Width * 94 / 100), Math.Min((int)(820 * scale), screen.Height * 94 / 100));
            Bounds = new Rectangle(screen.X + (screen.Width - size.Width) / 2, screen.Y + (screen.Height - size.Height) / 2, size.Width, size.Height);
            MinimumSize = new Size((int)(420 * scale), (int)(480 * scale));
            Controls.Add(view);
            Load += async delegate { try { await Begin(); } catch (Exception e) { Fail(e); } };
            if (report != null) Shown += delegate { SetWindowPos(Handle, new IntPtr(1), 0, 0, 0, 0, 0x13); };
        }

        protected override bool ShowWithoutActivation { get { return report != null; } }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            int blue = 0xE84023, white = 0xFFFFFF; // the title bar continues the studio wall (Windows 11)
            DwmSetWindowAttribute(Handle, 35, ref blue, 4);
            DwmSetWindowAttribute(Handle, 36, ref white, 4);
        }

        async Task Begin()
        {
            var data = report == null
                ? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Dvoynik")
                : Path.Combine(report, "profile");
            environment = await Browser.Start(data, "");
            await view.EnsureCoreWebView2Async(environment);
            var core = view.CoreWebView2;
            var s = core.Settings;
            s.AreDefaultContextMenusEnabled = s.AreDevToolsEnabled = s.AreBrowserAcceleratorKeysEnabled = false;
            s.IsStatusBarEnabled = s.IsZoomControlEnabled = s.IsPinchZoomEnabled = s.IsSwipeNavigationEnabled = false;
            s.IsGeneralAutofillEnabled = s.IsPasswordAutosaveEnabled = false;
            core.SetVirtualHostNameToFolderMapping(Host, Path.Combine(Browser.Root, "app"), CoreWebView2HostResourceAccessKind.DenyCors);

            // Nothing but the app's own files is ever loaded.
            core.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All, CoreWebView2WebResourceRequestSourceKinds.All);
            core.WebResourceRequested += (o, e) =>
            {
                if (!IsOwn(e.Request.Uri)) e.Response = environment.CreateWebResourceResponse(null, 403, "Blocked", "");
            };
            core.NavigationStarting += (o, e) => { if (!IsOwn(e.Uri)) e.Cancel = true; };
            core.NewWindowRequested += (o, e) => { e.Handled = true; };
            core.PermissionRequested += (o, e) =>
            {
                e.State = report == null && e.PermissionKind == CoreWebView2PermissionKind.Camera && IsOwn(e.Uri)
                    ? CoreWebView2PermissionState.Allow : CoreWebView2PermissionState.Deny;
            };
            core.ContainsFullScreenElementChanged += delegate { FillScreen(core.ContainsFullScreenElement); };
            core.ProcessFailed += (o, e) =>
            {
                if (e.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessExited || e.ProcessFailedKind == CoreWebView2ProcessFailedKind.RenderProcessUnresponsive) core.Reload();
                else if (e.ProcessFailedKind == CoreWebView2ProcessFailedKind.BrowserProcessExited) Fail(new Exception("BrowserProcessExited"));
            };
            if (report != null) core.WebMessageReceived += async (o, e) =>
            {
                File.WriteAllText(Path.Combine(report, "check.json"), e.WebMessageAsJson);
                using (var file = File.Create(Path.Combine(report, "check.png"))) await core.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, file);
                Close();
            };
            core.Navigate(Home + "index.html" + (report == null ? "" : "?check"));
        }

        static bool IsOwn(string address)
        {
            return address.StartsWith(Home, StringComparison.OrdinalIgnoreCase)
                || address.StartsWith("blob:" + Home, StringComparison.OrdinalIgnoreCase)
                || address.StartsWith("data:", StringComparison.OrdinalIgnoreCase);
        }

        void FillScreen(bool on)
        {
            if (on)
            {
                before = WindowState;
                place = before == FormWindowState.Normal ? Bounds : RestoreBounds;
                var screen = Screen.FromControl(this).Bounds;
                WindowState = FormWindowState.Normal; // a maximised window has to be let go first
                FormBorderStyle = FormBorderStyle.None;
                Bounds = screen;
            }
            else
            {
                FormBorderStyle = FormBorderStyle.Sizable;
                Bounds = place;
                WindowState = before;
            }
        }

        void Fail(Exception e)
        {
            if (report != null) File.WriteAllText(Path.Combine(report, "check.json"), e.ToString());
            else MessageBox.Show(this, e is WebView2RuntimeNotFoundException
                ? "В Windows нет компонента Microsoft Edge WebView2, а без него окно не откроется. Установите его с сайта Microsoft (поиск: «WebView2 Runtime») и запустите приложение снова."
                : "Приложение не запустилось.\n\n" + e.Message, Title, MessageBoxButtons.OK, MessageBoxIcon.Error);
            Close();
        }
    }

    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr window, int attribute, ref int value, int size);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindow(string kind, string title);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr window, int how);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, uint flags);
}
