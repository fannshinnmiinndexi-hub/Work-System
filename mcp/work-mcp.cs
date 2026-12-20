using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

internal static class WorkMcp
{
    private const string NotInWork = "This agent is not running in a Work terminal, so the Work browser is not available. Start the agent from a terminal inside Work.";
    private const string ComputerNotInWork = "This agent is not running in a Work terminal, so computer use through Work is not available. Start the agent from a terminal inside Work.";
    // `--computer`: the work-computer tools on the same pipe, instead of the browser's.
    private static bool computer;
    // `--minibrowser`: MiniBrowser for an agent outside Work (RunMini below).
    private static bool mini;
    private static readonly UTF8Encoding Utf8 = new UTF8Encoding(false);
    private static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    private static readonly byte[] Eof = Utf8.GetBytes("{\"jsonrpc\":\"2.0\",\"method\":\"notifications/work-mcp-stdin-closed\"}\n");

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct ProcessEntry
    {
        public uint size, usage, pid;
        public UIntPtr defaultHeap;
        public uint module, threads, parent;
        public int priority;
        public uint flags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)]
        public string executable;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool Process32First(IntPtr snapshot, ref ProcessEntry entry);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool Process32Next(IntPtr snapshot, ref ProcessEntry entry);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr handle);

    // `agent`: the program file of the parent, the agent that started this relay.
    private static List<uint> Ancestors(out string agent)
    {
        agent = null;
        var result = new List<uint>();
        IntPtr snapshot = CreateToolhelp32Snapshot(2, 0); // TH32CS_SNAPPROCESS
        if (snapshot == new IntPtr(-1)) return result;
        var parents = new Dictionary<uint, uint>();
        var names = new Dictionary<uint, string>();
        try
        {
            var entry = new ProcessEntry { size = (uint)Marshal.SizeOf(typeof(ProcessEntry)) };
            if (Process32First(snapshot, ref entry))
                do { parents[entry.pid] = entry.parent; names[entry.pid] = entry.executable; } while (Process32Next(snapshot, ref entry));
        }
        finally { CloseHandle(snapshot); }
        uint pid;
        using (var self = Process.GetCurrentProcess()) { pid = (uint)self.Id; }
        var seen = new HashSet<uint> { pid };
        while (result.Count < 40 && parents.TryGetValue(pid, out pid) && pid != 0 && seen.Add(pid))
            result.Add(pid);
        if (result.Count > 0 && names.TryGetValue(result[0], out agent) && agent != null && agent.Length > 260) agent = null;
        return result;
    }

    private static string PipeName(string fixture)
    {
        string home = Environment.GetEnvironmentVariable("USERPROFILE");
        if (String.IsNullOrEmpty(home)) home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
        string key = home.ToLowerInvariant() + (fixture == null ? "" : "\0" + fixture.ToLowerInvariant());
        using (var hash = SHA256.Create())
            return "mdfx-work-mcp-" + BitConverter.ToString(hash.ComputeHash(Utf8.GetBytes(key)), 0, 8).Replace("-", "").ToLowerInvariant();
    }

    private static NamedPipeClientStream Connect()
    {
        NamedPipeClientStream pipe = null;
        try
        {
            string fixture = Environment.GetEnvironmentVariable("WORK_USER_DATA");
            fixture = String.IsNullOrEmpty(fixture) ? null : Path.GetFullPath(fixture);
            string token = Environment.GetEnvironmentVariable("WORKSPACE_BROWSER_TOKEN");
            // Outside Work's terminals (the Claude app): only work_session, which Work lets through if the user turned it on.
            bool outside = mini || String.IsNullOrEmpty(token);
            if (outside && computer) return null;
            string window = Environment.GetEnvironmentVariable("WORKSPACE_WINDOW_ID");
            uint windowId;
            if (!UInt32.TryParse(window, NumberStyles.None, CultureInfo.InvariantCulture, out windowId)) window = null;
            pipe = new NamedPipeClientStream(".", PipeName(fixture), PipeDirection.InOut, PipeOptions.Asynchronous,
                                             System.Security.Principal.TokenImpersonationLevel.Identification);
            var timer = Stopwatch.StartNew();
            pipe.Connect(outside ? 500 : 3000); // outside, Work often isn't running: don't hold the session up
            string agent;
            var greeting = new Dictionary<string, object> { { "v", 1 }, { "token", token }, { "pids", Ancestors(out agent) }, { "window", window } };
            if (outside) { greeting.Remove("token"); greeting["window"] = null; greeting["outside"] = true; }
            if (computer) greeting["tools"] = "computer";
            if (mini) greeting["tools"] = "minibrowser";
            if (agent != null) greeting["agent"] = agent;
            byte[] hello = Utf8.GetBytes(Json.Serialize(greeting) + "\n");
            var write = pipe.WriteAsync(hello, 0, hello.Length);
            if (!write.Wait(Math.Max(1, 3000 - (int)timer.ElapsedMilliseconds))) throw new TimeoutException();
            // Read exactly the acknowledgement; do not consume any JSON-RPC bytes.
            var one = new byte[1];
            foreach (char expected in "OK\n")
            {
                var read = pipe.ReadAsync(one, 0, one.Length);
                if (!read.Wait(Math.Max(1, 3000 - (int)timer.ElapsedMilliseconds)) ||
                    read.Result != 1 || one[0] != expected) throw new IOException("Work rejected the handshake.");
            }
            return pipe;
        }
        catch (Exception)
        {
            if (pipe != null) pipe.Dispose();
            return null;
        }
    }

    [DllImport("kernel32.dll")]
    private static extern IntPtr GetStdHandle(int which);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern unsafe bool WriteFile(IntPtr file, byte* bytes, int count, out int written, IntPtr overlapped);

    // An agent that reads slowly can have a full pipe: WriteFile then succeeds with nothing written,
    // which Console's own stream ignores, so 80 KB of a screenshot went missing (3.3.7).
    private static unsafe bool WriteAll(IntPtr file, byte[] bytes, int count)
    {
        fixed (byte* start = bytes)
        {
            int sent = 0;
            while (sent < count)
            {
                int written;
                if (!WriteFile(file, start + sent, count - sent, out written, IntPtr.Zero)) return false; // the agent is gone
                if (written == 0) Thread.Sleep(1);
                sent += written;
            }
        }
        return true;
    }

    private static void Relay(NamedPipeClientStream pipe)
    {
        var input = new Thread(() =>
        {
            try
            {
                var stdin = Console.OpenStandardInput();
                var bytes = new byte[65536];
                int count;
                byte last = 10;
                while ((count = stdin.Read(bytes, 0, bytes.Length)) > 0)
                {
                    pipe.Write(bytes, 0, count);
                    last = bytes[count - 1];
                }
                if (last != 10) pipe.WriteByte(10);
                pipe.Write(Eof, 0, Eof.Length);
                pipe.Flush();
            }
            catch (IOException) { }
            catch (ObjectDisposedException) { }
        });
        input.IsBackground = true;
        input.Start();
        try
        {
            IntPtr stdout = GetStdHandle(-11); // STD_OUTPUT_HANDLE
            var bytes = new byte[81920];
            int count;
            while ((count = pipe.Read(bytes, 0, bytes.Length)) > 0) if (!WriteAll(stdout, bytes, count)) break;
        }
        catch (IOException) { }
    }

    // MiniBrowser's tools. A session may start before MiniBrowser, and outlive it: the tools are listed from
    // this program itself (compile-mcp.cjs puts them in), and each call connects if it has to, starting
    // MiniBrowser when it isn't running.
    private static readonly object MiniLock = new object();
    private static readonly HashSet<string> Waiting = new HashSet<string>(); // ids of calls on their way
    private static NamedPipeClientStream miniPipe;
    private static Thread miniReader;

    private static void Say(string line)
    {
        byte[] bytes = Utf8.GetBytes(line + "\n");
        lock (MiniLock) WriteAll(GetStdHandle(-11), bytes, bytes.Length);
    }
    private static void Fail(string id, string why)
    {
        Say("{\"jsonrpc\":\"2.0\",\"id\":" + id + ",\"result\":" + Json.Serialize(new { content = new[] { new { type = "text", text = why } }, isError = true }) + "}");
    }

    private static bool StartMini()
    {
        string program = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "Mini Browser.exe");
        if (!File.Exists(program)) return false;
        // Started as the shell does, so it holds none of this relay's pipes, and without what Claude's app set for its own.
        Environment.SetEnvironmentVariable("ELECTRON_RUN_AS_NODE", null);
        Environment.SetEnvironmentVariable("ELECTRON_NO_ATTACH_CONSOLE", "1");
        try { using (Process.Start(new ProcessStartInfo(program, "--agent") { UseShellExecute = true, WorkingDirectory = AppDomain.CurrentDomain.BaseDirectory })) { } }
        catch (System.ComponentModel.Win32Exception) { return false; }
        return true;
    }

    private static bool ConnectMini()
    {
        if (miniPipe != null) return true;
        var pipe = Connect();
        if (pipe == null && StartMini())
            for (var timer = Stopwatch.StartNew(); pipe == null && timer.ElapsedMilliseconds < 25000; Thread.Sleep(200)) pipe = Connect();
        if (pipe == null) return false;
        miniPipe = pipe;
        miniReader = new Thread(() =>
        {
            try
            {
                var reader = new StreamReader(pipe, Utf8);
                string line;
                while ((line = reader.ReadLine()) != null)
                {
                    lock (Waiting) Waiting.RemoveWhere(id => line.StartsWith("{\"jsonrpc\":\"2.0\",\"id\":" + id + ",", StringComparison.Ordinal));
                    Say(line);
                }
            }
            catch (IOException) { }
            catch (ObjectDisposedException) { }
            List<string> lost;
            lock (Waiting)
            {
                if (miniPipe == pipe) miniPipe = null;
                lost = new List<string>(Waiting);
                Waiting.Clear();
            }
            foreach (string id in lost) Fail(id, "MiniBrowser closed. The action may or may not have been done; its tabs are gone. Call again to start over.");
        });
        miniReader.IsBackground = true;
        miniReader.Start();
        return true;
    }

    private static void RunMini()
    {
        Json.MaxJsonLength = Int32.MaxValue;
        Dictionary<string, object> own;
        using (var reader = new StreamReader(typeof(WorkMcp).Assembly.GetManifestResourceStream("minibrowser.json"), Utf8))
            own = Json.Deserialize<Dictionary<string, object>>(reader.ReadToEnd());
        var input = new StreamReader(Console.OpenStandardInput(), Utf8);
        string line;
        while ((line = input.ReadLine()) != null)
        {
            if (String.IsNullOrWhiteSpace(line)) continue;
            Dictionary<string, object> request = null;
            try { request = Json.DeserializeObject(line) as Dictionary<string, object>; }
            catch (ArgumentException) { }
            catch (InvalidOperationException) { }
            object raw, method;
            if (request == null) { Say("{\"jsonrpc\":\"2.0\",\"id\":null,\"error\":{\"code\":-32700,\"message\":\"Parse error\"}}"); continue; }
            if (!request.TryGetValue("id", out raw)) continue; // a notification
            string id = Json.Serialize(raw);
            request.TryGetValue("method", out method);
            if (method as string != "tools/call")
            {
                object result = null;
                if (method as string == "initialize")
                {
                    object given, version;
                    var parameters = request.TryGetValue("params", out given) ? given as Dictionary<string, object> : null;
                    result = new {
                        protocolVersion = parameters != null && parameters.TryGetValue("protocolVersion", out version) && version is string ? (string)version : "2025-06-18",
                        capabilities = new { tools = new { } }, serverInfo = new { name = "minibrowser", version = "1.0.0" }, instructions = own["instructions"]
                    };
                }
                else if (method as string == "tools/list") result = new { tools = own["tools"] };
                else if (method as string == "ping") result = new { };
                Say(result == null ? "{\"jsonrpc\":\"2.0\",\"id\":" + id + ",\"error\":{\"code\":-32601,\"message\":\"Method not found\"}}"
                    : "{\"jsonrpc\":\"2.0\",\"id\":" + id + ",\"result\":" + Json.Serialize(result) + "}");
                continue;
            }
            NamedPipeClientStream pipe = null;
            if (ConnectMini()) lock (Waiting) { pipe = miniPipe; if (pipe != null) Waiting.Add(id); }
            if (pipe == null) { Fail(id, "MiniBrowser could not be started or reached. Ask the user to open it, then try again."); continue; }
            byte[] bytes = Utf8.GetBytes(line + "\n");
            try { pipe.Write(bytes, 0, bytes.Length); pipe.Flush(); }
            catch (IOException) { pipe.Dispose(); } // the reader answers for it
            catch (ObjectDisposedException) { }
        }
        // The agent is done: MiniBrowser sends what is still on its way, then closes.
        var last = miniPipe;
        if (last == null) return;
        try { last.Write(Eof, 0, Eof.Length); last.Flush(); }
        catch (IOException) { }
        catch (ObjectDisposedException) { }
        miniReader.Join();
    }

    private static object Fallback(Dictionary<string, object> request, object id, string method)
    {
        object result;
        switch (method)
        {
            case "initialize":
                object raw, version;
                var parameters = request.TryGetValue("params", out raw) ? raw as Dictionary<string, object> : null;
                result = new {
                    protocolVersion = parameters != null && parameters.TryGetValue("protocolVersion", out version) && version is string ? (string)version : "2025-06-18",
                    capabilities = new { tools = new { } },
                    serverInfo = new { name = computer ? "work-computer" : "work-browser", version = "1.0.0" },
                    instructions = "Work isn't running or could not be reached."
                };
                break;
            case "tools/list": result = new { tools = new object[0] }; break;
            case "tools/call": result = new { content = new[] { new { type = "text", text = computer ? ComputerNotInWork : NotInWork } }, isError = true }; break;
            case "ping": result = new { }; break;
            default: return new { jsonrpc = "2.0", id = id, error = new { code = -32601, message = "Method not found: " + method } };
        }
        return new { jsonrpc = "2.0", id = id, result = result };
    }

    private static void Main(string[] args)
    {
        if (args.Length == 2 && args[0] == "--terminal-alert")
        {
            string message = args[1] == "permission" ? "Approval requested" : args[1] == "reply" ? "Reply ready" : null;
            if (message != null && !String.IsNullOrEmpty(Environment.GetEnvironmentVariable("WORKSPACE_BROWSER_TOKEN")))
                Console.WriteLine(Json.Serialize(new { terminalSequence = "\u001b]9;" + message + "\a" }));
            return;
        }
        computer = args.Length == 1 && args[0] == "--computer";
        mini = args.Length == 1 && args[0] == "--minibrowser";
        if (mini) { RunMini(); return; }
        using (var pipe = Connect())
        {
            if (pipe != null) { Relay(pipe); return; }
        }
        Console.InputEncoding = Utf8;
        Console.OutputEncoding = Utf8;
        string line;
        while ((line = Console.ReadLine()) != null)
        {
            if (String.IsNullOrWhiteSpace(line)) continue;
            object response;
            try
            {
                var request = Json.Deserialize<Dictionary<string, object>>(line);
                object id, method;
                if (request == null || !request.TryGetValue("id", out id)) continue;
                request.TryGetValue("method", out method);
                response = Fallback(request, id, method as string);
            }
            catch (ArgumentException)
            {
                response = new { jsonrpc = "2.0", id = (object)null, error = new { code = -32700, message = "Parse error" } };
            }
            catch (InvalidOperationException)
            {
                response = new { jsonrpc = "2.0", id = (object)null, error = new { code = -32700, message = "Parse error" } };
            }
            Console.WriteLine(Json.Serialize(response));
        }
    }
}
