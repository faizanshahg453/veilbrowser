using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class VeliIconHelper {
    public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

    [DllImport("user32.dll")]
    private static extern IntPtr GetWindow(IntPtr hWnd, uint uCmd);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);

    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern IntPtr LoadImageW(IntPtr hInst, string name, uint type, int cx, int cy, uint fuLoad);

    [DllImport("user32.dll", SetLastError = true)]
    private static extern IntPtr SendMessageTimeoutW(IntPtr hWnd, uint Msg, IntPtr wParam, IntPtr lParam, uint fuFlags, uint uTimeout, out IntPtr lpdwResult);

    private const uint SMTO_ABORTIFHUNG = 0x0002;

    [DllImport("user32.dll")]
    private static extern bool DestroyIcon(IntPtr hIcon);

    [DllImport("shell32.dll")]
    private static extern int SHGetPropertyStoreForWindow(IntPtr hwnd, ref Guid iid, [Out, MarshalAs(UnmanagedType.Interface)] out IPropertyStore propertyStore);

    [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    public interface IPropertyStore {
        [PreserveSig] int GetCount(out uint cProps);
        [PreserveSig] int GetAt(uint iProp, out PROPERTYKEY pkey);
        [PreserveSig] int GetValue(ref PROPERTYKEY key, out PROPVARIANT pv);
        [PreserveSig] int SetValue(ref PROPERTYKEY key, ref PROPVARIANT pv);
        [PreserveSig] int Commit();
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
    private static extern int PropVariantClear(ref PROPVARIANT pvar);

    private static readonly Guid AppUserModelFmtid = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3");

    private static GraphicsPath CreateRoundedRect(float x, float y, float w, float h, float r) {
        var path = new GraphicsPath();
        float d = r * 2.0f;
        path.AddArc(x, y, d, d, 180, 90);
        path.AddArc(x + w - d, y, d, d, 270, 90);
        path.AddArc(x + w - d, y + h - d, d, d, 0, 90);
        path.AddArc(x, y + h - d, d, d, 90, 90);
        path.CloseFigure();
        return path;
    }

    private static Bitmap RenderBadgeBitmap(int size, string l1, string l2, Color bgColor) {
        var bmp = new Bitmap(size, size, PixelFormat.Format32bppArgb);
        using (Graphics g = Graphics.FromImage(bmp)) {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
            g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
            g.Clear(Color.Transparent);

            float pad = Math.Max(1.0f, size * 0.04f);
            float w = size - (pad * 2.0f);
            float h = size - (pad * 2.0f);
            float radius = size * 0.22f;

            using (GraphicsPath path = CreateRoundedRect(pad, pad, w, h, radius))
            using (var brush = new SolidBrush(bgColor))
            using (var pen = new Pen(Color.FromArgb(48, 255, 255, 255), Math.Max(1.0f, size / 48.0f)))
            using (var textBrush = new SolidBrush(Color.White))
            using (var shadowBrush = new SolidBrush(Color.FromArgb(75, 0, 0, 0)))
            using (var sf = new StringFormat()) {
                g.FillPath(brush, path);
                g.DrawPath(pen, path);

                sf.Alignment = StringAlignment.Center;
                sf.LineAlignment = StringAlignment.Center;
                sf.FormatFlags = StringFormatFlags.NoWrap | StringFormatFlags.NoClip;

                bool hasTwo = !string.IsNullOrWhiteSpace(l2);
                int maxLen = Math.Max((l1 ?? "").Length, (l2 ?? "").Length);
                double fontRatio;
                if (hasTwo) {
                    fontRatio = maxLen <= 2 ? 0.34 : (maxLen == 3 ? 0.29 : (maxLen == 4 ? 0.24 : 0.20));
                } else {
                    fontRatio = maxLen <= 2 ? 0.42 : (maxLen == 3 ? 0.32 : 0.25);
                }
                float fontSize = (float)Math.Max(6.0, size * fontRatio);
                float shadowOffset = Math.Max(0.5f, size / 48.0f);

                using (var font = new Font("Segoe UI", fontSize, FontStyle.Bold, GraphicsUnit.Pixel)) {
                    if (hasTwo) {
                        float y1 = size * 0.32f;
                        float y2 = size * 0.68f;
                        var r1 = new RectangleF(0, y1 - size * 0.24f, size, size * 0.48f);
                        var r2 = new RectangleF(0, y2 - size * 0.24f, size, size * 0.48f);
                        var r1s = new RectangleF(shadowOffset, y1 - size * 0.24f + shadowOffset, size, size * 0.48f);
                        var r2s = new RectangleF(shadowOffset, y2 - size * 0.24f + shadowOffset, size, size * 0.48f);
                        g.DrawString(l1, font, shadowBrush, r1s, sf);
                        g.DrawString(l2, font, shadowBrush, r2s, sf);
                        g.DrawString(l1, font, textBrush, r1, sf);
                        g.DrawString(l2, font, textBrush, r2, sf);
                    } else {
                        var r1 = new RectangleF(0, 0, size, size);
                        var r1s = new RectangleF(shadowOffset, shadowOffset, size, size);
                        g.DrawString(l1, font, shadowBrush, r1s, sf);
                        g.DrawString(l1, font, textBrush, r1, sf);
                    }
                }
            }
        }
        return bmp;
    }

    private static void WriteMultiSizeIco(string outPath, string l1, string l2, Color bgColor) {
        string dir = Path.GetDirectoryName(outPath);
        if (!string.IsNullOrEmpty(dir) && !Directory.Exists(dir)) {
            Directory.CreateDirectory(dir);
        }

        int[] sizes = new int[] { 16, 32, 48, 64 };
        byte[][] pngBlobs = new byte[sizes.Length][];
        for (int i = 0; i < sizes.Length; i++) {
            using (Bitmap bmp = RenderBadgeBitmap(sizes[i], l1, l2, bgColor))
            using (var ms = new MemoryStream()) {
                bmp.Save(ms, ImageFormat.Png);
                pngBlobs[i] = ms.ToArray();
            }
        }

        string tmpPath = outPath + ".tmp";
        using (var fs = new FileStream(tmpPath, FileMode.Create, FileAccess.Write, FileShare.Read))
        using (var bw = new BinaryWriter(fs)) {
            bw.Write((ushort)0);
            bw.Write((ushort)1);
            bw.Write((ushort)sizes.Length);

            int offset = 6 + (16 * sizes.Length);
            for (int i = 0; i < sizes.Length; i++) {
                byte dim = sizes[i] >= 256 ? (byte)0 : (byte)sizes[i];
                bw.Write(dim);
                bw.Write(dim);
                bw.Write((byte)0);
                bw.Write((byte)0);
                bw.Write((ushort)1);
                bw.Write((ushort)32);
                bw.Write((uint)pngBlobs[i].Length);
                bw.Write((uint)offset);
                offset += pngBlobs[i].Length;
            }
            for (int i = 0; i < sizes.Length; i++) {
                bw.Write(pngBlobs[i]);
            }
            bw.Flush();
        }
        try {
            if (File.Exists(outPath)) {
                File.Replace(tmpPath, outPath, null, true);
            } else {
                File.Move(tmpPath, outPath);
            }
        } catch {
            try { if (File.Exists(tmpPath)) File.Delete(tmpPath); } catch {}
        }
    }

    private static void SetStringProp(IPropertyStore store, uint pid, string value) {
        if (string.IsNullOrEmpty(value)) return;
        var key = new PROPERTYKEY { fmtid = AppUserModelFmtid, pid = pid };
        var pv = new PROPVARIANT { vt = 31, pwszVal = Marshal.StringToCoTaskMemUni(value) };
        try {
            store.SetValue(ref key, ref pv);
        } finally {
            PropVariantClear(ref pv);
        }
    }

    private static void ApplyToWindow(IntPtr hwnd, string appId, string iconPath, string displayName, IntPtr hBig, IntPtr hSmall) {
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
        IntPtr ignored;
        if (hBig != IntPtr.Zero) SendMessageTimeoutW(hwnd, WM_SETICON, new IntPtr(1), hBig, SMTO_ABORTIFHUNG, 250, out ignored);
        if (hSmall != IntPtr.Zero) SendMessageTimeoutW(hwnd, WM_SETICON, new IntPtr(0), hSmall, SMTO_ABORTIFHUNG, 250, out ignored);
    }

    private static List<IntPtr> FindBrowserTopWindows(uint targetPid) {
        var list = new List<IntPtr>();
        EnumWindows((hwnd, lParam) => {
            uint pid;
            GetWindowThreadProcessId(hwnd, out pid);
            if (pid != targetPid) return true;
            if (GetWindow(hwnd, 4) != IntPtr.Zero) return true; // skip owned child popups
            var cls = new StringBuilder(64);
            GetClassName(hwnd, cls, cls.Capacity);
            string c = cls.ToString();
            if (c == "Chrome_WidgetWin_1" || c.StartsWith("MozillaWindowClass") || c == "ApplicationFrameWindow") {
                list.Add(hwnd);
            }
            return true;
        }, IntPtr.Zero);
        return list;
    }

    [STAThread]
    public static int Main(string[] args) {
        if (args.Length < 5) return 1;
        string mode = args[0];
        string iconPath = args[1];
        string line1 = args[2];
        string line2 = args[3];
        string colorHex = args[4];

        Color bgColor;
        try {
            bgColor = ColorTranslator.FromHtml(colorHex);
        } catch {
            bgColor = Color.FromArgb(5, 150, 105);
        }

        if (mode == "gen" || !File.Exists(iconPath)) {
            WriteMultiSizeIco(iconPath, line1, line2, bgColor);
            if (mode == "gen") return 0;
        }

        if (args.Length < 8) return 0;
        string appId = args[5];
        string displayName = args[6];
        int targetPidInt = 0;
        int.TryParse(args[7], out targetPidInt);
        if (targetPidInt <= 0) return 0;

        uint targetPid = (uint)targetPidInt;
        IntPtr hBig = LoadImageW(IntPtr.Zero, iconPath, 1, 64, 64, 0x0010);
        IntPtr hSmall = LoadImageW(IntPtr.Zero, iconPath, 1, 16, 16, 0x0010);

        const uint WM_GETICON = 0x007F;
        var applied = new HashSet<long>();
        var sw = Stopwatch.StartNew();
        bool foundAny = false;

        Process proc = null;
        try {
            proc = Process.GetProcessById(targetPidInt);
        } catch {
            if (hBig != IntPtr.Zero) DestroyIcon(hBig);
            if (hSmall != IntPtr.Zero) DestroyIcon(hSmall);
            return 0;
        }

        try {
            while (true) {
                try {
                    proc.Refresh();
                    if (proc.HasExited) break;
                } catch {
                    break;
                }

                List<IntPtr> wins = FindBrowserTopWindows(targetPid);
                for (int i = 0; i < wins.Count; i++) {
                    IntPtr hwnd = wins[i];
                    long key = hwnd.ToInt64();
                    bool needStamp = !applied.Contains(key);
                    if (!needStamp && hBig != IntPtr.Zero) {
                        IntPtr cur = IntPtr.Zero;
                        SendMessageTimeoutW(hwnd, WM_GETICON, new IntPtr(1), IntPtr.Zero, SMTO_ABORTIFHUNG, 250, out cur);
                        if (cur != hBig) needStamp = true;
                    }
                    if (needStamp) {
                        ApplyToWindow(hwnd, appId, iconPath, displayName, hBig, hSmall);
                        applied.Add(key);
                        foundAny = true;
                    }
                }

                if (!foundAny && sw.ElapsedMilliseconds > 20000) break;

                // Short 10ms poll until first window is stamped, then 450ms watchdog for new Ctrl+N windows.
                Thread.Sleep(foundAny ? 450 : 10);
            }
        } finally {
            if (proc != null) proc.Dispose();
            if (hBig != IntPtr.Zero) DestroyIcon(hBig);
            if (hSmall != IntPtr.Zero) DestroyIcon(hSmall);
        }
        return 0;
    }
}
