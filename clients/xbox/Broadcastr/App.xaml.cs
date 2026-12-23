// Start-up: the settings an app on a TV needs, then the one page.
using System;
using Windows.ApplicationModel;
using Windows.ApplicationModel.Activation;
using Windows.Security.ExchangeActiveSyncProvisioning;
using Windows.System.Profile;
using Windows.UI.ViewManagement;
using Windows.UI.Xaml;
using Windows.UI.Xaml.Controls;

namespace Broadcastr
{
    sealed partial class App : Application
    {
        /// <summary>This package's version, as the console lists it (each build has its own).</summary>
        public static string Version
        {
            get
            {
                var v = Package.Current.Id.Version;
                return v.Major + "." + v.Minor + "." + v.Build;
            }
        }

        /// <summary>"Xbox Series S", "Xbox Series X", "Xbox One…", or "" when the system doesn't say.</summary>
        public static string Model
        {
            get
            {
                try
                {
                    return new EasClientDeviceInformation().SystemProductName ?? "";
                }
                catch (Exception)
                {
                    return "";
                }
            }
        }

        /// <summary>On a console (the same package also runs on a Windows PC, which is handy for trying it).</summary>
        public static bool IsXbox
        {
            get { return AnalyticsInfo.VersionInfo.DeviceFamily == "Windows.Xbox"; }
        }

        public App()
        {
            InitializeComponent();
            // The controller moves a highlight from control to control. Without this an Xbox
            // shows a mouse pointer and steers it with the stick.
            RequiresPointerMode = ApplicationRequiresPointerMode.WhenRequested;
            // Lay out in the screen's real pixels. An Xbox otherwise draws everything at double
            // size, which leaves a web page a window 960 wide: the phone layout, on a TV.
            // (How large things are drawn is up to the web client: packages/web/src/tv.html.)
            ApplicationViewScaling.TrySetDisableLayoutScaling(true);
            // What the WebView shows before the page has drawn: the app's own dark, not a white flash
            Environment.SetEnvironmentVariable("WEBVIEW2_DEFAULT_BACKGROUND_COLOR", "FF0B0D12");
            // On a Series S the WebView sometimes starts up drawing wrongly (text and whole parts of
            // the page missing) and stays that way until the app is closed. Drawing the page with
            // the processor instead of the graphics chip prevents it; video is not affected. Found
            // and measured by the Jellyfin app's developers: github.com/jellyfin/jellyfin-xbox/issues/126
            if (IsXbox && Model.IndexOf("Series S", StringComparison.OrdinalIgnoreCase) >= 0)
            {
                Environment.SetEnvironmentVariable("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", "--disable-gpu-rasterization");
            }
        }

        protected override void OnLaunched(LaunchActivatedEventArgs e)
        {
            var frame = Window.Current.Content as Frame;
            if (frame == null)
            {
                frame = new Frame();
                Window.Current.Content = frame;
            }
            if (e.PrelaunchActivated) return;
            if (frame.Content == null) frame.Navigate(typeof(MainPage), e.Arguments);
            // Draw to the edges of the screen (the default on a console keeps a border free for
            // TVs that crop the picture, and shows it as black bars)
            ApplicationView.GetForCurrentView().SetDesiredBoundsMode(ApplicationViewBoundsMode.UseCoreWindow);
            Window.Current.Activate();
        }
    }
}
