param(
    [Parameter(Mandatory = $true)][string]$IconPath,
    [Parameter(Mandatory = $true)][string]$Line1,
    [string]$Line2 = "",
    [string]$ColorHex = "#059669",
    [string]$AppId = "",
    [string]$DisplayName = "",
    [int]$TargetPid = 0
)

$ErrorActionPreference = "Stop"

Add-Type -AssemblyName System.Drawing

function New-RoundedRectPath {
    param([float]$X, [float]$Y, [float]$W, [float]$H, [float]$R)
    $path = New-Object System.Drawing.Drawing2D.GraphicsPath
    $d = $R * 2.0
    $path.AddArc($X, $Y, $d, $d, 180, 90)
    $path.AddArc($X + $W - $d, $Y, $d, $d, 270, 90)
    $path.AddArc($X + $W - $d, $Y + $H - $d, $d, $d, 0, 90)
    $path.AddArc($X, $Y + $H - $d, $d, $d, 90, 90)
    $path.CloseFigure()
    return $path
}

function Render-BadgeBitmap {
    param([int]$Size, [string]$L1, [string]$L2, [System.Drawing.Color]$BgColor)
    $bmp = New-Object System.Drawing.Bitmap($Size, $Size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.TextRenderingHint = [System.Drawing.Text.TextRenderingHint]::AntiAliasGridFit
    $g.Clear([System.Drawing.Color]::Transparent)

    $pad = [Math]::Max(1.0, $Size * 0.04)
    $w = $Size - ($pad * 2.0)
    $h = $Size - ($pad * 2.0)
    $radius = $Size * 0.22

    $path = New-RoundedRectPath -X $pad -Y $pad -W $w -H $h -R $radius
    $brush = New-Object System.Drawing.SolidBrush($BgColor)
    $g.FillPath($brush, $path)

    # Subtle top highlight + inner border for crisp GoLogin-style tile depth
    $borderColor = [System.Drawing.Color]::FromArgb(48, 255, 255, 255)
    $pen = New-Object System.Drawing.Pen($borderColor, [Math]::Max(1.0, $Size / 48.0))
    $g.DrawPath($pen, $path)

    $textBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::White)
    $shadowBrush = New-Object System.Drawing.SolidBrush([System.Drawing.Color]::FromArgb(75, 0, 0, 0))
    $sf = New-Object System.Drawing.StringFormat
    $sf.Alignment = [System.Drawing.StringAlignment]::Center
    $sf.LineAlignment = [System.Drawing.StringAlignment]::Center
    $sf.FormatFlags = [System.Drawing.StringFormatFlags]::NoWrap -bor [System.Drawing.StringFormatFlags]::NoClip

    $hasTwo = -not [string]::IsNullOrWhiteSpace($L2)
    $maxLen = [Math]::Max($L1.Length, $L2.Length)
    if ($hasTwo) {
        $fontRatio = if ($maxLen -le 2) { 0.34 } elseif ($maxLen -eq 3) { 0.29 } elseif ($maxLen -eq 4) { 0.24 } else { 0.20 }
    } else {
        $fontRatio = if ($maxLen -le 2) { 0.42 } elseif ($maxLen -eq 3) { 0.32 } else { 0.25 }
    }
    $fontSize = [Math]::Max(6.0, $Size * $fontRatio)
    $font = New-Object System.Drawing.Font("Segoe UI", [float]$fontSize, [System.Drawing.FontStyle]::Bold, [System.Drawing.GraphicsUnit]::Pixel)

    $shadowOffset = [Math]::Max(0.5, $Size / 48.0)
    if ($hasTwo) {
        $centerX = $Size / 2.0
        $y1 = $Size * 0.32
        $y2 = $Size * 0.68
        $r1 = New-Object System.Drawing.RectangleF(0, ($y1 - $Size * 0.24), $Size, ($Size * 0.48))
        $r2 = New-Object System.Drawing.RectangleF(0, ($y2 - $Size * 0.24), $Size, ($Size * 0.48))
        $r1s = New-Object System.Drawing.RectangleF($shadowOffset, ($y1 - $Size * 0.24 + $shadowOffset), $Size, ($Size * 0.48))
        $r2s = New-Object System.Drawing.RectangleF($shadowOffset, ($y2 - $Size * 0.24 + $shadowOffset), $Size, ($Size * 0.48))
        $g.DrawString($L1, $font, $shadowBrush, $r1s, $sf)
        $g.DrawString($L2, $font, $shadowBrush, $r2s, $sf)
        $g.DrawString($L1, $font, $textBrush, $r1, $sf)
        $g.DrawString($L2, $font, $textBrush, $r2, $sf)
    } else {
        $r1 = New-Object System.Drawing.RectangleF(0, 0, $Size, $Size)
        $r1s = New-Object System.Drawing.RectangleF($shadowOffset, $shadowOffset, $Size, $Size)
        $g.DrawString($L1, $font, $shadowBrush, $r1s, $sf)
        $g.DrawString($L1, $font, $textBrush, $r1, $sf)
    }

    $font.Dispose()
    $sf.Dispose()
    $shadowBrush.Dispose()
    $textBrush.Dispose()
    $pen.Dispose()
    $brush.Dispose()
    $path.Dispose()
    $g.Dispose()
    return $bmp
}

function Write-MultiSizeIco {
    param([string]$OutPath, [string]$L1, [string]$L2, [System.Drawing.Color]$BgColor)
    $dir = Split-Path -Parent $OutPath
    if ($dir -and -not (Test-Path $dir)) {
        New-Item -ItemType Directory -Path $dir -Force | Out-Null
    }

    $sizes = @(16, 32, 48, 64)
    $pngBlobs = @()
    foreach ($sz in $sizes) {
        $bmp = Render-BadgeBitmap -Size $sz -L1 $L1 -L2 $L2 -BgColor $BgColor
        $ms = New-Object System.IO.MemoryStream
        $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
        $pngBlobs += ,$ms.ToArray()
        $ms.Dispose()
        $bmp.Dispose()
    }

    $fs = [System.IO.File]::Open($OutPath, [System.IO.FileMode]::Create, [System.IO.FileAccess]::Write, [System.IO.FileShare]::Read)
    $bw = New-Object System.IO.BinaryWriter($fs)
    # ICONDIR header: reserved=0, type=1 (ICO), count=sizes.Count
    $bw.Write([uint16]0)
    $bw.Write([uint16]1)
    $bw.Write([uint16]$sizes.Count)

    $offset = 6 + (16 * $sizes.Count)
    for ($i = 0; $i -lt $sizes.Count; $i++) {
        $sz = $sizes[$i]
        $blob = $pngBlobs[$i]
        $bDim = if ($sz -ge 256) { [byte]0 } else { [byte]$sz }
        $bw.Write($bDim)               # Width
        $bw.Write($bDim)               # Height
        $bw.Write([byte]0)             # ColorCount
        $bw.Write([byte]0)             # Reserved
        $bw.Write([uint16]1)           # Planes
        $bw.Write([uint16]32)          # BitCount
        $bw.Write([uint32]$blob.Length)
        $bw.Write([uint32]$offset)
        $offset += $blob.Length
    }
    for ($i = 0; $i -lt $sizes.Count; $i++) {
        $bw.Write($pngBlobs[$i])
    }
    $bw.Flush()
    $bw.Close()
    $fs.Close()
}

try {
    $bgColor = [System.Drawing.ColorTranslator]::FromHtml($ColorHex)
} catch {
    $bgColor = [System.Drawing.Color]::FromArgb(5, 150, 105)
}

Write-MultiSizeIco -OutPath $IconPath -L1 $Line1 -L2 $Line2 -BgColor $bgColor

if ($TargetPid -le 0) {
    exit 0
}

$win32Code = @"
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;

public static class VeliTaskbarWin32 {
    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    [DllImport("user32.dll")]
    public static extern bool IsWindowVisible(IntPtr hWnd);

    [DllImport("user32.dll")]
    public static extern IntPtr GetWindow(IntPtr hWnd, uint uCmd);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern IntPtr LoadImageW(IntPtr hInst, string name, uint type, int cx, int cy, uint fuLoad);

    [DllImport("user32.dll")]
    public static extern IntPtr SendMessageW(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam);

    [DllImport("user32.dll")]
    public static extern bool DestroyIcon(IntPtr hIcon);

    [DllImport("shell32.dll")]
    public static extern int SHGetPropertyStoreForWindow(IntPtr hwnd, ref Guid iid, [Out, MarshalAs(UnmanagedType.Interface)] out IPropertyStore propertyStore);

    [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IPropertyStore {
        int GetCount(out uint cProps);
        int GetAt(uint iProp, out PROPERTYKEY pkey);
        int GetValue(ref PROPERTYKEY key, out PROPVARIANT pv);
        int SetValue(ref PROPERTYKEY key, ref PROPVARIANT pv);
        int Commit();
    }

    [StructLayout(LayoutKind.Sequential, Pack = 4)]
    public struct PROPERTYKEY {
        public Guid fmtid;
        public uint pid;
    }

    [StructLayout(LayoutKind.Explicit, Size = 24)]
    public struct PROPVARIANT {
        [FieldOffset(0)] public ushort vt;
        [FieldOffset(8)] public IntPtr pwszVal;
    }

    [DllImport("ole32.dll")]
    public static extern int PropVariantClear(ref PROPVARIANT pvar);

    private static readonly Guid AppUserModelFmtid = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3");

    public static void SetStringProp(IPropertyStore store, uint pid, string value) {
        if (string.IsNullOrEmpty(value)) return;
        PROPERTYKEY key = new PROPERTYKEY { fmtid = AppUserModelFmtid, pid = pid };
        PROPVARIANT pv = new PROPVARIANT { vt = 31, pwszVal = Marshal.StringToCoTaskMemUni(value) }; // VT_LPWSTR = 31
        try {
            store.SetValue(ref key, ref pv);
        } finally {
            PropVariantClear(ref pv);
        }
    }

    public static void ApplyToWindow(IntPtr hwnd, string appId, string iconPath, string displayName, IntPtr hBig, IntPtr hSmall) {
        if (!string.IsNullOrEmpty(appId)) {
            try {
                Guid iid = new Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99");
                IPropertyStore store;
                if (SHGetPropertyStoreForWindow(hwnd, ref iid, out store) == 0 && store != null) {
                    SetStringProp(store, 5, appId);
                    if (!string.IsNullOrEmpty(iconPath)) SetStringProp(store, 3, iconPath + ",0");
                    if (!string.IsNullOrEmpty(displayName)) SetStringProp(store, 4, displayName);
                    store.Commit();
                    Marshal.ReleaseComObject(store);
                }
            } catch {}
        }
        const uint WM_SETICON = 0x0080;
        if (hBig != IntPtr.Zero) SendMessageW(hwnd, WM_SETICON, new IntPtr(1), hBig);
        if (hSmall != IntPtr.Zero) SendMessageW(hwnd, WM_SETICON, new IntPtr(0), hSmall);
    }

    public static List<IntPtr> FindTopWindows(HashSet<uint> pids) {
        List<IntPtr> list = new List<IntPtr>();
        EnumWindows((hwnd, lParam) => {
            uint pid;
            GetWindowThreadProcessId(hwnd, out pid);
            if (!pids.Contains(pid)) return true;
            if (GetWindow(hwnd, 4) != IntPtr.Zero) return true; // skip owned child popups
            StringBuilder cls = new StringBuilder(64);
            GetClassName(hwnd, cls, cls.Capacity);
            string c = cls.ToString();
            if (c == "Chrome_WidgetWin_1" || c.StartsWith("MozillaWindowClass") || c == "ApplicationFrameWindow") {
                list.Add(hwnd);
            }
            return true;
        }, IntPtr.Zero);
        return list;
    }
}
"@

Add-Type -TypeDefinition $win32Code -Language CSharp

$hBig = [VeliTaskbarWin32]::LoadImageW([IntPtr]::Zero, $IconPath, 1, 64, 64, 0x0010)
$hSmall = [VeliTaskbarWin32]::LoadImageW([IntPtr]::Zero, $IconPath, 1, 16, 16, 0x0010)

$pids = New-Object 'System.Collections.Generic.HashSet[uint32]'
[void]$pids.Add([uint32]$TargetPid)

$appliedHwnds = New-Object 'System.Collections.Generic.HashSet[long]'
$deadline = [DateTime]::UtcNow.AddSeconds(15)
$foundAny = $false

# Poll until main browser window appears, then keep alive while target process runs so HICON handles remain valid
while ($true) {
    try {
        $proc = [System.Diagnostics.Process]::GetProcessById($TargetPid)
        if ($proc.HasExited) { break }
    } catch {
        break
    }

    $wins = [VeliTaskbarWin32]::FindTopWindows($pids)
    foreach ($hwnd in $wins) {
        $key = $hwnd.ToInt64()
        if (-not $appliedHwnds.Contains($key)) {
            [VeliTaskbarWin32]::ApplyToWindow($hwnd, $AppId, $IconPath, $DisplayName, $hBig, $hSmall)
            [void]$appliedHwnds.Add($key)
            $foundAny = $true
        }
    }

    if (-not $foundAny -and [DateTime]::UtcNow -gt $deadline) {
        break
    }

    if ($foundAny) {
        Start-Sleep -Milliseconds 450
    } else {
        Start-Sleep -Milliseconds 2
    }
}

if ($hBig -ne [IntPtr]::Zero) { [VeliTaskbarWin32]::DestroyIcon($hBig) | Out-Null }
if ($hSmall -ne [IntPtr]::Zero) { [VeliTaskbarWin32]::DestroyIcon($hSmall) | Out-Null }
