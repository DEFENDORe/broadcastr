// Finding a broadcastr server and checking that an address is one.
//
// Both use what the server already offers every app (packages/server/src/server.ts): it answers
// "broadcastr?" sent to the local network on UDP port 7709, and /api/status needs no sign-in and
// says "app": "broadcastr". Everything that comes back is a stranger's word until checked: a
// name is only ever shown as text, and a port has to be a port.
using System;
using System.Collections.Generic;
using System.Threading;
using System.Threading.Tasks;
using Windows.Data.Json;
using Windows.Networking;
using Windows.Networking.Sockets;
using Windows.Storage.Streams;
using Windows.Web.Http;

namespace Broadcastr
{
    sealed class FoundServer
    {
        public string Url;
        public string Name;
    }

    sealed class TestResult
    {
        public bool Ok;
        /// <summary>What to tell the person when it is not ok.</summary>
        public string Error;
    }

    static class Servers
    {
        private const int DefaultPort = 7700;
        private const string DiscoveryPort = "7709";
        private const string Hello = "broadcastr?";

        /// <summary>
        /// What someone typed, as an origin: "192.168.1.20" becomes "http://192.168.1.20:7700".
        /// Throws FormatException when it is not an address.
        /// </summary>
        public static string Normalize(string input)
        {
            var text = (input ?? "").Trim().TrimEnd('/');
            if (text.Length == 0) throw new FormatException();
            var hasScheme = text.StartsWith("http://", StringComparison.OrdinalIgnoreCase) || text.StartsWith("https://", StringComparison.OrdinalIgnoreCase);
            if (!hasScheme) text = "http://" + text;
            var uri = new Uri(text);
            if (uri.Scheme != "http" && uri.Scheme != "https") throw new FormatException();
            // Typed without a port: broadcastr's own, not the web's 80
            // (":80" typed on purpose is meant: a proxy in front of it, say)
            var none = uri.IsDefaultPort && !text.EndsWith(":80", StringComparison.Ordinal);
            var port = uri.Scheme == "http" && none ? DefaultPort : uri.Port;
            return new UriBuilder(uri.Scheme, uri.Host, port).Uri.GetLeftPart(UriPartial.Authority);
        }

        /// <summary>An origin as people say it: without "http://".</summary>
        public static string Short(string origin)
        {
            if (origin == null) return "";
            return origin.StartsWith("http://", StringComparison.OrdinalIgnoreCase) ? origin.Substring(7) : origin;
        }

        /// <summary>Is this address on the server at that origin?</summary>
        public static bool SameOrigin(string address, string origin)
        {
            Uri a, b;
            if (address == null || origin == null) return false;
            if (!Uri.TryCreate(address, UriKind.Absolute, out a) || !Uri.TryCreate(origin, UriKind.Absolute, out b)) return false;
            return a.Scheme == b.Scheme && a.Port == b.Port && string.Equals(a.Host, b.Host, StringComparison.OrdinalIgnoreCase);
        }

        /// <summary>Asks the address whether it is a broadcastr server.</summary>
        public static async Task<TestResult> Test(string origin)
        {
            try
            {
                using (var http = new HttpClient())
                using (var giveUp = new CancellationTokenSource(TimeSpan.FromSeconds(6)))
                {
                    var text = await http.GetStringAsync(new Uri(origin + "/api/status")).AsTask(giveUp.Token);
                    JsonObject status;
                    if (JsonObject.TryParse(text, out status) && status.GetNamedString("app", "") == "broadcastr") return new TestResult { Ok = true };
                    return new TestResult { Error = "That address answers, but it isn't a broadcastr server." };
                }
            }
            catch (Exception)
            {
                return new TestResult
                {
                    Error = "No broadcastr server answered at " + Short(origin) + ". Check the address, and that “Let other devices connect” is on in that server's settings.",
                };
            }
        }

        /// <summary>Asks the local network "is there a broadcastr server here?" and collects the answers.</summary>
        public static async Task<List<FoundServer>> Discover()
        {
            var found = new List<FoundServer>();
            try
            {
                using (var socket = new DatagramSocket())
                {
                    socket.MessageReceived += (sender, e) =>
                    {
                        try
                        {
                            var reader = e.GetDataReader();
                            var text = reader.ReadString(reader.UnconsumedBufferLength);
                            JsonObject answer;
                            if (!JsonObject.TryParse(text, out answer) || !answer.ContainsKey("broadcastr")) return;
                            var port = (int)answer.GetNamedNumber("port", 0);
                            if (port < 1 || port > 65535) return;
                            var host = e.RemoteAddress.CanonicalName;
                            var url = "http://" + host + ":" + port;
                            var name = answer.GetNamedString("name", host);
                            if (name.Length > 60) name = name.Substring(0, 60);
                            lock (found)
                            {
                                if (!found.Exists(f => f.Url == url)) found.Add(new FoundServer { Url = url, Name = name });
                            }
                        }
                        catch (Exception)
                        {
                            // Not an answer we understand: somebody else's traffic on this port
                        }
                    };
                    await socket.BindServiceNameAsync("");
                    // Asked twice: the first can be lost while the network wakes up
                    for (var i = 0; i < 2; i++)
                    {
                        using (var stream = await socket.GetOutputStreamAsync(new HostName("255.255.255.255"), DiscoveryPort))
                        using (var writer = new DataWriter(stream))
                        {
                            writer.WriteString(Hello);
                            await writer.StoreAsync();
                            writer.DetachStream();
                        }
                        await Task.Delay(i == 0 ? 400 : 1200);
                    }
                }
            }
            catch (Exception)
            {
                // No network, or it doesn't allow asking everyone: the address can still be typed
            }
            lock (found)
            {
                return new List<FoundServer>(found);
            }
        }
    }
}
