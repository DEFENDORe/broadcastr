// What the app remembers between runs: which server. (How large things are drawn is the web
// client's own setting: Settings > General.)
using Windows.Storage;

namespace Broadcastr
{
    static class Settings
    {
        private static ApplicationDataContainer Store
        {
            get { return ApplicationData.Current.LocalSettings; }
        }

        /// <summary>The server last connected to (its origin, like http://192.168.1.20:7700), or null.</summary>
        public static string Server
        {
            get { return Store.Values["server"] as string; }
            set { Store.Values["server"] = value; }
        }
    }
}
