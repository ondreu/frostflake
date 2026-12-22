param([int]$Runs, [string[]]$Setups)
Add-Type -ReferencedAssemblies System.Drawing,System.Core -IgnoreWarnings -WarningAction SilentlyContinue -TypeDefinition @'
using System; using System.Drawing; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class Probe {
  [DllImport("ntdll.dll")] static extern int NtSetSystemInformation(int c, ref int v, int l);
  [DllImport("advapi32.dll")] static extern bool OpenProcessToken(IntPtr p, uint a, out IntPtr t);
  [DllImport("advapi32.dll", CharSet=CharSet.Unicode)] static extern bool LookupPrivilegeValue(string s, string n, out long l);
  [StructLayout(LayoutKind.Sequential, Pack=4)] struct TP { public int n; public long luid; public int attr; }
  [DllImport("advapi32.dll")] static extern bool AdjustTokenPrivileges(IntPtr t, bool d, ref TP n, int l, IntPtr p, IntPtr r);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  public static int Purge() {
    IntPtr t; OpenProcessToken(GetCurrentProcess(), 0x28, out t); long l; LookupPrivilegeValue(null, "SeProfileSingleProcessPrivilege", out l);
    TP tp; tp.n = 1; tp.luid = l; tp.attr = 2; AdjustTokenPrivileges(t, false, ref tp, 0, IntPtr.Zero, IntPtr.Zero);
    int c = 3; NtSetSystemInformation(80, ref c, 4); c = 4; return NtSetSystemInformation(80, ref c, 4);
  }
  [StructLayout(LayoutKind.Sequential)] public struct R { public int l, t, r, b; }
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out R r);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int w, int t, uint flags);
  public static void Top(IntPtr h) { SetWindowPos(h, new IntPtr(-1), 0, 0, 0, 0, 0x53); }
  // The top line of the first button, in the welcome screen's fixed place.
  public static bool Button(IntPtr h, string save) {
    R r; GetWindowRect(h, out r); int w = r.r - r.l, x = r.b - r.t; if (w < 100 || x < 100) return false;
    using (var b = new Bitmap(w, x)) { using (var g = Graphics.FromImage(b)) g.CopyFromScreen(r.l, r.t, 0, 0, b.Size);
      if (!string.IsNullOrEmpty(save)) b.Save(save); int hits = 0;
      for (int j = 200; j < x - 10; j += 10) for (int i = w / 2 - 150; i < w / 2 + 150; i += 10) { var c = b.GetPixel(i, j); if (Math.Abs(c.R - 214) < 6 && Math.Abs(c.G - 238) < 6 && Math.Abs(c.B - 244) < 6) hits++; }
      return hits > 60; }
  }
}
'@
$dir = "$env:LOCALAPPDATA\Frostflake"; $all = @{}
foreach ($s in $Setups) {
  $label, $file = $s.Split('=', 2)
  Start-Process -Wait $file '/S'; Start-Sleep 3
  $exe = Get-ChildItem $dir -Filter '*.exe' | Where-Object Name -ne 'uninstall.exe' | Select-Object -First 1
  $size = (Get-ChildItem $dir -Recurse -File | Measure-Object Length -Sum).Sum
  $rows = @()
  for ($i = 0; $i -le $Runs; $i++) {
    $purge = [Probe]::Purge(); Start-Sleep 1
    $sw = [Diagnostics.Stopwatch]::StartNew(); $p = Start-Process $exe.FullName -PassThru; $win = $null; $ready = $null
    while ($sw.Elapsed.TotalSeconds -lt 20) {
      $p.Refresh(); if ($p.MainWindowHandle -ne 0) { if (-not $win) { $win = [int]$sw.ElapsedMilliseconds; [Probe]::Top($p.MainWindowHandle) }
        if ([Probe]::Button($p.MainWindowHandle, $null)) { $ready = [int]$sw.ElapsedMilliseconds; break } }
      Start-Sleep -Milliseconds 10 }
    if ($i -eq 1 -or -not $ready) { [void][Probe]::Button($p.MainWindowHandle, "$PWD\shots\windows-$label-$i.png") }
    [void]$p.CloseMainWindow(); if (-not $p.WaitForExit(8000)) { "killed"; Stop-Process -Id $p.Id -Force }; Start-Sleep 2
    "$i $label window=$win content=$ready purge=$purge"; if ($i -gt 0 -and $ready) { $rows += $ready }
  }
  $sorted = $rows | Sort-Object; "RESULT windows ${label}: content median $($sorted[[int][Math]::Floor($sorted.Count/2)])ms min $($sorted[0]) max $($sorted[-1]) n=$($sorted.Count), installed $size bytes"
  Start-Process -Wait "$dir\uninstall.exe" '/S'; Start-Sleep 5
}
