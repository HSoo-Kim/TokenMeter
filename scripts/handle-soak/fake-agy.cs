using System;
using System.IO;
using System.Text;
using System.Threading;

namespace FakeAgy
{
    internal static class Program
    {
        private static void RecordRun(string mode)
        {
            string counterPath = Environment.GetEnvironmentVariable("FAKE_AGY_COUNTER");
            if (string.IsNullOrEmpty(counterPath)) return;

            string line = DateTime.UtcNow.ToString("yyyy-MM-ddTHH:mm:ss.fffZ") + " " + mode + Environment.NewLine;
            byte[] bytes = Encoding.UTF8.GetBytes(line);

            for (int attempt = 0; attempt < 10; attempt++)
            {
                try
                {
                    using (FileStream fs = new FileStream(counterPath, FileMode.Append, FileAccess.Write, FileShare.ReadWrite))
                    {
                        fs.Write(bytes, 0, bytes.Length);
                    }
                    return;
                }
                catch (IOException)
                {
                    Thread.Sleep(5);
                }
            }
        }

        private static int ParseSlowMs(string mode)
        {
            int ms = 1500;
            int colon = mode.IndexOf(':');
            if (colon >= 0 && colon + 1 < mode.Length)
            {
                int parsed;
                if (int.TryParse(mode.Substring(colon + 1), out parsed) && parsed >= 0)
                {
                    return parsed;
                }
            }
            string envMs = Environment.GetEnvironmentVariable("FAKE_AGY_SLOW_MS");
            if (!string.IsNullOrEmpty(envMs))
            {
                int parsedEnv;
                if (int.TryParse(envMs, out parsedEnv) && parsedEnv >= 0)
                {
                    return parsedEnv;
                }
            }
            return ms;
        }

        private static int Main(string[] args)
        {
            Console.OutputEncoding = new UTF8Encoding(false);

            string rawMode = Environment.GetEnvironmentVariable("FAKE_AGY_MODE");
            string mode = string.IsNullOrEmpty(rawMode) ? "ok" : rawMode.Trim().ToLowerInvariant();

            RecordRun(mode);

            bool hasUsage = false;
            bool hasJson = false;
            for (int i = 0; i < args.Length; i++)
            {
                if (string.Equals(args[i], "usage", StringComparison.OrdinalIgnoreCase)) hasUsage = true;
                if (string.Equals(args[i], "--json", StringComparison.OrdinalIgnoreCase)) hasJson = true;
            }

            if (!hasUsage || !hasJson)
            {
                Console.Out.WriteLine("{\"status\":\"error\",\"error\":\"unknown command\"}");
                return 1;
            }

            if (mode == "fail")
            {
                Console.Out.WriteLine("{\"status\":\"error\",\"error\":\"simulated fake-agy failure\"}");
                return 1;
            }

            if (mode == "slow" || mode.StartsWith("slow:", StringComparison.Ordinal))
            {
                int delayMs = ParseSlowMs(mode);
                if (delayMs > 0) Thread.Sleep(delayMs);
            }

            string resetTime = DateTime.UtcNow.AddDays(7).ToString("yyyy-MM-ddTHH:mm:ssZ");
            string json = "{\"status\":\"success\",\"command\":{\"name\":\"usage\",\"data\":{"
                + "\"email\":\"antigravity@example.test\","
                + "\"plan\":\"Pro\","
                + "\"groups\":[{\"displayName\":\"Gemini models\",\"buckets\":["
                + "{\"id\":\"weekly\",\"displayName\":\"Weekly\",\"remaining_fraction\":0.8,\"reset_time\":\"" + resetTime + "\"}"
                + "]}]}}}";

            Console.Out.WriteLine(json);
            return 0;
        }
    }
}
