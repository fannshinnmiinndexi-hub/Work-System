# Closes the terminal that ran `work`: attaches to that shell's console and types `exit` + Enter,
# so the shell ends normally (code 0) and Windows Terminal closes its tab. Only cmd and PowerShell.
param([Parameter(Mandatory = $true)][int]$ShellPid)
$ErrorActionPreference = 'Stop'
try { $name = (Get-Process -Id $ShellPid).ProcessName } catch { exit 0 }
if ($name -notin @('cmd', 'powershell', 'pwsh')) { exit 0 }
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class WorkCloseTerminal {
  [StructLayout(LayoutKind.Explicit, CharSet = CharSet.Unicode)]
  public struct INPUT_RECORD {
    [FieldOffset(0)] public ushort EventType;
    [FieldOffset(4)] public int KeyDown;
    [FieldOffset(8)] public ushort RepeatCount;
    [FieldOffset(10)] public ushort VirtualKeyCode;
    [FieldOffset(12)] public ushort VirtualScanCode;
    [FieldOffset(14)] public char UnicodeChar;
    [FieldOffset(16)] public uint ControlKeyState;
  }
  [DllImport("kernel32.dll")] static extern bool FreeConsole();
  [DllImport("kernel32.dll")] static extern bool AttachConsole(uint pid);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern IntPtr CreateFileW(string name, uint access, uint share, IntPtr sec, uint disposition, uint flags, IntPtr template);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
  static extern bool WriteConsoleInputW(IntPtr h, INPUT_RECORD[] records, uint count, out uint written);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern short VkKeyScanW(char c);
  [DllImport("user32.dll")] static extern uint MapVirtualKeyW(uint code, uint type);

  public static bool TypeExit(uint pid) {
    FreeConsole();
    if (!AttachConsole(pid)) return false;
    IntPtr input = CreateFileW("CONIN$", 0xC0000000, 3, IntPtr.Zero, 3, 0, IntPtr.Zero);
    if (input == new IntPtr(-1)) { FreeConsole(); return false; }
    // Escape first clears anything half typed at the prompt.
    string keys = "\u001bexit\r";
    var records = new INPUT_RECORD[keys.Length * 2];
    for (int i = 0; i < keys.Length; i++) {
      char c = keys[i];
      ushort vk = c == '\u001b' ? (ushort)0x1B : c == '\r' ? (ushort)0x0D : (ushort)(VkKeyScanW(c) & 0xFF);
      for (int up = 0; up < 2; up++) {
        records[i * 2 + up] = new INPUT_RECORD { EventType = 1, KeyDown = up == 0 ? 1 : 0, RepeatCount = 1,
          VirtualKeyCode = vk, VirtualScanCode = (ushort)MapVirtualKeyW(vk, 0), UnicodeChar = c };
      }
    }
    uint written;
    bool ok = WriteConsoleInputW(input, records, (uint)records.Length, out written);
    CloseHandle(input);
    FreeConsole();
    return ok;
  }
}
'@
if ([WorkCloseTerminal]::TypeExit([uint32]$ShellPid)) { exit 0 } else { exit 1 }
