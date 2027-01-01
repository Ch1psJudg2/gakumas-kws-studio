using System;
using System.Diagnostics;
using System.IO;
using System.Net.Sockets;
using System.Threading;
using System.Windows.Forms;

internal static class Program
{
    [STAThread]
    private static int Main()
    {
        string root = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\', '/');
        string electronExe = Path.Combine(root, @"node_modules\electron\dist\electron.exe");
        string mainCjs = Path.Combine(root, @"electron\main.cjs");

        if (File.Exists(electronExe) && File.Exists(mainCjs))
        {
            var psi = new ProcessStartInfo
            {
                FileName = electronExe,
                Arguments = "\"" + mainCjs + "\"",
                WorkingDirectory = root,
                UseShellExecute = false,
                CreateNoWindow = true,
            };
            psi.EnvironmentVariables.Remove("ELECTRON_RUN_AS_NODE");
            Process.Start(psi);
            return 0;
        }

        // Fallback: ensure Node server runs hidden and launch Edge/Chrome in --app mode
        if (!IsPortOpen("127.0.0.1", 4180))
        {
            string serverJs = Path.Combine(root, @"server\index.mjs");
            if (!File.Exists(serverJs))
            {
                MessageBox.Show("未找到程序入口文件（electron\\main.cjs 或 server\\index.mjs）。", "初星怪文书工坊", MessageBoxButtons.OK, MessageBoxIcon.Error);
                return 1;
            }
            var nodePsi = new ProcessStartInfo
            {
                FileName = "node.exe",
                Arguments = "\"" + serverJs + "\"",
                WorkingDirectory = root,
                UseShellExecute = false,
                CreateNoWindow = true,
            };
            Process.Start(nodePsi);
            for (int i = 0; i < 40 && !IsPortOpen("127.0.0.1", 4180); i++)
            {
                Thread.Sleep(200);
            }
        }

        string browser = FindBrowser();
        if (browser != null)
        {
            Process.Start(new ProcessStartInfo
            {
                FileName = browser,
                Arguments = "--app=http://127.0.0.1:4180/",
                WorkingDirectory = root,
                UseShellExecute = true,
            });
            return 0;
        }

        Process.Start(new ProcessStartInfo
        {
            FileName = "http://127.0.0.1:4180/",
            UseShellExecute = true,
        });
        return 0;
    }

    private static bool IsPortOpen(string host, int port)
    {
        try
        {
            using (var client = new TcpClient())
            {
                var ar = client.BeginConnect(host, port, null, null);
                if (!ar.AsyncWaitHandle.WaitOne(200)) return false;
                client.EndConnect(ar);
                return true;
            }
        }
        catch
        {
            return false;
        }
    }

    private static string FindBrowser()
    {
        string[] candidates =
        {
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), @"Microsoft\Edge\Application\msedge.exe"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"Microsoft\Edge\Application\msedge.exe"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"Google\Chrome\Application\chrome.exe"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"Google\Chrome\Application\chrome.exe"),
        };
        foreach (string path in candidates)
        {
            if (!string.IsNullOrEmpty(path) && File.Exists(path)) return path;
        }
        return null;
    }
}
