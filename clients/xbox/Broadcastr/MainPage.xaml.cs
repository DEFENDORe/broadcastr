// The one page: the "where is your server?" screen, and the web client once a server is chosen.
//
// The web client (packages/web) is the whole app; this page only does what a page in a WebView
// can't. What the two say to each other is written down in packages/web/src/shell/shell.ts.
using System;
using System.Threading.Tasks;
using Microsoft.Web.WebView2.Core;
using Windows.Gaming.Input;
using Windows.System;
using Windows.System.Display;
using Windows.UI.Core;
using Windows.UI.Xaml;
using Windows.UI.Xaml.Controls;
using Windows.UI.Xaml.Input;
using WebView2 = Microsoft.UI.Xaml.Controls.WebView2;

namespace Broadcastr
{
    public sealed partial class MainPage : Page
    {
        private WebView2 _web;
        /// <summary>The server the WebView is showing (its origin), or null.</summary>
        private string _server;
        private bool _connecting;
        private readonly DisplayRequest _screen = new DisplayRequest();
        private bool _screenHeld;
        /// <summary>Is the controller ours right now? Not while the console's guide is open over the app.</summary>
        private bool _inFront = true;
        private bool _active = true;
        private bool _knowsFront;
        private readonly DispatcherTimer _watch = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(100) };

        public MainPage()
        {
            InitializeComponent();
            Loaded += OnLoaded;
            SystemNavigationManager.GetForCurrentView().BackRequested += OnBack;
            Window.Current.Activated += OnActivated;
            _watch.Tick += (sender, e) => CheckFront();
            _watch.Start();
        }

        // ---------------------------------------------------------------- the console's guide

        private void OnActivated(object sender, WindowActivatedEventArgs e)
        {
            _active = e.WindowActivationState != CoreWindowActivationState.Deactivated;
            CheckFront();
        }

        /// <summary>
        /// A WebView goes on reading the controller while the guide is open over the app, so a press
        /// meant for the guide would move things in the page as well. The page can't tell; the
        /// window can. (Asked every tenth of a second besides the event: it isn't documented that a
        /// console raises the event for its guide, and if one were missed the controller would
        /// stay dead.)
        /// </summary>
        private void CheckFront()
        {
            var front = Window.Current.CoreWindow.ActivationMode == CoreWindowActivationMode.ActivatedInForeground;
            if (front) _knowsFront = true;
            // A system that never says "in the foreground" is taken at its event's word
            if (!_knowsFront) front = _active;
            if (front == _inFront) return;
            _inFront = front;
            Say(front ? "here" : "away");
        }

        /// <summary>
        /// Gives the page the focus, when it says it is without (the app can start that way). The
        /// system may believe the WebView has it already, and then asking again does nothing: so it
        /// goes to this page first, and from there to the WebView.
        /// </summary>
        private void FocusPage()
        {
            if (_web == null || !_inFront || ConnectPanel.Visibility == Visibility.Visible) return;
            IsTabStop = true;
            Focus(FocusState.Programmatic);
            _web.Focus(FocusState.Programmatic);
            IsTabStop = false;
        }

        /// <summary>Tells the page something: one word at a time (see shell.ts).</summary>
        private void Say(string word)
        {
            if (_web == null || _web.CoreWebView2 == null) return;
            _web.CoreWebView2.PostWebMessageAsString(word);
        }

        private async void OnLoaded(object sender, RoutedEventArgs e)
        {
            var saved = Settings.Server;
            if (saved == null)
            {
                ShowConnect(null);
                return;
            }
            Address.Text = Servers.Short(saved);
            await Connect(saved);
        }

        // ---------------------------------------------------------------- choosing a server

        private void ShowConnect(string problem)
        {
            Busy(null);
            Status.Text = problem ?? "";
            ConnectPanel.Visibility = Visibility.Visible;
            // (not the address box: on a console, focusing a text box brings up the on-screen keyboard)
            Go.Focus(FocusState.Programmatic);
            FindServers();
        }

        private async void FindServers()
        {
            FoundTitle.Text = "Looking for servers on your network…";
            Found.Children.Clear();
            var servers = await Servers.Discover();
            Found.Children.Clear();
            foreach (var server in servers)
            {
                var button = new Button
                {
                    Content = server.Name + "   (" + Servers.Short(server.Url) + ")",
                    Tag = server.Url,
                    FontSize = 26,
                    Padding = new Thickness(24, 12, 24, 12),
                    HorizontalAlignment = HorizontalAlignment.Stretch,
                    HorizontalContentAlignment = HorizontalAlignment.Left,
                };
                button.Click += Found_Click;
                Found.Children.Add(button);
            }
            FoundTitle.Text = servers.Count > 0 ? "Found on your network" : "No server answered on your network. Type its address:";
            var still = ConnectPanel.Visibility == Visibility.Visible && BusyPanel.Visibility == Visibility.Collapsed;
            if (servers.Count > 0 && still) ((Button)Found.Children[0]).Focus(FocusState.Programmatic);
        }

        private async void Found_Click(object sender, RoutedEventArgs e)
        {
            var url = ((Button)sender).Tag as string;
            Address.Text = Servers.Short(url);
            await Connect(url);
        }

        private async void Go_Click(object sender, RoutedEventArgs e)
        {
            await Connect(Address.Text);
        }

        private void Again_Click(object sender, RoutedEventArgs e)
        {
            Status.Text = "";
            FindServers();
        }

        private async void Address_KeyDown(object sender, KeyRoutedEventArgs e)
        {
            if (e.Key != VirtualKey.Enter) return;
            e.Handled = true;
            await Connect(Address.Text);
        }

        private async Task Connect(string typed)
        {
            if (_connecting) return;
            string origin;
            try
            {
                origin = Servers.Normalize(typed);
            }
            catch (FormatException)
            {
                ShowConnect("That doesn't look like an address. It should be like 192.168.1.20:7700.");
                return;
            }
            _connecting = true;
            Busy("Connecting to " + Servers.Short(origin) + "…");
            var test = await Servers.Test(origin);
            if (!test.Ok)
            {
                _connecting = false;
                ShowConnect(test.Error);
                return;
            }
            Settings.Server = origin;
            try
            {
                await ShowServer(origin);
            }
            catch (Exception problem)
            {
                DropWebView();
                ShowConnect("The server answered, but its page could not be shown (" + problem.Message + ").");
            }
            finally
            {
                // (not before: pressed again while the page was being made, it was asked for before it was there)
                _connecting = false;
            }
        }

        private void Busy(string what)
        {
            BusyText.Text = what ?? "";
            BusyPanel.Visibility = what == null ? Visibility.Collapsed : Visibility.Visible;
        }

        // ---------------------------------------------------------------- the web client

        private async Task ShowServer(string origin)
        {
            if (_web == null) await MakeWebView();
            _server = origin;
            // On a TV, the page that draws the web client large enough to read from across the
            // room and fits it to whatever screen this is (packages/web/src/tv.html). A server too
            // old to have it answers with the web client itself, at its ordinary size.
            _web.CoreWebView2.Navigate(origin + (App.IsXbox ? "/tv.html" : "/"));
            ConnectPanel.Visibility = Visibility.Collapsed;
            Busy(null);
            _web.Focus(FocusState.Programmatic);
        }

        private async Task MakeWebView()
        {
            // Made here, not in the XAML: a WebView that is part of the page from the start
            // never takes the controller's focus on a console.
            var web = new WebView2();
            WebHost.Children.Add(web);
            _web = web;
            await web.EnsureCoreWebView2Async();
            var core = web.CoreWebView2;
            core.Settings.AreDefaultContextMenusEnabled = false;
            core.Settings.IsStatusBarEnabled = false;
            core.Settings.IsZoomControlEnabled = false;
            // (form filling pops the console's keyboard over the page at odd moments)
            core.Settings.IsGeneralAutofillEnabled = false;
            core.Settings.IsPasswordAutosaveEnabled = false;
            core.Settings.UserAgent = core.Settings.UserAgent + " BroadcastrApp/" + App.Version;
            // Tells the page which app it is in, before any of its own scripts run
            var platform = App.IsXbox ? "xbox" : "windows";
            var tv = App.IsXbox ? "true" : "false";
            // (letters, digits and spaces: it is written into a script)
            var model = new string(Array.FindAll(App.Model.ToCharArray(), c => char.IsLetterOrDigit(c) || c == ' '));
            await core.AddScriptToExecuteOnDocumentCreatedAsync(
                "window.broadcastrHost = { platform: '" + platform + "', version: '" + App.Version + "', model: '" + model + "', tv: " + tv + " };");
            // The app shows one server and nothing else: links that lead elsewhere go nowhere
            core.NewWindowRequested += (sender, e) => { e.Handled = true; };
            web.NavigationStarting += (sender, e) => { if (!Servers.SameOrigin(e.Uri, _server)) e.Cancel = true; };
            web.NavigationCompleted += OnPageLoaded;
            web.WebMessageReceived += OnPageMessage;
            web.CoreProcessFailed += (sender, e) =>
            {
                DropWebView();
                ShowConnect("The page stopped working. Connect again.");
            };
        }

        private void DropWebView()
        {
            KeepScreenOn(false);
            if (_web == null) return;
            WebHost.Children.Remove(_web);
            try
            {
                _web.Close();
            }
            catch (Exception)
            {
                // Already gone
            }
            _web = null;
        }

        private void OnPageLoaded(WebView2 sender, CoreWebView2NavigationCompletedEventArgs e)
        {
            if (e.IsSuccess)
            {
                if (ConnectPanel.Visibility == Visibility.Collapsed) sender.Focus(FocusState.Programmatic);
                // (a page that loaded behind the guide hasn't heard that it is open)
                if (!_inFront) Say("away");
                return;
            }
            // (a link we refused above also ends up here, as "cancelled": that is not a failure)
            if (e.WebErrorStatus == CoreWebView2WebErrorStatus.OperationCanceled) return;
            // The WebView is now showing its own error page, which the controller can do nothing
            // with: take it away, so Back and Connect on the screen below start afresh
            var address = Servers.Short(_server);
            DropWebView();
            ShowConnect("Can't reach the server at " + address + ". Is it running?");
        }

        /// <summary>What the page asks of the app: one word at a time (see shell.ts).</summary>
        private void OnPageMessage(WebView2 sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            // Only the server's own page may ask for anything (not a video site in a frame)
            if (!Servers.SameOrigin(e.Source, _server)) return;
            string word;
            try
            {
                word = e.TryGetWebMessageAsString();
            }
            catch (Exception)
            {
                return;
            }
            if (word.StartsWith("buzz:", StringComparison.Ordinal))
            {
                Buzz(word);
                return;
            }
            switch (word)
            {
                case "chooseServer": ShowConnect(null); break;
                case "focus": FocusPage(); break;
                case "awake:on": KeepScreenOn(true); break;
                case "awake:off": KeepScreenOn(false); break;
            }
        }

        // ---------------------------------------------------------------- vibration

        private int _buzz;
        private Gamepad _buzzing;

        /// <summary>
        /// "buzz:40:50:0": for 40 thousandths of a second, the light motor at 50 percent and the
        /// heavy one at 0. The page decides how it feels, so that can be tuned without a new app;
        /// what it may ask for is bounded here.
        /// </summary>
        private async void Buzz(string word)
        {
            var parts = word.Split(':');
            int time, light, heavy;
            if (parts.Length != 4 || !int.TryParse(parts[1], out time) || !int.TryParse(parts[2], out light) || !int.TryParse(parts[3], out heavy)) return;
            if (!_inFront) return;
            time = Math.Max(0, Math.Min(250, time));
            var turn = ++_buzz;
            try
            {
                var pad = InHand();
                if (pad == null) return;
                // (never leave another one running: from here on only this one is looked after)
                if (_buzzing != null && !ReferenceEquals(_buzzing, pad)) _buzzing.Vibration = new GamepadVibration();
                _buzzing = pad;
                pad.Vibration = new GamepadVibration { RightMotor = Share(light), LeftMotor = Share(heavy) };
                await Task.Delay(time);
                if (turn == _buzz) pad.Vibration = new GamepadVibration();
            }
            catch (Exception)
            {
                // The controller went away meanwhile
            }
        }

        private static double Share(int percent)
        {
            return Math.Max(0, Math.Min(100, percent)) / 100.0;
        }

        /// <summary>The controller being pressed right now, else the first one.</summary>
        private static Gamepad InHand()
        {
            Gamepad first = null;
            foreach (var pad in Gamepad.Gamepads)
            {
                if (first == null) first = pad;
                var now = pad.GetCurrentReading();
                var stick = Math.Max(Math.Abs(now.LeftThumbstickX), Math.Abs(now.LeftThumbstickY));
                if (now.Buttons != GamepadButtons.None || stick > 0.5 || now.LeftTrigger > 0.3 || now.RightTrigger > 0.3) return pad;
            }
            return first;
        }

        /// <summary>A console dims the screen after a while unless a game is running: not while something plays.</summary>
        private void KeepScreenOn(bool on)
        {
            if (on == _screenHeld) return;
            _screenHeld = on;
            try
            {
                if (on) _screen.RequestActive();
                else _screen.RequestRelease();
            }
            catch (Exception)
            {
                // The system said no: the screen may dim, nothing else is affected
            }
        }

        /// <summary>The controller's B (or a remote's Back), when it is the system that sees it.</summary>
        private void OnBack(object sender, BackRequestedEventArgs e)
        {
            if (ConnectPanel.Visibility == Visibility.Visible)
            {
                // Back from "where is your server?" returns to the server that was on screen, if
                // there is one; with none, the console does what it does (leaves the app)
                if (_web == null || _server == null || BusyPanel.Visibility == Visibility.Visible) return;
                e.Handled = true;
                ConnectPanel.Visibility = Visibility.Collapsed;
                _web.Focus(FocusState.Programmatic);
                return;
            }
            if (_web == null || _web.CoreWebView2 == null) return;
            // The page decides what Back means (close a dialog, leave full screen, step out a pane)
            e.Handled = true;
            if (_inFront) Say("back");
        }
    }
}
