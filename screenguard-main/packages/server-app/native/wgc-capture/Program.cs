using System;
using System.IO;
using System.Threading;
using System.Runtime.InteropServices;

namespace WgcCapture;

public static class Program
{
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowTextW(IntPtr hWnd, System.Text.StringBuilder text, int count);

    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr hwnd);

    [DllImport("user32.dll")]
    private static extern bool EnumWindows(EnumWindowsProc enumProc, IntPtr lParam);

    private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

    public static int Main(string[] args)
    {
        IntPtr hwnd = IntPtr.Zero;
        int fps = 15;
        int width = 1280;
        int height = 720;
        string? waitTitle = null;
        int waitTimeoutMs = 10000;
        bool showHelp = false;
        string format = "bmp";

        for (int i = 0; i < args.Length; i++)
        {
            string arg = args[i];
            try
            {
                switch (arg.ToLowerInvariant())
                {
                    case "--hwnd":
                        hwnd = new IntPtr(long.Parse(args[++i]));
                        break;
                    case "--fps":
                        fps = int.Parse(args[++i]);
                        break;
                    case "--width":
                        width = int.Parse(args[++i]);
                        break;
                    case "--height":
                        height = int.Parse(args[++i]);
                        break;
                    case "--wait-title":
                        waitTitle = args[++i];
                        break;
                    case "--wait-timeout":
                        waitTimeoutMs = int.Parse(args[++i]);
                        break;
                    case "--format":
                        format = args[++i].ToLowerInvariant();
                        break;
                    case "--help":
                    case "-h":
                        showHelp = true;
                        break;
                    default:
                        Console.Error.WriteLine($"[wgc] 未知参数: {arg}");
                        return 1;
                }
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine($"[wgc] 解析参数 {arg} 出错: {ex.Message}");
                return 1;
            }
        }

        if (showHelp)
        {
            PrintHelp();
            return 0;
        }

        if (waitTitle is not null)
        {
            Console.Error.WriteLine($"[wgc] 等待标题包含 '{waitTitle}' 的窗口 (timeout {waitTimeoutMs}ms)...");
            hwnd = FindWindowByTitle(waitTitle, waitTimeoutMs);
            if (hwnd == IntPtr.Zero)
            {
                Console.Error.WriteLine($"[wgc] 未找到标题为 '{waitTitle}' 的窗口");
                return 2;
            }
        }

        if (hwnd == IntPtr.Zero)
        {
            Console.Error.WriteLine("[wgc] 错误: 必须提供 --hwnd 或 --wait-title");
            PrintHelp();
            return 1;
        }

        Console.Error.WriteLine($"[wgc] 启动 hwnd={hwnd} fps={fps} size={width}x{height} format={format}");

        try
        {
            using var capture = new WgcCaptureSession();
            Console.CancelKeyPress += (_, e) =>
            {
                e.Cancel = true;
                capture.Stop();
            };
            AppDomain.CurrentDomain.ProcessExit += (_, _) => capture.Stop();
            capture.Start(hwnd, width, height, fps, format);
        }
        catch (Exception ex)
        {
            Console.Error.WriteLine($"[wgc] 致命错误: {ex.GetType().Name}: {ex.Message}");
            Console.Error.WriteLine(ex.StackTrace);
            return 3;
        }

        return 0;
    }

    private static IntPtr FindWindowByTitle(string title, int timeoutMs)
    {
        var deadline = DateTime.UtcNow.AddMilliseconds(timeoutMs);
        while (DateTime.UtcNow < deadline)
        {
            IntPtr found = IntPtr.Zero;
            EnumWindows((hwnd, _) =>
            {
                if (!IsWindowVisible(hwnd)) return true;
                var sb = new System.Text.StringBuilder(512);
                GetWindowTextW(hwnd, sb, 512);
                var t = sb.ToString();
                if (t.Length > 0 && t.Contains(title, StringComparison.OrdinalIgnoreCase))
                {
                    found = hwnd;
                    return false;
                }
                return true;
            }, IntPtr.Zero);
            if (found != IntPtr.Zero) return found;
            Thread.Sleep(200);
        }
        return IntPtr.Zero;
    }

    private static void PrintHelp()
    {
        Console.Error.WriteLine("用法: wgc-capture.exe [options]");
        Console.Error.WriteLine("  --hwnd <HWND>          目标窗口句柄");
        Console.Error.WriteLine("  --wait-title <TITLE>   按窗口标题(子串)等待匹配");
        Console.Error.WriteLine("  --wait-timeout <MS>    等待超时(毫秒,默认 10000)");
        Console.Error.WriteLine("  --fps <N>              目标帧率(默认 15)");
        Console.Error.WriteLine("  --width <W>            输出宽度提示(默认 1280)");
        Console.Error.WriteLine("  --height <H>           输出高度提示(默认 720)");
        Console.Error.WriteLine("  --format <FORMAT>      输出格式: bmp | raw (默认 bmp)");
        Console.Error.WriteLine("  --help                 显示本帮助");
        Console.Error.WriteLine("");
        Console.Error.WriteLine("输出: stdout 二进制流");
        Console.Error.WriteLine("  bmp 模式: [4 字节 LE 长度][BMP 数据] ...");
        Console.Error.WriteLine("  raw 模式: [4 字节 LE 帧长度][4 字节 LE 宽度][4 字节 LE 高度][4 字节 LE RowPitch][BGRA 原始数据] ...");
    }
}
