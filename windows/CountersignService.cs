// Windows service host for server.js. install.ps1 compiles it with the C# compiler that
// ships with Windows (.NET Framework 4), so nothing is downloaded to run Node as a service.
//
//   CountersignService.exe <node.exe> <server.js> <config dir>            (as a service)
//   CountersignService.exe <node.exe> <server.js> <config dir> --console  (in this window)
//
// <config dir> holds service.env (KEY=VALUE lines, readable by the service and admins only)
// and receives logs\service.log. Node is restarted 5 seconds after any exit until the
// service stops. Windows has no SIGTERM, so a stop closes Node's stdin, which server.js
// takes as the request to finish in-flight work and exit; Node is ended only if it has not
// exited after the grace period.
using System;
using System.Diagnostics;
using System.IO;
using System.ServiceProcess;
using System.Threading;

class CountersignService : ServiceBase
{
    const long MaxLogBytes = 5L * 1024 * 1024;
    const int GraceMs = 8000;
    readonly string node, script, configDir, logFile;
    readonly object logLock = new object();
    // guards stopping and child together, so a stop cannot fall between a check and a launch
    readonly object gate = new object();
    Process child;
    Thread runner;
    volatile bool stopping;

    CountersignService(string node, string script, string configDir)
    {
        ServiceName = "Countersign";
        CanStop = true;
        CanShutdown = true;
        this.node = node;
        this.script = script;
        this.configDir = configDir;
        logFile = Path.Combine(configDir, "logs", "service.log");
    }

    protected override void OnStart(string[] args)
    {
        runner = new Thread(Supervise) { IsBackground = true };
        runner.Start();
    }

    protected override void OnStop() { RequestAdditionalTime(GraceMs + 5000); Shutdown(); }
    protected override void OnShutdown() { Shutdown(); }

    void Shutdown()
    {
        Process p;
        lock (gate) { stopping = true; p = child; }
        Stop(p);
        Log("service stopped");
    }

    void Stop(Process p)
    {
        if (p == null) return;
        try
        {
            if (p.HasExited) return;
            try { p.StandardInput.Close(); } catch (Exception e) { Log("stop: " + e.Message); }
            if (p.WaitForExit(GraceMs)) { Log("node stopped"); return; }
            Log("node did not stop within " + (GraceMs / 1000) + " s, ending it");
            p.Kill();
            p.WaitForExit(5000);
        }
        catch (Exception e) { Log("stop: " + e.Message); }
    }

    void Supervise()
    {
        while (true)
        {
            Process p = null;
            lock (gate)
            {
                if (stopping) return;
                try { p = Launch(); }
                catch (Exception e) { Log("start failed: " + e.Message); }
                child = p;
            }
            if (p != null)
            {
                p.WaitForExit();
                if (stopping) return;
                Log("node exited with code " + p.ExitCode + ", restarting in 5 s");
            }
            for (int i = 0; i < 50 && !stopping; i++) Thread.Sleep(100);
        }
    }

    Process Launch()
    {
        var psi = new ProcessStartInfo(node, Quote(script))
        {
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            // Node writes UTF-8; the default would decode it with the console code page
            StandardOutputEncoding = System.Text.Encoding.UTF8,
            StandardErrorEncoding = System.Text.Encoding.UTF8,
            WorkingDirectory = Path.GetDirectoryName(script),
        };
        string env = Path.Combine(configDir, "service.env");
        foreach (string raw in File.ReadAllLines(env))
        {
            string line = raw.Trim();
            if (line.Length == 0 || line.StartsWith("#")) continue;
            int eq = line.IndexOf('=');
            if (eq < 1) continue;
            psi.EnvironmentVariables[line.Substring(0, eq).Trim()] = line.Substring(eq + 1).Trim();
        }
        psi.EnvironmentVariables["COUNTERSIGN_STOP_ON_STDIN"] = "1";
        var p = new Process { StartInfo = psi };
        p.OutputDataReceived += (s, e) => { if (e.Data != null) Log(e.Data); };
        p.ErrorDataReceived += (s, e) => { if (e.Data != null) Log(e.Data); };
        p.Start();
        p.BeginOutputReadLine();
        p.BeginErrorReadLine();
        Log("node started, pid " + p.Id);
        return p;
    }

    static string Quote(string s) { return "\"" + s.Replace("\"", "\\\"") + "\""; }

    void Log(string line)
    {
        lock (logLock)
        {
            try
            {
                Directory.CreateDirectory(Path.GetDirectoryName(logFile));
                var info = new FileInfo(logFile);
                if (info.Exists && info.Length > MaxLogBytes)
                {
                    File.Copy(logFile, logFile + ".1", true);
                    File.Delete(logFile);
                }
                File.AppendAllText(logFile, DateTime.UtcNow.ToString("yyyy-MM-ddTHH:mm:ssZ") + " " + line + Environment.NewLine);
            }
            catch { }
            if (Environment.UserInteractive) Console.WriteLine(line);
        }
    }

    static int Main(string[] args)
    {
        if (args.Length < 3)
        {
            Console.Error.WriteLine("usage: CountersignService.exe <node.exe> <server.js> <config dir> [--console]");
            return 2;
        }
        var svc = new CountersignService(args[0], args[1], args[2]);
        if (args.Length > 3 && args[3] == "--console")
        {
            svc.OnStart(null);
            Console.WriteLine("Running in this window. Press Enter to stop.");
            Console.ReadLine();
            svc.Shutdown();
            return 0;
        }
        ServiceBase.Run(svc);
        return 0;
    }
}
