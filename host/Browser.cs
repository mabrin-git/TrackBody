// What the app window and the test window have in common: where the libraries
// live and how the browser engine is started.
using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using Microsoft.Web.WebView2.Core;

static class Browser
{
    // The fast graphics card, and no pause while another window covers this one:
    // people record it with OBS.
    const string Switches = "--force_high_performance_gpu --disable-backgrounding-occluded-windows --disable-renderer-backgrounding"
        + " --disable-features=CalculateNativeWinOcclusion --autoplay-policy=no-user-gesture-required";

    public static readonly string Root = FindRoot();
    static string Bin { get { return Path.Combine(Root, "bin"); } }

    static string FindRoot()
    {
        var folder = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location);
        for (var d = folder; d != null; d = Path.GetDirectoryName(d))
            if (File.Exists(Path.Combine(d, "bin", "Microsoft.Web.WebView2.Core.dll"))) return d;
        return folder;
    }

    // Call before anything that mentions WebView2 is compiled.
    public static void FindLibraries()
    {
        AppDomain.CurrentDomain.AssemblyResolve += delegate(object sender, ResolveEventArgs e)
        {
            var file = Path.Combine(Bin, new AssemblyName(e.Name).Name + ".dll");
            // Windows marks what comes out of a downloaded archive as being from the
            // internet, and LoadFrom refuses that. These libraries are the app's own.
            return File.Exists(file) ? Assembly.UnsafeLoadFrom(file) : null;
        };
    }

    public static async Task<CoreWebView2Environment> Start(string dataFolder, string more)
    {
        CoreWebView2Environment.SetLoaderDllFolderPath(Bin);
        var options = new CoreWebView2EnvironmentOptions(Switches + " " + more, "ru");
        var environment = await CoreWebView2Environment.CreateAsync(null, dataFolder, options);
        environment.ProcessInfosChanged += delegate { KeepUpToSpeed(environment); };
        return environment;
    }

    // Windows moves programs that are not in front to its slow, thrifty cores.
    // Tracking must not stumble when the person clicks on another window, so the
    // engine's own processes ask to be left at full speed.
    static void KeepUpToSpeed(CoreWebView2Environment environment)
    {
        foreach (var info in environment.GetProcessInfos())
        {
            try
            {
                using (var process = Process.GetProcessById(info.ProcessId))
                {
                    var state = new Throttling { Version = 1, ControlMask = 1, StateMask = 0 };
                    SetProcessInformation(process.Handle, 4, ref state, Marshal.SizeOf(state));
                }
            }
            catch (Exception) { /* it has just ended */ }
        }
    }

    struct Throttling { public uint Version, ControlMask, StateMask; }

    [DllImport("kernel32.dll")]
    static extern bool SetProcessInformation(IntPtr process, int kind, ref Throttling state, int size);
}
