// The `work-remote` and `work-r` commands, and `chat`: one program, copied under each name in the
// install folder, which setup puts on PATH (see Main). Starts Work in the terminal's folder (Work
// Remote's screen, or Chat, by its name), with the terminal's process ID, then exits at once. Work closes that terminal once its window shows, as
// it does for `work` (Work's own terminals stay). A batch file could not do this: from PowerShell
// it runs in a cmd of its own, which hides the terminal.
using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;

static class WorkRemoteLauncher
{
    [StructLayout(LayoutKind.Sequential)]
    struct ProcessBasicInformation
    {
        public IntPtr ExitStatus, PebBaseAddress, AffinityMask, BasePriority, UniqueProcessId, InheritedFromUniqueProcessId;
    }

    [DllImport("ntdll.dll")]
    static extern int NtQueryInformationProcess(IntPtr process, int infoClass, ref ProcessBasicInformation info, int size, out int length);

    // The process that ran this command: the terminal's shell.
    static int ParentId()
    {
        var info = new ProcessBasicInformation();
        int length;
        using (var self = Process.GetCurrentProcess())
            return NtQueryInformationProcess(self.Handle, 0, ref info, Marshal.SizeOf(info), out length) == 0
                ? info.InheritedFromUniqueProcessId.ToInt32() : 0;
    }

    static int Main()
    {
        // Work.exe in the full Work System; "Work Remote.exe" in the Work Remote app (scripts/remote-installer.cjs),
        // which has no Work.exe and no `chat`.
        string program = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "Work.exe");
        if (!File.Exists(program)) program = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "Work Remote.exe");
        if (!File.Exists(program))
        {
            Console.Error.WriteLine("Work is not installed next to this command: " + program);
            return 1;
        }
        // One program under several names (scripts/installer.cjs): `work-remote` / `work-r` open Work
        // with Work Remote's screen; `chat` opens Chat, which is local only (no `chat-r` since 2.6.20).
        string name = Path.GetFileNameWithoutExtension(Process.GetCurrentProcess().MainModule.FileName).ToLowerInvariant();
        bool chat = name.StartsWith("chat");
        string args = chat ? "--chat" : "--remote";
        Console.WriteLine(chat ? "Opening Work Chat..." : "Opening Work Remote...");
        var start = new ProcessStartInfo(program, args) { UseShellExecute = false };
        // Work is a window, not a console program: keep it off this terminal. It reads the
        // terminal's process ID as it does when `work` relaunches itself (src/app/main.cjs).
        start.EnvironmentVariables["ELECTRON_NO_ATTACH_CONSOLE"] = "1";
        start.EnvironmentVariables["WORK_LAUNCHER_PID"] = ParentId().ToString();
        Process.Start(start).Dispose();
        return 0;
    }
}
